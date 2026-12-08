import { Router } from 'express';
import { db, Timestamp } from '../db.js';
import { toIso } from '../firestore-helpers.js';
import { DIAS_POR_DEFECTO, configGuardada, type RutaConfig } from '../rutas/planificador.js';

export const vendedoresRouter = Router();

export interface ZonaPunto { lat: number; lng: number }

export interface VendedorDoc {
  nombre: string;
  iniciales: string;
  color: string;
  email: string | null;
  // 'Activo' | 'Baja' ('Pausado' solo en vendedores viejos de aviva-hr).
  estado: string;
  productoId: string;
  giros: string[];
  // Datos que vienen de la base de colaboradores de aviva-recruiting (ver equipo.ts).
  puesto?: string;
  zona?: string;
  tienda?: string;
  entidad?: string;
  hubManagerNombre?: string;
  headNombre?: string;
  fuente?: string;
  // Vendedor de prueba de un admin (ver prueba.ts).
  prueba?: boolean;
  bajaEn?: Timestamp | null;
  bajaMotivo?: string | null;
  // Zona, giros y ritmo de su última ruta por día (ya no se planean: se
  // sigue leyendo para las metas de quien todavía no tiene `metas`).
  rutaConfig?: RutaConfig | null;
  // Metas diarias que le fija el líder: visitas a prospectos de su lista y
  // negocios externos (nuevos que encuentra él en la calle).
  metas?: MetasVendedor | null;
  // Campos del asistente de rutas anterior: solo se leen para precargar el
  // planeador de un vendedor que todavía no tiene `rutaConfig`.
  ciudad?: string;
  colonia?: string | null;
  zonaPoligonos?: ZonaPunto[][] | null;
  // Cuándo vio el recorrido de bienvenida de la app (ver POST /auth/onboarding).
  onboardingVisto?: Timestamp | null;
  // Última versión de "Novedades" que vio (ver POST /auth/novedades).
  novedadesVistas?: string | null;
  // El admin pidió grabar sus sesiones de la app hasta este día (YYYY-MM-DD,
  // inclusive), aparte del muestreo general (ver routes/grabaciones.ts).
  grabarHasta?: string | null;
}

export interface MetasVendedor { prospectos: number; externos: number }
export const META_MAX = 200;

// Sus metas del día. Quien aún no tiene `metas` conserva las de su última
// ruta por día (visitas planeadas y negocios nuevos).
export function metasDe(v: Pick<VendedorDoc, 'metas' | 'rutaConfig'> | undefined): MetasVendedor | null {
  if (v?.metas) return v.metas;
  const c = configGuardada(v?.rutaConfig);
  return c ? { prospectos: Math.max(0, c.visitasPorDia - (c.propiosPorDia || 0)), externos: c.propiosPorDia || 0 } : null;
}

// Días de la semana en que trabaja (0 = domingo). Las metas se esperan solo
// esos días. Sin configuración guardada, de lunes a sábado.
export function diasDeTrabajo(v: Pick<VendedorDoc, 'rutaConfig'> | undefined): number[] {
  return configGuardada(v?.rutaConfig)?.dias ?? DIAS_POR_DEFECTO;
}

export async function productosPorId(ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)].filter(Boolean);
  const map = new Map<string, string>();
  await Promise.all(
    unique.map(async (id) => {
      const doc = await db.collection('productos').doc(id).get();
      if (doc.exists) map.set(id, (doc.data() as { nombre: string }).nombre);
    }),
  );
  return map;
}

export function shapeVendedor(id: string, v: VendedorDoc, productoNombre?: string) {
  return {
    id,
    nombre: v.nombre,
    iniciales: v.iniciales,
    color: v.color,
    email: v.email,
    estado: v.estado === 'Baja' ? 'Baja' : 'Activo',
    producto: productoNombre ?? '—',
    productoId: v.productoId,
    giros: v.giros || [],
    puesto: v.puesto ?? null,
    zona: v.zona || v.ciudad || null,
    tienda: v.tienda ?? null,
    hubManagerNombre: v.hubManagerNombre ?? null,
    headNombre: v.headNombre ?? null,
    fuente: v.fuente ?? null,
    prueba: !!v.prueba,
    bajaEn: toIso(v.bajaEn ?? null),
    bajaMotivo: v.bajaMotivo ?? null,
    // Siempre en la forma actual (varias zonas), aunque se haya guardado con la vieja.
    rutaConfig: configGuardada(v.rutaConfig),
    metas: metasDe(v),
    onboardingVisto: toIso(v.onboardingVisto ?? null),
    novedadesVistas: v.novedadesVistas ?? null,
    grabarHasta: v.grabarHasta ?? null,
    // Para precargar el planeador cuando aún no hay rutaConfig.
    rutaAnterior: v.rutaConfig ? null : {
      etiqueta: [v.colonia, v.ciudad].filter(Boolean).join(', '),
      poligonos: v.zonaPoligonos ?? null,
    },
  };
}

export type VendedorShape = ReturnType<typeof shapeVendedor>;

vendedoresRouter.get('/', async (_req, res) => {
  const snap = await db.collection('vendedores').get();
  const docs = snap.docs.map((d) => ({ id: d.id, data: d.data() as VendedorDoc }));
  const productos = await productosPorId(docs.map((d) => d.data.productoId));
  const out = docs.map((d) => shapeVendedor(d.id, d.data, productos.get(d.data.productoId)));
  out.sort((a, b) => a.nombre.localeCompare(b.nombre));
  res.json(out);
});

vendedoresRouter.get('/:id', async (req, res) => {
  const doc = await db.collection('vendedores').doc(req.params.id).get();
  if (!doc.exists) return res.status(404).json({ error: 'not_found' });
  const v = doc.data() as VendedorDoc;
  const productos = await productosPorId([v.productoId]);
  res.json(shapeVendedor(doc.id, v, productos.get(v.productoId)));
});

// El líder fija las metas diarias de cada vendedor.
vendedoresRouter.put('/:id/metas', async (req, res) => {
  const n = (x: unknown) => Math.round(Number(x));
  const prospectos = n(req.body?.prospectos);
  const externos = n(req.body?.externos);
  const valida = (x: number) => Number.isFinite(x) && x >= 0 && x <= META_MAX;
  if (!valida(prospectos) || !valida(externos)) return res.status(400).json({ error: 'METAS_INVALIDAS', message: `Las metas van de 0 a ${META_MAX}.` });
  const ref = db.collection('vendedores').doc(req.params.id);
  if (!(await ref.get()).exists) return res.status(404).json({ error: 'NOT_FOUND', message: 'No existe ese vendedor.' });
  await ref.update({ metas: { prospectos, externos } });
  res.json({ prospectos, externos });
});
