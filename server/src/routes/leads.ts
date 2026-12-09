import { Router } from 'express';
import { distanceBetween, geohashQueryBounds } from 'geofire-common';
import { db } from '../db.js';
import { chunkArray } from '../firestore-helpers.js';
import { puedeActuarComoVendedor, vendedorAjeno } from '../auth.js';
import { dentroDeAlguna, poligonosDeVendedor } from '../zonasRestringidas.js';
import { COL_LEADS, centroCelda, resumenDe, territoriosDeVendedor, type LeadDoc } from '../leads/modelo.js';

// Prospectos de los territorios de un vendedor, para la app:
//   GET /cerca?vendedorId&lat&lng&limite  → los disponibles más cercanos a él
//   GET /area?vendedorId&lat&lng&radio    → puntos alrededor (para el mapa)
//   GET /resumen?vendedorId               → cuántos hay por celda de ~1 km
//                                           (mapa alejado: todo el territorio
//                                           sin bajar miles de negocios)
// Las tres dicen `sinTerritorio` si no tiene ningún territorio activo.
// Nunca se lee la lista completa: se consulta por geohash (celdas alrededor
// del punto) y se amplía el radio solo si cerca no hay suficientes.
export const leadsRouter = Router();

// Radios que se prueban, del más chico al más grande, hasta juntar `limite`.
const RADIOS_M = [700, 1500, 3000, 6000, 12000, 25000];
const MAX_LIMITE = 200;
const MAX_POR_CELDA = 800;
const MAX_PUNTOS_AREA = 4000;
const RADIO_AREA_MAX = 8000;

export interface LeadCercano {
  id: string; territorioId: string; negocioId: string; nombre: string; direccion: string; giro: string; telefono: string | null;
  lat: number; lng: number; distanciaM: number;
}

// ~1 m de precisión: suficiente para el mapa y la respuesta pesa menos.
const redondear = (v: number) => Math.round(v * 1e5) / 1e5;
const num = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

// Los disponibles de sus territorios dentro de `radioM` del punto, sin los
// que caen donde él no puede ir, del más cercano al más lejano.
// Con `soloUbicacion` (el mapa) Firestore manda solo las coordenadas de cada
// negocio y no el documento completo: llegan miles y es mucho menos que bajar.
async function disponiblesEnRadio(territorios: string[], centro: [number, number], radioM: number, fuera: { lat: number; lng: number }[][], soloUbicacion = false) {
  const bounds = geohashQueryBounds(centro, radioM);
  const consultas = chunkArray(territorios).flatMap((ids) => bounds.map(([a, b]) => {
    let q = db.collection(COL_LEADS)
      .where('territorioId', 'in', ids).where('estado', '==', 'disponible')
      .orderBy('geohash').startAt(a).endAt(b).limit(MAX_POR_CELDA);
    if (soloUbicacion) q = q.select('lat', 'lng');
    return q.get();
  }));
  const vistos = new Set<string>();
  const out: LeadCercano[] = [];
  for (const snap of await Promise.all(consultas)) {
    for (const d of snap.docs) {
      if (vistos.has(d.id)) continue;
      vistos.add(d.id);
      const l = d.data() as LeadDoc;
      if (l.lat == null || l.lng == null) continue;
      const distanciaM = distanceBetween([l.lat, l.lng], centro) * 1000;
      if (distanciaM > radioM || dentroDeAlguna(l, fuera)) continue;
      out.push({ id: d.id, territorioId: l.territorioId, negocioId: l.negocioId, nombre: l.nombre, direccion: l.direccion, giro: l.giro, telefono: l.telefono, lat: l.lat, lng: l.lng, distanciaM: Math.round(distanciaM) });
    }
  }
  return out.sort((a, b) => a.distanciaM - b.distanciaM);
}

async function contexto(req: import('express').Request, res: import('express').Response) {
  const vendedorId = typeof req.query.vendedorId === 'string' ? req.query.vendedorId : '';
  const lat = num(req.query.lat);
  const lng = num(req.query.lng);
  if (!vendedorId || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    res.status(400).json({ error: 'INVALIDO', message: 'Faltan el vendedor o la ubicación.' });
    return null;
  }
  if (!(await puedeActuarComoVendedor(req.user!.email, vendedorId))) { vendedorAjeno(res); return null; }
  const [territorios, fuera] = await Promise.all([territoriosDeVendedor(vendedorId), poligonosDeVendedor(vendedorId)]);
  return { vendedorId, centro: [lat, lng] as [number, number], territorios, fuera };
}

