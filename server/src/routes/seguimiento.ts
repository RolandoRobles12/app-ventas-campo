import { Router } from 'express';
import { db, Timestamp } from '../db.js';
import { resolveVendedorIds, getVendedoresDocs } from './_filters.js';
import { isEmptyRestriction, parseCsvParam, toIso } from '../firestore-helpers.js';
import { diaSemana, hoyMx, inicioDiaMx } from '../fechas.js';
import { COL_TERRITORIOS } from '../leads/modelo.js';
import { diasDeTrabajo, metasDe, productosPorId, type VendedorDoc } from './vendedores.js';

// "En vivo": cómo va hoy cada vendedor activo — dónde está, cuántas visitas
// lleva contra las que le tocan hoy y cuál fue la última. Incluye a quienes
// no han empezado, para que el admin vea de un vistazo quién falta.
export const seguimientoRouter = Router();

const esPropio = (v: { esNegocioNuevo?: boolean; propio?: boolean }) => !!v.esNegocioNuevo && v.propio !== false;

interface UbicacionDoc {
  lat: number;
  lng: number;
  createdAt: Timestamp;
}

interface VisitaDoc {
  nombreNegocio: string;
  esNegocioNuevo?: boolean;
  // false = negocio "nuevo" que ya era de alguien (no cuenta para la meta).
  propio?: boolean;
  resultado: string;
  prospectoId?: string | null;
  createdAt: Timestamp;
}

// Sin una jornada que "iniciar" a mano, "en ruta" se infiere de actividad
// real: el vendedor manda un ping de ubicación cada 5 min mientras la app
// está abierta (apps/seller/src/ubicacion.tsx), así que un ping reciente equivale a
// "trabajando ahora mismo". La ventana es más ancha que el intervalo de
// ping para tolerar que se salte un ciclo (pantalla apagada, sin señal, etc).
const VENTANA_EN_RUTA_MIN = 20;

seguimientoRouter.get('/', async (req, res) => {
  const { productoIds, vendedorIds } = req.query as { productoIds?: string; vendedorIds?: string };
  const ids = await resolveVendedorIds(parseCsvParam(vendedorIds), parseCsvParam(productoIds));
  const hoy = hoyMx();
  if (isEmptyRestriction(ids)) return res.json({ hoy, items: [] });

  const vendedores = (await getVendedoresDocs(ids))
    .map((d) => ({ id: d.id, ...(d.data() as VendedorDoc) }))
    .filter((v) => v.estado !== 'Baja');
  const productos = await productosPorId(vendedores.map((v) => v.productoId));

  const inicioHoy = Timestamp.fromDate(inicioDiaMx(hoy));
  const umbralActivo = Date.now() - VENTANA_EN_RUTA_MIN * 60 * 1000;

  const items = await Promise.all(vendedores.map(async (v) => {
    const [ubicacionSnap, visitasSnap, territoriosSnap] = await Promise.all([
      db.collection('ubicaciones').where('vendedorId', '==', v.id).orderBy('createdAt', 'desc').limit(1).get(),
      db.collection('visitas').where('vendedorId', '==', v.id).where('createdAt', '>=', inicioHoy)
        .select('nombreNegocio', 'resultado', 'createdAt', 'esNegocioNuevo', 'propio', 'prospectoId').get(),
      db.collection(COL_TERRITORIOS).where('vendedorIds', 'array-contains', v.id).select('nombre', 'activo').get(),
    ]);
    const ubicacion = ubicacionSnap.docs[0]?.data() as UbicacionDoc | undefined;
    const visitas = visitasSnap.docs.map((d) => d.data() as VisitaDoc).sort((a, b) => a.createdAt.toMillis() - b.createdAt.toMillis());
    const ultimaVisita = visitas[visitas.length - 1];
    const senal = ubicacion?.createdAt.toMillis() ?? 0;
    const actividadHoy = visitas.length > 0 || senal >= inicioHoy.toMillis();
    const trabajaHoy = diasDeTrabajo(v).includes(diaSemana(hoy));
    const metas = metasDe(v);
    const territorios = territoriosSnap.docs.filter((d) => d.get('activo') === true).map((d) => (d.data() as { nombre: string }).nombre).sort();
    return {
      id: v.id, nombre: v.nombre, iniciales: v.iniciales, color: v.color,
      producto: productos.get(v.productoId) ?? '—', zona: territorios.length ? territorios[0] + (territorios.length > 1 ? ` +${territorios.length - 1}` : '') : v.zona || v.ciudad || null,
      estado: senal >= umbralActivo ? 'en_ruta' : actividadHoy ? 'inactivo' : 'sin_actividad',
      ultimaSenal: ubicacion ? toIso(ubicacion.createdAt) : null,
      // La posición solo si es de hoy: la de ayer confunde en el mapa en vivo.
      posicion: ubicacion && senal >= inicioHoy.toMillis() ? { lat: ubicacion.lat, lng: ubicacion.lng } : null,
      visitasHoy: visitas.length,
      sinTerritorio: territorios.length === 0,
      // Metas del día que fija el líder (0 en su día de descanso).
      metaProspectos: trabajaHoy ? metas?.prospectos ?? 0 : 0,
      prospectosHoy: new Set(visitas.filter((x) => !x.esNegocioNuevo && x.prospectoId).map((x) => x.prospectoId)).size,
      metaExternos: trabajaHoy ? metas?.externos ?? 0 : 0,
      // Negocios nuevos: todos, y los que cuentan para la meta (los que ya
      // eran de alguien no cuentan).
      nuevosHoy: visitas.filter((x) => x.esNegocioNuevo).length,
      propiosHoy: visitas.filter(esPropio).length,
      primeraVisita: visitas[0] ? toIso(visitas[0].createdAt) : null,
      ultimaVisita: ultimaVisita ? { nombre: ultimaVisita.nombreNegocio, resultado: ultimaVisita.resultado, hora: toIso(ultimaVisita.createdAt) } : null,
    };
  }));

  const rango = { en_ruta: 0, inactivo: 1, sin_actividad: 2 } as const;
  items.sort((a, b) => rango[a.estado as keyof typeof rango] - rango[b.estado as keyof typeof rango] || b.visitasHoy - a.visitasHoy || a.nombre.localeCompare(b.nombre));
  res.json({ hoy, items });
});
