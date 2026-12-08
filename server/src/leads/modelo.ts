// Territorios y sus listas de prospectos (leads).
//
// Un territorio es una región (municipios de un estado, opcionalmente
// recortada con un contorno), unos giros y los vendedores que la trabajan.
// Sus negocios se importan del DENUE a la colección `leads`, uno por negocio
// y producto (el id del documento es `${productoId}_${denueId}`: el mismo
// negocio no vive en dos territorios del mismo producto). Los vendedores del
// territorio comparten la lista: el primero que lo visita se lo queda (ver
// visitas.ts) y a los demás ya no les aparece.
import { geohashForLocation } from 'geofire-common';
import { db, Timestamp } from '../db.js';
import { chunkArray } from '../firestore-helpers.js';
import type { PuntoGeo } from '../integrations/denue.js';

export const COL_TERRITORIOS = 'territorios';
export const COL_LEADS = 'leads';

export type EstadoLead = 'disponible' | 'visitado';

export interface LeadDoc {
  territorioId: string;
  productoId: string;
  negocioId: string;
  denueId: string;
  nombre: string;
  direccion: string;
  giro: string;
  claseActividad: string | null;
  estrato: string | null;
  // Estrato del DENUE con el que se importó (1 a 7). Los importados antes no
  // lo tienen: se deduce del texto de `estrato`.
  estratoNum?: number;
  telefono: string | null;
  lat: number | null;
  lng: number | null;
  geohash: string | null;
  municipio: string;
  estado: EstadoLead;
  visitadoPor: string | null;
  visitadoEn: Timestamp | null;
  prospectoId: string | null;
  createdAt: Timestamp;
}

export interface ImportacionTerritorio {
  estado: 'pendiente' | 'importando' | 'lista' | 'error';
  // Cursor: índice de la tarea (municipio × actividad × estrato) y siguiente
  // registro a pedir de esa tarea (desde 1).
  tarea: number;
  registro: number;
  tareas: number;
  recibidos: number;
  creados: number;
  enOtroTerritorio: number;
  yaTrabajados: number;
  fueraDelRecorte: number;
  calidad: number;
  error: string | null;
  actualizadoEn: Timestamp | null;
  // Al editar la región, los giros o el tamaño: antes de importar se quitan
  // los negocios sin visitar que ya no entran. Cursor (id del último revisado)
  // y cuántos se quitaron.
  depurar?: boolean;
  depurarDespues?: string | null;
  depurados?: number;
}

export interface TerritorioDoc {
  nombre: string;
  productoId: string;
  estado: string; // clave de 2 dígitos
  municipios: { cvegeo: string; nombre: string }[];
  recorte: PuntoGeo[] | null;
  giros: string[];
  estratos: number[];
  vendedorIds: string[];
  activo: boolean;
  // Se está eliminando (por pasos): ya no le sale a nadie y no se edita.
  eliminando?: boolean;
  // Sube cada vez que cambia la búsqueda; un paso de importación que empezó
  // con otra versión no pisa el avance nuevo.
  busquedaVersion?: number;
  importacion: ImportacionTerritorio;
  // Contadores que se mantienen al importar y al visitar.
  total: number;
  visitados: number;
  creadoPor: string | null;
  createdAt: Timestamp;
}

export const idLead = (productoId: string, denueId: string) => `${productoId}_${denueId}`;
export const geohashDe = (lat: number | null, lng: number | null) => (lat != null && lng != null ? geohashForLocation([lat, lng]) : null);

// Territorios activos donde trabaja un vendedor. El filtro de activos va
// aquí y no en la consulta: así no depende de un índice compuesto (un
// vendedor tiene pocos territorios).
export async function territoriosDeVendedor(vendedorId: string): Promise<string[]> {
  const snap = await db.collection(COL_TERRITORIOS).where('vendedorIds', 'array-contains', vendedorId).select('activo').get();
  return snap.docs.filter((d) => d.get('activo') === true).map((d) => d.id);
}

// Negocios que ya se están trabajando en un producto: lo pendiente de un
// vendedor activo (de antes, en su lista) y lo visitado en los últimos 90
// días. No se importan a un territorio: llegarían repetidos. Se guarda unos
// minutos porque la importación lo consulta en cada paso.
const DIAS_SIN_REPETIR = 90;
const cacheTrabajados = new Map<string, { en: number; ids: Set<string> }>();
export async function negociosTrabajados(productoId: string): Promise<Set<string>> {
  const c = cacheTrabajados.get(productoId);
  if (c && Date.now() - c.en < 10 * 60 * 1000) return c.ids;
  const vendedores = (await db.collection('vendedores').where('productoId', '==', productoId).select('estado', 'prueba').get())
    .docs.filter((d) => d.get('estado') !== 'Baja' && !d.get('prueba')).map((d) => d.id);
  const limite = Date.now() - DIAS_SIN_REPETIR * 86_400_000;
  const snaps = await Promise.all(chunkArray(vendedores).map((ids) => db.collection('prospectos')
    .where('vendedorId', 'in', ids).select('negocioId', 'estado', 'createdAt', 'visitadoEn').get()));
  const out = new Set<string>();
  for (const d of snaps.flatMap((s) => s.docs)) {
    const id = d.get('negocioId') as string | undefined;
    if (!id) continue;
    const cuando = ((d.get('visitadoEn') ?? d.get('createdAt')) as Timestamp | undefined)?.toMillis() ?? 0;
    if (d.get('estado') === 'por_visitar' || cuando >= limite) out.add(id);
  }
  cacheTrabajados.set(productoId, { en: Date.now(), ids: out });
  return out;
}
