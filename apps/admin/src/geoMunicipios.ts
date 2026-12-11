// Municipios del país para elegir la región de un territorio: el catálogo
// (para buscar por nombre) y sus contornos por cuadros de 1°. Son archivos
// estáticos de la app (public/geo/, los genera scripts/geo-municipios.mjs):
// cargan al momento, sin pasar por el servidor ni por el INEGI.
import type { ContornoGeo } from './api';

const BASE = `${import.meta.env.BASE_URL}geo/v1`;
const ESCALA = 1e4;

export type Recuadro = [oeste: number, sur: number, este: number, norte: number];
export interface EstadoCat { cve: string; nombre: string; abrev: string }
export interface MunicipioCat { cvegeo: string; nombre: string; poblacion: number; caja: Recuadro }
export interface CatalogoGeo { estados: EstadoCat[]; municipios: MunicipioCat[] }
export interface ContornoCat { cvegeo: string; nombre: string; anillos: ContornoGeo }

async function json<T>(ruta: string): Promise<T> {
  const r = await fetch(`${BASE}/${ruta}`);
  if (!r.ok) throw new Error(`No se pudo leer ${ruta} (${r.status})`);
  return r.json() as Promise<T>;
}

let catalogo: Promise<CatalogoGeo> | null = null;
export function catalogoGeo(): Promise<CatalogoGeo> {
  catalogo ??= json<{ estados: [string, string, string][]; municipios: [string, string, number, number, number, number, number][] }>('municipios.json')
    .then((d) => ({
      estados: d.estados.map(([cve, nombre, abrev]) => ({ cve, nombre, abrev })),
      municipios: d.municipios.map(([cvegeo, nombre, poblacion, o, s, e, n]) => ({ cvegeo, nombre, poblacion, caja: [o, s, e, n] as Recuadro })),
    }));
  catalogo.catch(() => { catalogo = null; });
  return catalogo;
}

// [x0, y0, dx1, dy1, …] en diezmilésimas de grado → [[lng, lat], …].
function decodificar(plano: number[]): [number, number][] {
  const out: [number, number][] = [];
  let x = 0, y = 0;
  for (let i = 0; i + 1 < plano.length; i += 2) {
    x += plano[i]; y += plano[i + 1];
    out.push([x / ESCALA, y / ESCALA]);
  }
  return out;
}

const cuadros = new Map<string, Promise<ContornoCat[]>>();
// Los municipios que tocan el cuadro de 1° con esquina suroeste (lng, lat).
// Fuera de México no hay archivo: lista vacía.
export function cuadroGeo(clave: string): Promise<ContornoCat[]> {
  let p = cuadros.get(clave);
  if (!p) {
    p = fetch(`${BASE}/cuadros/${clave}.json`)
      .then((r) => (r.ok && r.headers.get('content-type')?.includes('json') ? r.json() : []))
      .then((lista: [string, string, number[][]][]) => lista.map(([cvegeo, nombre, anillos]) => ({ cvegeo, nombre, anillos: anillos.map(decodificar) })));
    cuadros.set(clave, p);
    p.catch(() => cuadros.delete(clave));
  }
  return p;
}

// Las claves de los cuadros de 1° que toca un recuadro.
export function cuadrosDe([oeste, sur, este, norte]: Recuadro): string[] {
  const out: string[] = [];
  for (let x = Math.floor(oeste); x <= Math.floor(este); x++) for (let y = Math.floor(sur); y <= Math.floor(norte); y++) out.push(`${x}_${y}`);
  return out;
}
