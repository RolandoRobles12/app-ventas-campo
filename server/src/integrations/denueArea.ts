// Búsqueda del DENUE por área geográfica y actividad económica (SCIAN), para
// armar listas grandes de prospectos de un territorio completo.
//
// Por qué no `Buscar` (el que usaban las rutas por día): `Buscar` es punto +
// radio de máximo 5 km y busca por palabra en el nombre. En un territorio
// grande se pierde todo lo que queda a más de 5 km del centro, y la palabra
// ("abarrotes") deja fuera a "Don Pepe" y mete coincidencias falsas.
// `BuscarAreaActEstr` filtra por municipio y por la clase de actividad que el
// INEGI le asignó a cada negocio, trae los resultados por páginas (sin tope
// de distancia) y además filtra por estrato (personal ocupado): el estrato 1
// (0 a 5 personas) es justo el micronegocio. `Cuantificar` da el conteo antes
// de importar. Documentación: https://www.inegi.org.mx/servicios/api_denue.html

import { DENUE_BASE, esCadenaOFranquicia, esComidaNoDeseada, esGiroExcluido, httpsGetText, type DenueRawResult } from './denue.js';
import { negocioIdDe } from '../negocios.js';

// Giros de la app → códigos SCIAN (2 a 6 dígitos: sector, subsector, rama,
// subrama o clase). Una clase (6) es lo más preciso; una rama (4) junta
// varias clases parecidas.
export const SCIAN_POR_GIRO: Record<string, string[]> = {
  'Comercio de abarrotes': ['461110'], // Tiendas de abarrotes, ultramarinos y misceláneas
  'Ferretería y tlapalería': ['467111'], // Ferreterías y tlapalerías
  'Papelerías': ['465311'], // Artículos de papelería
  'Restaurantes y alimentos': ['7225'], // Preparación de alimentos y bebidas (fondas, taquerías, cocinas…)
  'Talleres mecánicos': ['8111'], // Reparación y mantenimiento de automóviles y camiones
  'Estéticas y belleza': ['812110'], // Salones y clínicas de belleza y peluquerías
  'Farmacias': ['464111', '464112'], // Farmacias sin y con minisúper
};
export const GIROS_CON_SCIAN = Object.keys(SCIAN_POR_GIRO);

// Estratos del DENUE (personal ocupado), según la guía para desarrolladores.
// El 0 de la API significa "todos"; aquí se piden siempre uno por uno. Para
// Aviva interesan los chicos: el territorio nuevo trae marcado solo el 1.
export const ESTRATOS: Record<number, string> = {
  1: '0 a 5 personas', 2: '6 a 10 personas', 3: '11 a 30 personas', 4: '31 a 50 personas',
  5: '51 a 100 personas', 6: '101 a 250 personas', 7: '251 y más personas',
};

// Cuántos registros se piden por página (registro inicial y final cuentan
// desde 1 e incluyen ambos extremos). La documentación no dice un tope;
// 500 deja cada respuesta en unos cientos de KB y lejos del timeout.
export const TAMANO_PAGINA = 500;

export interface MunicipioArea { ent: string; mun: string } // '14', '039'

interface RawArea extends DenueRawResult {
  Num_Interior?: string;
  Ubicacion?: string;
  CLASE_ACTIVIDAD_ID?: string;
  AGEB?: string;
  Manzana?: string;
  AreaGeo?: string;
  Estrato?: string;
}

export interface NegocioDenue {
  negocioId: string;
  denueId: string;
  nombre: string;
  direccion: string;
  giro: string;
  claseActividad: string | null;
  claseId: string | null;
  estrato: string | null;
  telefono: string | null;
  lat: number | null;
  lng: number | null;
  municipio: string; // cvegeo de 5 dígitos
}

// El código SCIAN va en el nivel que le corresponde por su largo; los niveles
// de arriba se llenan con su prefijo (iguales a lo que implica el código).
function nivelesSCIAN(codigo: string): [string, string, string, string] {
  const c = codigo.trim();
  return [
    c.slice(0, 2),
    c.length >= 3 ? c.slice(0, 3) : '0',
    c.length >= 4 ? c.slice(0, 4) : '0',
    c.length === 6 ? c : '0',
  ];
}

