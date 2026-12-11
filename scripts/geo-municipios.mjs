#!/usr/bin/env node
// Genera los contornos de todos los municipios del país para el mapa de
// territorios (apps/admin/public/geo/<versión>/), como archivos estáticos:
//
//   municipios.json      → catálogo para buscar: estados y municipios con su
//                          población y recuadro [oeste, sur, este, norte]
//   cuadros/<lng>_<lat>.json → los municipios que tocan ese cuadro de 1° × 1°
//                          (esquina suroeste), con su contorno aligerado
//
// Por qué estáticos: el INEGI solo da los contornos por estado completo (10 a
// 30 MB cada uno, 15-30 s). Pedirlos al momento hacía que los vecinos de un
// municipio en la frontera de varios estados tardaran minutos. Las fronteras
// cambian una vez al año: se vuelven a generar cuando salga otro Marco
// Geoestadístico, subiendo VERSION (el navegador guarda los anteriores).
//
// Uso: node scripts/geo-municipios.mjs [carpeta-cache]
//   La carpeta guarda lo que se baja del INEGI (por si hay que repetir).
//
// Formato de cada contorno: lista plana de enteros en diezmilésimas de grado
// (~11 m), el primer punto absoluto y los demás como diferencia con el
// anterior: [x0, y0, dx1, dy1, …]. Así pesa la cuarta parte que en GeoJSON.

import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = 'v1';
const BASE = 'https://gaia.inegi.org.mx/wscatgeo/v2';
// Tolerancia del aligerado (grados): ~50 m, de sobra para elegir con un clic.
const TOLERANCIA = 0.0005;
const ESCALA = 1e4;

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const salida = join(raiz, 'apps/admin/public/geo', VERSION);
const cache = process.argv[2] || join(raiz, '.cache-inegi');
mkdirSync(cache, { recursive: true });

async function bajar(ruta, archivo) {
  const destino = join(cache, archivo);
  if (existsSync(destino)) return JSON.parse(readFileSync(destino, 'utf-8'));
  for (let intento = 1; ; intento++) {
    try {
      const r = await fetch(`${BASE}${ruta}`, { signal: AbortSignal.timeout(180_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const texto = await r.text();
      const datos = JSON.parse(texto);
      writeFileSync(destino, texto);
      return datos;
    } catch (err) {
      if (intento >= 4) throw new Error(`${ruta}: ${err.message}`);
      await new Promise((ok) => setTimeout(ok, 3000 * intento));
    }
  }
}

// Douglas-Peucker sobre [lng, lat].
function simplificar(anillo, tol) {
  if (anillo.length <= 4) return anillo;
  const keep = new Uint8Array(anillo.length);
  keep[0] = keep[anillo.length - 1] = 1;
  const pila = [[0, anillo.length - 1]];
  const tol2 = tol * tol;
  while (pila.length) {
    const [a, b] = pila.pop();
    const [ax, ay] = anillo[a];
    const [bx, by] = anillo[b];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let max = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = anillo[i];
      const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
      const ex = ax + t * dx - px, ey = ay + t * dy - py;
      const d2 = ex * ex + ey * ey;
      if (d2 > max) { max = d2; idx = i; }
    }
    if (idx >= 0 && max > tol2) { keep[idx] = 1; pila.push([a, idx], [idx, b]); }
  }
  const out = anillo.filter((_, i) => keep[i]);
  return out.length >= 4 ? out : anillo;
}

function codificar(anillo) {
  const out = [];
  let px = 0, py = 0;
  anillo.forEach(([lng, lat], i) => {
    const x = Math.round(lng * ESCALA), y = Math.round(lat * ESCALA);
    if (i && x === px && y === py) return;
    out.push(i ? x - px : x, i ? y - py : y);
    px = x; py = y;
  });
  return out;
}

const r4 = (n) => Math.round(n * 1e4) / 1e4;

const estadosRaw = await bajar('/mgee/', 'mgee.json');
const estados = estadosRaw.datos.map((e) => [e.cve_ent, e.nomgeo, e.nom_abrev || e.nomgeo]);
const municipios = [];
const cuadros = new Map();

for (const [ent, nombreEstado] of estados) {
  process.stdout.write(`${ent} ${nombreEstado}… `);
  const geo = await bajar(`/geo/mgem/${ent}`, `mgem-${ent}.json`);
  let vertices = 0;
  for (const f of geo.features ?? []) {
    const p = f.properties ?? {};
    const g = f.geometry;
    if (!g || !p.cvegeo) continue;
    const poligonos = g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates];
    const anillos = poligonos.map((pol) => pol[0]).filter((a) => a && a.length >= 3).map((a) => simplificar(a, TOLERANCIA));
    let [o, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const a of anillos) for (const [lng, lat] of a) { o = Math.min(o, lng); s = Math.min(s, lat); e = Math.max(e, lng); n = Math.max(n, lat); }
    if (!Number.isFinite(o)) continue;
    municipios.push([p.cvegeo, p.nomgeo, Number(p.pob_total) || 0, r4(o), r4(s), r4(e), r4(n)]);
    const registro = [p.cvegeo, p.nomgeo, anillos.map(codificar)];
    vertices += anillos.reduce((k, a) => k + a.length, 0);
    for (let x = Math.floor(o); x <= Math.floor(e); x++) for (let y = Math.floor(s); y <= Math.floor(n); y++) {
      const k = `${x}_${y}`;
      if (!cuadros.has(k)) cuadros.set(k, []);
      cuadros.get(k).push(registro);
    }
  }
  console.log(`${geo.features?.length ?? 0} municipios, ${vertices} vértices`);
}

rmSync(salida, { recursive: true, force: true });
mkdirSync(join(salida, 'cuadros'), { recursive: true });
municipios.sort((a, b) => a[0].localeCompare(b[0]));
writeFileSync(join(salida, 'municipios.json'), JSON.stringify({ estados, municipios }));
let total = 0, mayor = 0;
for (const [k, lista] of cuadros) {
  const texto = JSON.stringify(lista);
  writeFileSync(join(salida, 'cuadros', `${k}.json`), texto);
  total += texto.length; mayor = Math.max(mayor, texto.length);
}
console.log(`${municipios.length} municipios, ${cuadros.size} cuadros: ${(total / 1e6).toFixed(1)} MB (el mayor ${(mayor / 1e3).toFixed(0)} KB)`);
