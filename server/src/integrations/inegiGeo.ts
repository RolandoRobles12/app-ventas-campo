// Catálogo Único de Claves Geoestadísticas del INEGI (estados, municipios y
// su contorno). Con él el líder elige la región de un territorio por
// municipio, que es como busca el DENUE por área. Servicio público, sin
// token: https://gaia.inegi.org.mx/wscatgeo/v2/
import { bucket } from '../storageBucket.js';
import { httpsGetText } from './denue.js';

const BASE = 'https://gaia.inegi.org.mx/wscatgeo/v2';
const DIA_MS = 24 * 3600 * 1000;
const cache = new Map<string, { en: number; valor: unknown }>();

async function pedir<T>(ruta: string, { cachear = true, timeoutMs = 20000 } = {}): Promise<T> {
  const c = cache.get(ruta);
  if (c && Date.now() - c.en < DIA_MS) return c.valor as T;
  let r: { status: number; body: string } | null = null;
  // El INEGI a veces responde 503 si se le pide mucho junto: un par de reintentos.
  for (let intento = 0; intento < 3; intento++) {
    if (intento) await new Promise((ok) => setTimeout(ok, 800 * intento));
    r = await httpsGetText(`${BASE}${ruta}`, timeoutMs).catch((err) => {
      throw new Error(`No se pudo consultar el catálogo del INEGI: ${err?.message || err}`);
    });
    if (r.status < 500) break;
  }
  const { status, body } = r!;
  if (status < 200 || status >= 300) throw new Error(`El catálogo del INEGI respondió ${status}`);
  const valor = JSON.parse(body) as T;
  if (cachear) cache.set(ruta, { en: Date.now(), valor });
  return valor;
}

export interface Estado { cve: string; nombre: string; abrev: string }
export interface Municipio { cvegeo: string; cve: string; nombre: string; poblacion: number }

export async function estados(): Promise<Estado[]> {
  const r = await pedir<{ datos: { cve_ent: string; nomgeo: string; nom_abrev?: string }[] }>('/mgee/');
  return r.datos.map((e) => ({ cve: e.cve_ent, nombre: e.nomgeo, abrev: e.nom_abrev || e.nomgeo }));
}

