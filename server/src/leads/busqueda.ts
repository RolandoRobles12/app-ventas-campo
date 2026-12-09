import { distanceBetween, geohashForLocation } from 'geofire-common';
import type { QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { db } from '../db.js';
import { chunkArray } from '../firestore-helpers.js';
import { dentroDeAlguna } from '../zonasRestringidas.js';
import { COL_LEADS, type LeadDoc } from './modelo.js';

// Los negocios disponibles más cercanos a un punto, sin bajar el territorio.
//
// Firestore no ordena por distancia: se consulta por rangos de geohash
// (celdas). Antes se pedía un tope fijo por celda y, en una zona densa, la
// celda devolvía los primeros N en orden de geohash —a veces todos en una
// esquina, lejos de lo que se ve— y el resto se perdía sin avisar: en el
// mapa se veían calles enteras sin negocios aunque sí los había.
//
// Ahora se avanza de lo más cercano a lo más lejano: se abre primero la
// celda más cercana al punto; si trae el tope (hay más), se parte en sus 32
// subceldas sin volver a leer lo que ya llegó. Se para cuando ya se juntaron
// `max` y la siguiente celda queda más lejos que el último de ellos. Así se
// sabe hasta qué distancia está completo (`cubierto`).

const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';
// Ancho (km) de una celda según cuántos caracteres tiene su geohash.
const ANCHO_KM = [40000, 5000, 1250, 156, 39.1, 4.89, 1.22, 0.153, 0.0382, 0.00477, 0.0012];
const ALTO_KM = [20000, 5000, 625, 156, 19.5, 4.89, 0.61, 0.153, 0.019, 0.00477, 0.0006];
const POR_CONSULTA = 500;
const EN_PARALELO = 8;
// Tope de seguridad: con esto alcanza para decenas de miles de negocios.
const MAX_CONSULTAS = 160;

interface Caja { s: number; n: number; o: number; e: number }

function cajaDe(geohash: string): Caja {
  const lat: [number, number] = [-90, 90];
  const lng: [number, number] = [-180, 180];
  let esLng = true;
  for (const ch of geohash) {
    const v = BASE32.indexOf(ch);
    for (let b = 4; b >= 0; b--) {
      const r = esLng ? lng : lat;
      const mitad = (r[0] + r[1]) / 2;
      if ((v >> b) & 1) r[0] = mitad; else r[1] = mitad;
      esLng = !esLng;
    }
  }
  return { s: lat[0], n: lat[1], o: lng[0], e: lng[1] };
}

const limitar = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

// Metros del centro al punto más cercano de la celda (0 si está dentro).
function distanciaACelda(centro: [number, number], geohash: string): number {
  const k = cajaDe(geohash);
  return distanceBetween(centro, [limitar(centro[0], k.s, k.n), limitar(centro[1], k.o, k.e)]) * 1000;
}

// Las celdas, del tamaño más o menos del radio, que tocan el círculo.
function celdasIniciales(centro: [number, number], radioM: number): string[] {
  let p = 3;
  while (p < 7 && ANCHO_KM[p + 1] * 1000 >= radioM) p++;
  const dLat = radioM / 110540;
  const dLng = radioM / (111320 * Math.cos((centro[0] * Math.PI) / 180));
  const pasoLat = (ALTO_KM[p] * 1000) / 110540 / 2;
  const pasoLng = (ANCHO_KM[p] * 1000) / (111320 * Math.cos((centro[0] * Math.PI) / 180)) / 2;
  const celdas = new Set<string>();
  for (let lat = centro[0] - dLat; ; lat += pasoLat) {
    const la = Math.min(lat, centro[0] + dLat);
    for (let lng = centro[1] - dLng; ; lng += pasoLng) {
      const ln = Math.min(lng, centro[1] + dLng);
      celdas.add(geohashForLocation([limitar(la, -89.9, 89.9), limitar(ln, -179.9, 179.9)], p));
      if (ln >= centro[1] + dLng) break;
    }
    if (la >= centro[0] + dLat) break;
  }
  return [...celdas].filter((g) => distanciaACelda(centro, g) <= radioM);
}

export interface Encontrado { id: string; lead: LeadDoc; distanciaM: number }

interface Pendiente { prefijo: string; ids: string[]; desde?: QueryDocumentSnapshot; dist: number }

export async function disponiblesCercanos(opciones: {
  territorios: string[];
  centro: [number, number];
  radioM: number;
  max: number;
  // Zonas donde no puede visitar: lo que cae ahí no cuenta.
  fuera: { lat: number; lng: number }[][];
  // Solo coordenadas (el mapa): Firestore manda mucho menos.
  soloUbicacion?: boolean;
}): Promise<{ items: Encontrado[]; cubiertoM: number }> {
  const { territorios, centro, radioM, max, fuera, soloUbicacion } = opciones;
  const grupos = chunkArray(territorios);
  const cola: Pendiente[] = celdasIniciales(centro, radioM)
    .flatMap((prefijo) => grupos.map((ids) => ({ prefijo, ids, dist: distanciaACelda(centro, prefijo) })));
  const encontrados = new Map<string, Encontrado>();
  let consultas = 0;

  const consultar = (p: Pendiente) => {
    let q = db.collection(COL_LEADS)
      .where('territorioId', 'in', p.ids).where('estado', '==', 'disponible')
      .orderBy('geohash');
    q = p.desde ? q.startAfter(p.desde) : q.startAt(p.prefijo);
    q = q.endAt(`${p.prefijo}~`).limit(POR_CONSULTA);
    if (soloUbicacion) q = q.select('lat', 'lng', 'geohash');
    return q.get();
  };
  // Distancia del max-ésimo más cercano encontrado (Infinity si aún no hay tantos).
  const umbral = () => {
    if (encontrados.size < max) return Infinity;
    const d = [...encontrados.values()].map((e) => e.distanciaM).sort((a, b) => a - b);
    return d[max - 1];
  };

  while (cola.length && consultas < MAX_CONSULTAS) {
    cola.sort((a, b) => a.dist - b.dist);
    if (cola[0].dist > umbral()) break;
    const lote = cola.splice(0, EN_PARALELO);
    consultas += lote.length;
    const snaps = await Promise.all(lote.map(consultar));
    lote.forEach((p, i) => {
      const docs = snaps[i].docs;
      for (const d of docs) {
        const lead = d.data() as LeadDoc;
        if (lead.lat == null || lead.lng == null || encontrados.has(d.id)) continue;
        const distanciaM = distanceBetween([lead.lat, lead.lng], centro) * 1000;
        if (distanciaM > radioM || dentroDeAlguna(lead, fuera)) continue;
        encontrados.set(d.id, { id: d.id, lead, distanciaM });
      }
      if (docs.length < POR_CONSULTA) return;
      // Hay más en esta celda. Lo leído va en orden de geohash: las subceldas
      // anteriores al último ya están completas; la del último sigue desde él.
      const ultimo = docs[docs.length - 1];
      const gUltimo = String(ultimo.get('geohash') ?? '');
      if (p.prefijo.length >= 10) { cola.push({ ...p, desde: ultimo }); return; }
      for (const ch of BASE32) {
        const hijo = p.prefijo + ch;
        const dist = distanciaACelda(centro, hijo);
        if (dist > radioM) continue;
        if (gUltimo.startsWith(hijo)) cola.push({ prefijo: hijo, ids: p.ids, desde: ultimo, dist });
        else if (hijo > gUltimo) cola.push({ prefijo: hijo, ids: p.ids, dist });
      }
    });
  }

  const items = [...encontrados.values()].sort((a, b) => a.distanciaM - b.distanciaM);
  // Completo hasta la celda más cercana que quedó sin abrir (y, si se recorta
  // a `max`, hasta el último que entra).
  cola.sort((a, b) => a.dist - b.dist);
  let cubiertoM = Math.min(radioM, cola.length ? cola[0].dist : Infinity);
  if (items.length > max) cubiertoM = Math.min(cubiertoM, items[max - 1].distanciaM);
  return { items: items.slice(0, max), cubiertoM };
}
