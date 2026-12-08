// Catálogo Único de Claves Geoestadísticas del INEGI (estados, municipios y
// su contorno). Con él el líder elige la región de un territorio por
// municipio, que es como busca el DENUE por área. Servicio público, sin
// token: https://gaia.inegi.org.mx/wscatgeo/v2/
import { httpsGetText } from './denue.js';

const BASE = 'https://gaia.inegi.org.mx/wscatgeo/v2';
const DIA_MS = 24 * 3600 * 1000;
const cache = new Map<string, { en: number; valor: unknown }>();

async function pedir<T>(ruta: string): Promise<T> {
  const c = cache.get(ruta);
  if (c && Date.now() - c.en < DIA_MS) return c.valor as T;
  const { status, body } = await httpsGetText(`${BASE}${ruta}`, 20000).catch((err) => {
    throw new Error(`No se pudo consultar el catálogo del INEGI: ${err?.message || err}`);
  });
  if (status < 200 || status >= 300) throw new Error(`El catálogo del INEGI respondió ${status}`);
  const valor = JSON.parse(body) as T;
  cache.set(ruta, { en: Date.now(), valor });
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