async function pedir<T>(url: string): Promise<T[]> {
  let status: number, body: string;
  try {
    ({ status, body } = await httpsGetText(url, 25000));
  } catch (err: any) {
    throw new Error(`No se pudo conectar con el DENUE: ${err?.message || err}`);
  }
  if (status < 200 || status >= 300) throw new Error(`DENUE respondió ${status}: ${body.slice(0, 200)}`);
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    // Sin resultados, el DENUE a veces responde texto en vez de [].
    if (/no se encontraron|sin resultados/i.test(body)) return [];
    throw new Error(`DENUE respondió algo que no es JSON: ${body.slice(0, 200)}`);
  }
  return Array.isArray(data) ? (data as T[]) : [];
}

function token(): string {
  const t = process.env.DENUE_TOKEN;
  if (!t) throw new Error('DENUE_NOT_CONFIGURED');
  return t;
}

// Una página de negocios de un municipio, una actividad y un estrato.
// `inicio` cuenta desde 1. Devuelve también cuántos venían en la página
// (antes de los filtros de calidad), para saber si hay más.
export async function paginaArea(opts: {
  area: MunicipioArea; scian: string; estrato: number; giro: string; inicio: number; cantidad?: number;
}): Promise<{ negocios: NegocioDenue[]; recibidos: number; descartadosCalidad: number }> {
  const [sector, subsector, rama, clase] = nivelesSCIAN(opts.scian);
  const fin = opts.inicio + (opts.cantidad ?? TAMANO_PAGINA) - 1;
  const url = `${DENUE_BASE}/BuscarAreaActEstr/${opts.area.ent}/${opts.area.mun}/0/0/0/${sector}/${subsector}/${rama}/${clase}/0/${opts.inicio}/${fin}/0/${opts.estrato}/${token()}`;
  const raw = await pedir<RawArea>(url);
  const negocios: NegocioDenue[] = [];
  let descartadosCalidad = 0;
  for (const r of raw) {
    const nombre = (r.Nombre || r.Razon_social || 'Negocio sin nombre').trim();
    const calle = [r.Tipo_vialidad, r.Calle, r.Num_Exterior].filter(Boolean).join(' ');
    const ubic = (r.Ubicacion || '').split(',').map((s) => s.trim()).filter(Boolean)[1];
    const direccion = [calle, r.Colonia, r.Municipio || ubic].filter(Boolean).join(', ') || nombre;
    const clase = r.Clase_actividad || '';
    if (esGiroExcluido(nombre, direccion, clase) || esComidaNoDeseada(nombre, clase, opts.giro) || esCadenaOFranquicia(`${nombre} ${r.Razon_social ?? ''}`, direccion)) {
      descartadosCalidad++;
      continue;
    }
    const lat = r.Latitud ? parseFloat(r.Latitud) : NaN;
    const lng = r.Longitud ? parseFloat(r.Longitud) : NaN;
    const conCoords = Number.isFinite(lat) && Number.isFinite(lng);
    negocios.push({
      negocioId: negocioIdDe({ nombre, direccion, lat: conCoords ? lat : undefined, lng: conCoords ? lng : undefined }),
      denueId: String(r.Id),
      nombre, direccion, giro: opts.giro,
      claseActividad: clase || null,
      claseId: r.CLASE_ACTIVIDAD_ID || null,
      estrato: r.Estrato || null,
      telefono: r.Telefono?.trim() || null,
      lat: conCoords ? lat : null,
      lng: conCoords ? lng : null,
      municipio: `${opts.area.ent}${opts.area.mun}`,
    });
  }
  return { negocios, recibidos: raw.length, descartadosCalidad };
}

// Conteo por municipio y actividad, antes de importar (no aplica los filtros
// de calidad ni el recorte: es un tope). Una llamada por estrato.
export async function cuantificar(scian: string[], municipios: string[], estratos: number[]): Promise<{ scian: string; municipio: string; total: number }[]> {
  const out = new Map<string, { scian: string; municipio: string; total: number }>();
  for (const estrato of estratos) {
    const filas = await pedir<{ AE: string; AG: string; Total: string }>(
      `${DENUE_BASE}/Cuantificar/${scian.join(',')}/${municipios.join(',')}/${estrato}/${token()}`,
    );
    for (const f of filas) {
      const k = `${f.AE}|${f.AG}`;
      const prev = out.get(k) ?? { scian: f.AE, municipio: f.AG, total: 0 };
      prev.total += Number(f.Total) || 0;
      out.set(k, prev);
    }
  }
  return [...out.values()];
}