leadsRouter.get('/cerca', async (req, res) => {
  const ctx = await contexto(req, res);
  if (!ctx) return;
  const limite = Math.min(MAX_LIMITE, Math.max(1, Math.round(num(req.query.limite)) || 30));
  if (!ctx.territorios.length) return res.json({ items: [], radioM: 0, hayMas: false, sinTerritorio: true });
  let items: LeadCercano[] = [];
  let radioM = 0;
  for (const r of RADIOS_M) {
    radioM = r;
    items = await disponiblesEnRadio(ctx.territorios, ctx.centro, r, ctx.fuera);
    if (items.length > limite) break;
  }
  res.json({ items: items.slice(0, limite), radioM, hayMas: items.length > limite, sinTerritorio: false });
});

// Puntos alrededor del centro del mapa: [lat, lng] e ids, en el mismo orden.
leadsRouter.get('/area', async (req, res) => {
  const ctx = await contexto(req, res);
  if (!ctx) return;
  const radioM = Math.min(RADIO_AREA_MAX, Math.max(200, Math.round(num(req.query.radio)) || 2000));
  if (!ctx.territorios.length) return res.json({ puntos: [], ids: [], recortado: false, radioM, sinTerritorio: true });
  const items = await disponiblesEnRadio(ctx.territorios, ctx.centro, radioM, ctx.fuera, true);
  const visibles = items.slice(0, MAX_PUNTOS_AREA);
  const recortado = items.length > visibles.length;
  // Hasta dónde está completo: si se recortó, hasta el último que cupo (van
  // del más cercano al más lejano). La app no vuelve a pedir lo que ya cubrió.
  const cubierto = recortado ? visibles[visibles.length - 1].distanciaM : radioM;
  res.json({ puntos: visibles.map((i) => [redondear(i.lat), redondear(i.lng)]), ids: visibles.map((i) => i.id), recortado, radioM: cubierto, sinTerritorio: false });
});

// Disponibles por celda de todos sus territorios: [lat, lng, cuántos] del
// centro de cada celda.
leadsRouter.get('/resumen', async (req, res) => {
  const vendedorId = typeof req.query.vendedorId === 'string' ? req.query.vendedorId : '';
  if (!vendedorId || !(await puedeActuarComoVendedor(req.user!.email, vendedorId))) return vendedorAjeno(res);
  const territorios = await territoriosDeVendedor(vendedorId);
  if (!territorios.length) return res.json({ celdas: [], total: 0, sinTerritorio: true });
  const porCelda = new Map<string, number>();
  for (const r of await Promise.all(territorios.map(resumenDe))) {
    for (const [k, n] of Object.entries(r)) if (n > 0) porCelda.set(k, (porCelda.get(k) ?? 0) + n);
  }
  const celdas: [number, number, number][] = [];
  let total = 0;
  for (const [k, n] of porCelda) {
    const c = centroCelda(k.slice(2));
    celdas.push([Math.round(c.lat * 1e5) / 1e5, Math.round(c.lng * 1e5) / 1e5, n]);
    total += n;
  }
  res.json({ celdas, total, sinTerritorio: false });
});

// Un prospecto de sus territorios (al tocarlo en el mapa).
leadsRouter.get('/:id', async (req, res) => {
  const vendedorId = typeof req.query.vendedorId === 'string' ? req.query.vendedorId : '';
  if (!vendedorId || !(await puedeActuarComoVendedor(req.user!.email, vendedorId))) return vendedorAjeno(res);
  const d = await db.collection(COL_LEADS).doc(req.params.id).get();
  const territorios = await territoriosDeVendedor(vendedorId);
  if (!d.exists || !territorios.includes(d.get('territorioId'))) return res.status(404).json({ error: 'NOT_FOUND', message: 'Ese negocio ya no está en tu lista.' });
  const l = d.data() as LeadDoc;
  res.json({ id: d.id, territorioId: l.territorioId, negocioId: l.negocioId, nombre: l.nombre, direccion: l.direccion, giro: l.giro, telefono: l.telefono, lat: l.lat, lng: l.lng, estado: l.estado });
});
