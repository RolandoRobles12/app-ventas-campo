// Catálogo Único de Claves Geoestadísticas del INEGI (estados, municipios y
// su contorno). Con él el líder elige la región de un territorio por
// municipio, que es como busca el DENUE por área. Servicio público, sin
// token: https://gaia.inegi.org.mx/wscatgeo/v2/
import { httpsGetText } from './denue.js';

const BASE = 'https://gaia.inegi.org.mx/wscatgeo/v2';
const DIA_MS = 24 * 3600 * 1000;
const cache = new Map<string, { en: number; valor: unknown }>();

async function pedir<T>(ruta: string, { cachear = true, timeoutMs = 20000 } = {}): Promise<T> {
  const c = cache.get(ruta);
  if (c && Date.now() - c.en < DIA_MS) return c.valor as T;
  const { status, body } = await httpsGetText(`${BASE}${ruta}`, timeoutMs).catch((err) => {
    throw new Error(`No se pudo consultar el catálogo del INEGI: ${err?.message || err}`);
  });
  if (status < 200 || status >= 300) throw new Error(`El catálogo del INEGI respondió ${status}`);
  const valor = JSON.parse(body) as T;
  if (cachear) cache.set(ruta, { en: Date.now(), valor });
  return valor;
}

export interface Estado { cve: string; nombre: string }
export interface Municipio { cvegeo: string; cve: string; nombre: string; poblacion: number }

export async function estados(): Promise<Estado[]> {
  const r = await pedir<{ datos: { cve_ent: string; nomgeo: string }[] }>('/mgee/');
  return r.datos.map((e) => ({ cve: e.cve_ent, nombre: e.nomgeo }));
}

export async function municipios(ent: string): Promise<Municipio[]> {
  if (!/^\d{2}$/.test(ent)) throw new Error('Clave de estado inválida');
  const r = await pedir<{ datos: { cvegeo: string; cve_mun: string; nomgeo: string; pob_total: string }[] }>(`/mgem/${ent}`);
  return r.datos.map((m) => ({ cvegeo: m.cvegeo, cve: m.cve_mun, nombre: m.nomgeo, poblacion: Number(m.pob_total) || 0 }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

type Anillo = [number, number][];

// Contorno de un municipio como lista de anillos [lng, lat], recortado a
// 5 decimales (~1 m) y aligerado si trae demasiados vértices: es para
// dibujarlo en el mapa, no para medir.
export async function contornoMunicipio(cvegeo: string): Promise<Anillo[]> {
  if (!/^\d{5}$/.test(cvegeo)) throw new Error('Clave de municipio inválida');
  const r = await pedir<{ features: { geometry: { type: string; coordinates: unknown } }[] }>(`/geo/mgem/${cvegeo}`);
  const g = r.features?.[0]?.geometry;
  if (!g) return [];
  const poligonos = (g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates]) as Anillo[][];
  return poligonos.map((p) => p[0]).filter(Boolean).map((anillo) => {
    const paso = Math.max(1, Math.ceil(anillo.length / 1500));
    return anillo.filter((_, i) => i % paso === 0).map(([lng, lat]) => [Math.round(lng * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5] as [number, number]);
  });
}

// Douglas-Peucker: quita los vértices que se apartan menos de `tol` grados de
// la línea entre sus vecinos. Conserva la forma a la escala del mapa.
function simplificar(anillo: Anillo, tol: number): Anillo {
  if (anillo.length <= 4) return anillo;
  const keep = new Uint8Array(anillo.length);
  keep[0] = keep[anillo.length - 1] = 1;
  const pila: [number, number][] = [[0, anillo.length - 1]];
  const tol2 = tol * tol;
  while (pila.length) {
    const [a, b] = pila.pop()!;
    const [ax, ay] = anillo[a];
    const [bx, by] = anillo[b];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let max = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = anillo[i];
      let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const ex = ax + t * dx - px, ey = ay + t * dy - py;
      const d2 = ex * ex + ey * ey;
      if (d2 > max) { max = d2; idx = i; }
    }
    if (idx >= 0 && max > tol2) { keep[idx] = 1; pila.push([a, idx], [idx, b]); }
  }
  const out = anillo.filter((_, i) => keep[i]);
  return out.length >= 4 ? out : anillo;
}

export interface ContornoMunicipio { cvegeo: string; nombre: string; anillos: Anillo[] }
const cacheEstado = new Map<string, { en: number; valor: Promise<ContornoMunicipio[]> }>();

// Los contornos de todos los municipios de un estado, aligerados (~40 m),
// para pintarlos en el mapa y elegir municipios con un clic. El INEGI los
// manda completos (10 MB para Puebla): se guardan ya aligerados.
export function contornosEstado(ent: string): Promise<ContornoMunicipio[]> {
  if (!/^\d{2}$/.test(ent)) return Promise.reject(new Error('Clave de estado inválida'));
  const c = cacheEstado.get(ent);
  if (c && Date.now() - c.en < DIA_MS) return c.valor;
  const valor = pedir<{ features: { properties: { cvegeo: string; nomgeo: string }; geometry: { type: string; coordinates: unknown } | null }[] }>(
    `/geo/mgem/${ent}`, { cachear: false, timeoutMs: 60000 },
  ).then((r) => (r.features ?? []).filter((f) => f.geometry && f.properties?.cvegeo).map((f) => {
    const g = f.geometry!;
    const poligonos = (g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates]) as Anillo[][];
    const anillos = poligonos.map((p) => p[0]).filter((a) => a && a.length >= 3)
      .map((a) => simplificar(a, 0.0004).map(([lng, lat]) => [Math.round(lng * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5] as [number, number]));
    return { cvegeo: f.properties.cvegeo, nombre: f.properties.nomgeo, anillos };
  }).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')));
  cacheEstado.set(ent, { en: Date.now(), valor });
  valor.catch(() => cacheEstado.delete(ent));
  return valor;
}