export async function municipios(ent: string): Promise<Municipio[]> {
  if (!/^\d{2}$/.test(ent)) throw new Error('Clave de estado inválida');
  const r = await pedir<{ datos: { cvegeo: string; cve_mun: string; nomgeo: string; pob_total: string }[] }>(`/mgem/${ent}`);
  return r.datos.map((m) => ({ cvegeo: m.cvegeo, cve: m.cve_mun, nombre: m.nomgeo, poblacion: Number(m.pob_total) || 0 }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

// Todos los municipios del país (unos 2,500), para buscarlos por nombre sin
// elegir antes el estado: un territorio puede cruzar la frontera de un estado.
// Se piden de 4 en 4: los 32 juntos y el INEGI responde 503.
export async function municipiosPais(): Promise<Municipio[]> {
  const ents = (await estados()).map((e) => e.cve);
  const listas: Municipio[][] = [];
  for (let i = 0; i < ents.length; i += 4) listas.push(...(await Promise.all(ents.slice(i, i + 4).map((e) => municipios(e)))));
  return listas.flat();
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

// Recuadro [oeste, sur, este, norte] de cada estado (del Marco Geoestadístico
// del INEGI, con 0.01° de margen). Bajar los contornos de los estados para
// calcularlo son 28 MB, y las fronteras no se mueven: van fijos.
const RECUADRO_ESTADO: Record<string, [number, number, number, number]> = {
  '01': [-102.88, 21.61, -101.83, 22.47], '02': [-118.38, 27.99, -112.29, 32.73], '03': [-115.78, 22.86, -109.40, 28.01],
  '04': [-92.48, 17.80, -89.11, 20.86], '05': [-103.97, 24.53, -99.83, 29.89], '06': [-114.77, 18.33, -103.48, 19.52],
  '07': [-94.15, 14.52, -90.36, 18.00], '08': [-109.08, 25.55, -103.30, 31.79], '09': [-99.37, 19.04, -98.93, 19.60],
  '10': [-107.22, 22.34, -102.46, 26.85], '11': [-102.11, 19.90, -99.66, 21.85], '12': [-102.19, 16.31, -98.00, 18.90],
  '13': [-99.87, 19.59, -97.97, 21.41], '14': [-105.71, 18.92, -101.50, 22.76], '15': [-100.62, 18.36, -98.59, 20.30],
  '16': [-103.75, 17.90, -100.05, 20.40], '17': [-99.50, 18.32, -98.62, 19.14], '18': [-106.70, 20.59, -103.71, 23.09],
  '19': [-101.22, 23.15, -98.41, 27.81], '20': [-98.56, 15.65, -93.86, 18.68], '21': [-99.08, 17.85, -96.71, 20.85],
  '22': [-100.61, 20.01, -99.03, 21.68], '23': [-89.31, 17.88, -86.70, 21.62], '24': [-102.31, 21.15, -98.32, 24.50],
  '25': [-109.45, 22.46, -105.38, 27.05], '26': [-115.06, 26.29, -108.41, 32.50], '27': [-94.14, 17.24, -90.98, 18.66],
  '28': [-100.15, 22.20, -97.13, 27.69], '29': [-98.72, 19.10, -97.62, 19.74], '30': [-98.69, 17.13, -93.60, 22.48],
  '31': [-92.34, 19.54, -87.52, 22.60], '32': [-104.36, 21.03, -100.73, 25.14],
};

type Recuadro = [number, number, number, number];
const cruzan = (a: Recuadro, b: Recuadro) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

export interface ContornoMunicipio { cvegeo: string; nombre: string; anillos: Anillo[] }
interface MunicipioEstado extends ContornoMunicipio { caja: Recuadro }

// Versión del aligerado: si cambia, se vuelven a generar los de Storage.
const VERSION_CONTORNOS = 'v1';
const MAX_ESTADOS_EN_MEMORIA = 8;
const cacheEstado = new Map<string, Promise<MunicipioEstado[]>>();
// Procesar un estado del INEGI ocupa hasta ~200 MB (Veracruz manda 15 MB):
// de uno en uno, para no reventar la memoria de la función.
let colaInegi: Promise<unknown> = Promise.resolve();

async function generarEstado(ent: string): Promise<ContornoMunicipio[]> {
  const r = await pedir<{ features: { properties: { cvegeo: string; nomgeo: string }; geometry: { type: string; coordinates: unknown } | null }[] }>(
    `/geo/mgem/${ent}`, { cachear: false, timeoutMs: 60000 },
  );
  return (r.features ?? []).filter((f) => f.geometry && f.properties?.cvegeo).map((f) => {
    const g = f.geometry!;
    const poligonos = (g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates]) as Anillo[][];
    const anillos = poligonos.map((p) => p[0]).filter((a) => a && a.length >= 3)
      .map((a) => simplificar(a, 0.0004).map(([lng, lat]) => [Math.round(lng * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5] as [number, number]));
    return { cvegeo: f.properties.cvegeo, nombre: f.properties.nomgeo, anillos };
  });
}

// Los contornos aligerados (~40 m) de los municipios de un estado. Se guardan
// en Storage la primera vez: así un arranque en frío lee 1 MB en vez de
// volver a pedirle al INEGI hasta 15 MB y aligerarlos.
async function cargarEstado(ent: string): Promise<MunicipioEstado[]> {
  const ruta = `geo/municipios-${VERSION_CONTORNOS}/${ent}.json`;
  let lista: ContornoMunicipio[] | null = null;
  try {
    const [buf] = await bucket().file(ruta).download();
    lista = JSON.parse(buf.toString('utf-8'));
  } catch { /* no está guardado (o no hay bucket): se genera */ }
  if (!lista) {
    const turno = colaInegi.then(() => generarEstado(ent));
    colaInegi = turno.catch(() => {});
    const generada = await turno;
    lista = generada;
    Promise.resolve().then(() => bucket().file(ruta).save(JSON.stringify(generada), { contentType: 'application/json', resumable: false })).catch(() => {});
  }
  return lista.map((m) => {
    const caja: Recuadro = [Infinity, Infinity, -Infinity, -Infinity];
    for (const a of m.anillos) for (const [lng, lat] of a) {
      caja[0] = Math.min(caja[0], lng); caja[1] = Math.min(caja[1], lat); caja[2] = Math.max(caja[2], lng); caja[3] = Math.max(caja[3], lat);
    }
    return { ...m, caja };
  });
}

function municipiosEstado(ent: string): Promise<MunicipioEstado[]> {
  const c = cacheEstado.get(ent);
  if (c) { cacheEstado.delete(ent); cacheEstado.set(ent, c); return c; } // el más reciente al final
  const valor = cargarEstado(ent);
  cacheEstado.set(ent, valor);
  valor.catch(() => cacheEstado.delete(ent));
  while (cacheEstado.size > MAX_ESTADOS_EN_MEMORIA) cacheEstado.delete(cacheEstado.keys().next().value!);
  return valor;
}

// Los municipios (de cualquier estado) que tocan un cuadro de 1° × 1° cuya
// esquina suroeste es (lng, lat). El mapa del formulario los pide por cuadros
// según lo que se ve, para elegirlos con un clic.
export async function municipiosEnCuadro(lng: number, lat: number): Promise<ContornoMunicipio[]> {
  if (!Number.isInteger(lng) || !Number.isInteger(lat) || lng < -119 || lng > -86 || lat < 14 || lat > 33) throw new Error('Cuadro inválido');
  const cuadro: Recuadro = [lng, lat, lng + 1, lat + 1];
  const ents = Object.keys(RECUADRO_ESTADO).filter((e) => cruzan(RECUADRO_ESTADO[e], cuadro));
  const porEstado = await Promise.all(ents.map((e) => municipiosEstado(e)));
  return porEstado.flat().filter((m) => cruzan(m.caja, cuadro)).map(({ cvegeo, nombre, anillos }) => ({ cvegeo, nombre, anillos }));
}
