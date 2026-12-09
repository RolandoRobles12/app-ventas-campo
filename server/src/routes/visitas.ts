import { Router } from 'express';
import { db, Timestamp, FieldPath, FieldValue } from '../db.js';
import { toIso, haversineMetros, chunkArray, parseDateRangeQuery, parseCsvParam, isEmptyRestriction, parseCapturadoEn } from '../firestore-helpers.js';
import { requireAdmin, puedeActuarComoVendedor, vendedorAjeno } from '../auth.js';
import { productosPorId } from './vendedores.js';
import { esFechaIso, fechaMx, sumarDias } from '../fechas.js';
import { resolveVendedorIds } from './_filters.js';
import { esNegocioIdValido, negocioIdDe } from '../negocios.js';
import { llamadasDeNegocio, normalizarTelefono } from './llamadas.js';
import { evaluarPunto, zonasDeVendedor } from '../zonasRestringidas.js';
import { buscarDuplicado, type MotivoDuplicado } from '../duplicados.js';
import { leerConfigApp } from '../configApp.js';
import { sospechasGps, type SospechaGps } from '../sospechaGps.js';
import { ligar, SOLICITUD, type ResultadoLigar, type Vinculo } from '../solicitudes.js';
import { idsDePrueba } from '../prueba.js';
import { COL_LEADS, COL_TERRITORIOS, cambioCelda, celdaDe, resumenRef, territoriosDeVendedor, type LeadDoc } from '../leads/modelo.js';

export const visitasRouter = Router();

const MAX_FOTOS_POR_VISITA = 5;
const RESULTADO_REAGENDA = 'Se reagenda visita';
// "Cerrado o no existe" se puede registrar desde donde sea: justo no hay
// negocio en el punto al que habría que acercarse.
const RESULTADO_NO_VALIDO = 'No es un negocio válido o existente';
// Una visita que llega con más retraso que esto se capturó sin señal y se
// reenvía desde la cola de la tablet: si se rechazara, se perdería (la cola
// descarta los rechazos). Se guarda marcada en vez de rechazarla.
const RETRASO_COLA_MS = 5 * 60_000;

export interface VisitaDoc {
  vendedorId: string;
  // Foto del vendedor al momento de la visita: la historia no cambia si
  // después cambia de producto, de zona o deja de estar activo. Visitas
  // guardadas antes de este campo lo reciben con backfill-historial.ts; si
  // falta, se usa el dato actual del vendedor.
  vendedorNombre?: string;
  productoId?: string | null;
  productoNombre?: string | null;
  zona?: string | null;
  hubManagerNombre?: string | null;
  // Negocio visitado (ver negocios.ts): junta su historial aunque lo hayan
  // visitado vendedores distintos.
  negocioId?: string | null;
  prospectoId: string | null;
  // Si vino de la lista de un territorio: cuál negocio y de qué territorio.
  // `leadDeOtro`: otro vendedor ya lo había visitado (se queda con él).
  leadId?: string | null;
  territorioId?: string | null;
  leadDeOtro?: boolean;
  esNegocioNuevo: boolean;
  // Solo en negocios nuevos: false si en realidad ya era de alguien (estaba
  // en una ruta o se visitó hace poco). No cuenta para la meta de propios.
  propio?: boolean;
  nombreNegocio: string;
  direccion: string;
  resultado: string;
  notas: string | null;
  fotos: string[];
  // Ya no se escribe: solo se lee por compatibilidad con visitas guardadas
  // antes de soportar varias fotos por visita.
  fotoUrl?: string | null;
  lat: number | null;
  lng: number | null;
  gpsAccuracy: number | null;
  ubicacionValida: boolean | null;
  distanciaValidacionMetros: number | null;
  // Cerco: la visita llegó desde la cola sin señal y estaba fuera de la
  // distancia permitida (no se pudo bloquear a tiempo).
  fueraDeCerco?: boolean;
  // El vendedor dijo que el negocio está en otro lugar: su GPS de esta visita
  // queda como propuesta de ubicación para que el líder la acepte o descarte.
  ubicacionReportada?: 'pendiente' | 'aceptada' | 'descartada';
  // Señales de GPS falso (ver sospechaGps.ts).
  sospechaGps?: SospechaGps[];
  // "Hizo solicitud": la solicitud de HubSpot que le corresponde (ver
  // solicitudes.ts). solicitudPendiente = todavía sin ligar.
  dealId?: string | null;
  dealNombre?: string | null;
  solicitudPendiente?: boolean;
  vinculoSolicitud?: Vinculo;
  // El resultado se corrigió después (tipificó mal): el que puso primero.
  resultadoOriginal?: string;
  tipificacionCorregida?: boolean;
  createdAt: Timestamp;
}

interface ProspectoDoc {
  vendedorId?: string;
  negocioId?: string;
  nombre: string;
  direccion: string;
  origen?: string;
  lat?: number | null;
  lng?: number | null;
  leadId?: string | null;
  territorioId?: string | null;
}

// El primero que visita un prospecto de un territorio se lo queda: se le crea
// en su lista (como prospecto suyo, para que "Volver otro día" y las llamadas
// funcionen igual) y el negocio deja de aparecerle a los demás. Si otro ya lo
// había visitado, la visita se guarda igual (sí fue) pero el negocio no cambia
// de dueño. Devuelve el prospecto suyo y si el negocio ya era de otro.
async function tomarLead(leadId: string, vendedorId: string): Promise<{ prospecto: ProspectoDoc & { id: string }; deOtro: boolean } | null> {
  const leadRef = db.collection(COL_LEADS).doc(leadId);
  // Un vendedor de prueba no se queda con el negocio: a los reales les sigue
  // saliendo. Se reutiliza su prospecto si ya lo había visitado.
  const prueba = (await idsDePrueba()).has(vendedorId);
  if (prueba) {
    const ya = await db.collection('prospectos').where('vendedorId', '==', vendedorId).where('leadId', '==', leadId).limit(1).get();
    if (!ya.empty) return { prospecto: { id: ya.docs[0].id, ...(ya.docs[0].data() as ProspectoDoc) }, deOtro: false };
  }
  return db.runTransaction(async (tx) => {
    const d = await tx.get(leadRef);
    if (!d.exists) return null;
    const l = d.data() as LeadDoc;
    // Ya era suyo (p. ej. la visita se reenvió desde la cola sin señal).
    if (l.visitadoPor === vendedorId && l.prospectoId) {
      const p = await tx.get(db.collection('prospectos').doc(l.prospectoId));
      if (p.exists) return { prospecto: { id: p.id, ...(p.data() as ProspectoDoc) }, deOtro: false };
    }
    const deOtro = l.estado !== 'disponible' && l.visitadoPor !== vendedorId;
    const pRef = db.collection('prospectos').doc();
    const data = {
      vendedorId, negocioId: l.negocioId, denueId: l.denueId, nombre: l.nombre, direccion: l.direccion,
      giro: l.giro, telefono: l.telefono, lat: l.lat, lng: l.lng, origen: 'territorio', leadId, territorioId: l.territorioId,
      estado: 'por_visitar', createdAt: Timestamp.now(),
    };
    tx.set(pRef, data);
    if (!deOtro && !prueba) {
      tx.update(leadRef, { estado: 'visitado', visitadoPor: vendedorId, visitadoEn: Timestamp.now(), prospectoId: pRef.id });
      if (l.estado === 'disponible') {
        tx.update(db.collection(COL_TERRITORIOS).doc(l.territorioId), { visitados: FieldValue.increment(1) });
        const celda = celdaDe(l.geohash);
        if (celda) tx.set(resumenRef(l.territorioId), cambioCelda(celda, -1), { merge: true });
      }
    }
    return { prospecto: { id: pRef.id, ...data }, deOtro };
  });
}

// Día al que regresa un negocio con "Volver otro día": el que eligió el
// vendedor (si es después del día de la visita) o el día siguiente.
function fechaReagenda(elegida: string | undefined, en: Timestamp): string {
  const dia = fechaMx(en.toDate());
  return esFechaIso(elegida) && elegida > dia ? elegida : sumarDias(dia, 1);
}

function parseCoord(raw: string | undefined, min: number, max: number): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

function fotosDeVisita(v: VisitaDoc): string[] {
  return v.fotos && v.fotos.length ? v.fotos : v.fotoUrl ? [v.fotoUrl] : [];
}

function shape(id: string, v: VisitaDoc) {
  return {
    id,
    vendedorId: v.vendedorId,
    negocioId: v.negocioId ?? null,
    prospectoId: v.prospectoId,
    esNegocioNuevo: v.esNegocioNuevo,
    // Negocio nuevo que cuenta para la meta (null si venía en la ruta).
    propio: v.esNegocioNuevo ? v.propio !== false : null,
    nombreNegocio: v.nombreNegocio,
    direccion: v.direccion,
    resultado: v.resultado,
    notas: v.notas,
    fotos: fotosDeVisita(v),
    lat: v.lat ?? null,
    lng: v.lng ?? null,
    ubicacionValida: v.ubicacionValida ?? null,
    distanciaValidacionMetros: v.distanciaValidacionMetros ?? null,
    fueraDeCerco: !!v.fueraDeCerco,
    ubicacionReportada: v.ubicacionReportada ?? null,
    sospechaGps: v.sospechaGps ?? [],
    dealId: v.dealId ?? null,
    dealNombre: v.dealNombre ?? null,
    solicitudPendiente: !!v.solicitudPendiente,
    vinculoSolicitud: v.vinculoSolicitud ?? null,
    resultadoOriginal: v.tipificacionCorregida ? v.resultadoOriginal ?? null : null,
    createdAt: toIso(v.createdAt),
  };
}

function encodeCursor(createdAt: Timestamp, id: string): string {
  return Buffer.from(`${createdAt.toMillis()}_${id}`, 'utf-8').toString('base64url');
}

function decodeCursor(cursor: string): { millis: number; id: string } | null {
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf-8');
    const sep = raw.lastIndexOf('_');
    if (sep < 0) return null;
    const millis = Number(raw.slice(0, sep));
    const id = raw.slice(sep + 1);
    return Number.isFinite(millis) && id ? { millis, id } : null;
  } catch {
    return null;
  }
}

interface VendedorActual { nombre: string; productoId: string; activo: boolean }

async function vendedoresPorId(ids: string[]): Promise<Map<string, VendedorActual>> {
  const unique = [...new Set(ids)];
  const map = new Map<string, VendedorActual>();
  await Promise.all(unique.map(async (id) => {
    const doc = await db.collection('vendedores').doc(id).get();
    if (!doc.exists) return;
    const d = doc.data() as { nombre: string; productoId: string; estado?: string };
    map.set(id, { nombre: d.nombre, productoId: d.productoId, activo: d.estado !== 'Baja' });
  }));
  return map;
}

// Visitas con el nombre y producto que tenía el vendedor al hacerlas (o el
// actual, si la visita es anterior a la foto) y si sigue activo hoy.
async function conVendedor<T extends VisitaDoc & { id: string }>(visitas: T[]) {
  const vendedorMap = await vendedoresPorId(visitas.map((v) => v.vendedorId));
  const faltantes = visitas.filter((v) => !v.productoNombre).map((v) => vendedorMap.get(v.vendedorId)?.productoId ?? '');
  const productoNombres = await productosPorId(faltantes.filter(Boolean));
  return visitas.map((v) => {
    const vd = vendedorMap.get(v.vendedorId);
    return {
      id: v.id,
      vendedorId: v.vendedorId,
      vendedorNombre: v.vendedorNombre || vd?.nombre || '—',
      vendedorActivo: vd?.activo ?? false,
      producto: v.productoNombre || (vd ? productoNombres.get(vd.productoId) : null) || '—',
      negocioId: v.negocioId ?? null,
      prospectoId: v.prospectoId ?? null,
      esNegocioNuevo: v.esNegocioNuevo,
      propio: v.esNegocioNuevo ? v.propio !== false : null,
      nombreNegocio: v.nombreNegocio,
      direccion: v.direccion,
      resultado: v.resultado,
      notas: v.notas,
      fotos: fotosDeVisita(v),
      lat: v.lat ?? null,
      lng: v.lng ?? null,
      ubicacionValida: v.ubicacionValida ?? null,
      distanciaValidacionMetros: v.distanciaValidacionMetros ?? null,
      fueraDeCerco: !!v.fueraDeCerco,
      ubicacionReportada: v.ubicacionReportada ?? null,
      sospechaGps: v.sospechaGps ?? [],
      dealId: v.dealId ?? null,
      dealNombre: v.dealNombre ?? null,
      solicitudPendiente: !!v.solicitudPendiente,
      vinculoSolicitud: v.vinculoSolicitud ?? null,
      resultadoOriginal: v.tipificacionCorregida ? v.resultadoOriginal ?? null : null,
      createdAt: toIso(v.createdAt),
    };
  });
}

// Últimas visitas a un negocio, de cualquier vendedor (activo o no).
export async function visitasDeNegocio(negocioId: string, limite: number): Promise<(VisitaDoc & { id: string })[]> {
  const snap = await db.collection('visitas').where('negocioId', '==', negocioId)
    .orderBy('createdAt', 'desc').limit(limite).get();
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as VisitaDoc) }));
}

// Lista de visitas individuales con filtros combinables: uno o varios
// vendedores, uno o varios productos (si no se dan vendedores directamente,
// se resuelve a los vendedores de esos productos), uno o varios resultados,
// y rango de fechas. Paginado con cursor (no offset), porque la colección
// crece sin límite.
// Origen del negocio visitado: 'nuevo' (lo encontró el vendedor en la calle)
// o 'ruta' (venía en su ruta: del DENUE o agregado por el admin).
export const ORIGENES_VISITA = ['nuevo', 'ruta'] as const;
const origenDe = (v: { esNegocioNuevo?: boolean }) => (v.esNegocioNuevo ? 'nuevo' : 'ruta');

// Alertas para el líder: 'ubicacion' (reportó que el negocio está en otro
// lugar y falta revisarlo, o llegó sin señal fuera del cerco) y 'gps'
// (señales de GPS falso).
export const ALERTAS_VISITA = ['ubicacion', 'gps', 'solicitud'] as const;
function tieneAlerta(v: VisitaDoc, alertas: string[]): boolean {
  return (alertas.includes('ubicacion') && (v.ubicacionReportada === 'pendiente' || !!v.fueraDeCerco))
    || (alertas.includes('gps') && !!v.sospechaGps?.length)
    || (alertas.includes('solicitud') && !!v.solicitudPendiente);
}

visitasRouter.get('/', requireAdmin, async (req, res) => {
  const { vendedorIds, productoIds, resultados, origenes, alertas, desde, hasta, cursor, limit } = req.query as {
    vendedorIds?: string; productoIds?: string; resultados?: string; origenes?: string; alertas?: string;
    desde?: string; hasta?: string; cursor?: string; limit?: string;
  };

  const vendedorIdList = parseCsvParam(vendedorIds);
  const productoIdList = parseCsvParam(productoIds);
  const resultadoList = parseCsvParam(resultados);
  const origenList = parseCsvParam(origenes).filter((o) => (ORIGENES_VISITA as readonly string[]).includes(o));
  // Los dos orígenes juntos = sin filtro.
  const filtraOrigen = origenList.length === 1;
  const alertaList = parseCsvParam(alertas).filter((a) => (ALERTAS_VISITA as readonly string[]).includes(a));
  const pageSize = Math.max(1, Math.min(100, parseInt(limit || '', 10) || 20));
  const rango = parseDateRangeQuery(desde, hasta);
  const cur = cursor ? decodeCursor(cursor) : null;

  const ids = await resolveVendedorIds(vendedorIdList, productoIdList);
  if (isEmptyRestriction(ids)) return res.json({ items: [], nextCursor: null });

  const idChunks = ids ? chunkArray(ids) : [null];
  // Se pide de más cuando hay filtro de resultado u origen porque Firestore no
  // permite combinar el 'in' de vendedorId con otro filtro de igualdad en la
  // misma consulta sin un índice dedicado; en vez de eso, se filtra en
  // memoria después de traer los datos (mismo patrón que ya usa /evidencias).
  const overfetch = resultadoList.length || filtraOrigen || alertaList.length ? pageSize * 3 : pageSize;

  const chunkResults = await Promise.all(idChunks.map(async (chunkIds) => {
    let query: FirebaseFirestore.Query = db.collection('visitas');
    if (chunkIds) query = query.where('vendedorId', 'in', chunkIds);
    if (rango) query = query.where('createdAt', '>=', Timestamp.fromDate(rango.start)).where('createdAt', '<', Timestamp.fromDate(rango.end));
    query = query.orderBy('createdAt', 'desc').orderBy(FieldPath.documentId(), 'desc');
    if (cur) query = query.startAfter(Timestamp.fromMillis(cur.millis), cur.id);
    const snap = await query.limit(overfetch).get();
    return snap.docs;
  }));

  // Top-K merge: cada bloque ya viene ordenado desc por (createdAt, id).
  const desc = (a: FirebaseFirestore.QueryDocumentSnapshot, b: FirebaseFirestore.QueryDocumentSnapshot) => {
    const ta = (a.data().createdAt as Timestamp).toMillis();
    const tb = (b.data().createdAt as Timestamp).toMillis();
    if (tb !== ta) return tb - ta;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  };
  const merged = chunkResults.flat().sort(desc);

  // Un bloque que llegó al límite puede tener más visitas después de su
  // última: lo leído solo está completo hasta la más reciente de esas
  // "fronteras". Lo de después se lee en la siguiente página.
  const fronteras = chunkResults.filter((c) => c.length >= overfetch).map((c) => c[c.length - 1]).sort(desc);
  const frontera = fronteras[0] ?? null;
  const completos = frontera ? merged.slice(0, merged.indexOf(frontera) + 1) : merged;

  let visitas = completos.map((d) => ({ id: d.id, ...(d.data() as VisitaDoc) }));
  if (resultadoList.length) visitas = visitas.filter((v) => resultadoList.includes(v.resultado));
  if (filtraOrigen) visitas = visitas.filter((v) => origenDe(v) === origenList[0]);
  if (alertaList.length) visitas = visitas.filter((v) => tieneAlerta(v, alertaList));

  let pagina = visitas;
  let nextCursor: string | null = null;
  if (visitas.length > pageSize) {
    pagina = visitas.slice(0, pageSize);
    const ultimo = pagina[pagina.length - 1];
    nextCursor = encodeCursor(ultimo.createdAt, ultimo.id);
  } else if (frontera) {
    // Con filtro, una página puede quedar corta: se sigue desde la frontera.
    nextCursor = encodeCursor(frontera.data().createdAt as Timestamp, frontera.id);
  }

  res.json({ items: await conVendedor(pagina), nextCursor });
});

// El líder revisa una ubicación que reportó el vendedor ("el negocio está en
// otro lugar"): al aceptarla, el negocio queda en ese punto en todas las
// rutas donde está (el cerco y "hecha en el negocio" se miden contra él).
visitasRouter.post('/:id/ubicacion', requireAdmin, async (req, res) => {
  const accion = req.body?.accion;
  if (accion !== 'aceptar' && accion !== 'descartar') return res.status(400).json({ error: 'ACCION_INVALIDA', message: 'Acción inválida.' });
  const ref = db.collection('visitas').doc(req.params.id);
  const doc = await ref.get();
  const v = doc.data() as VisitaDoc | undefined;
  if (!v) return res.status(404).json({ error: 'NOT_FOUND', message: 'Esa visita ya no existe.' });
  if (accion === 'aceptar') {
    if (v.lat == null || v.lng == null) return res.status(400).json({ error: 'SIN_UBICACION', message: 'Esa visita no tiene ubicación.' });
    const negocios = v.negocioId
      ? (await db.collection('prospectos').where('negocioId', '==', v.negocioId).get()).docs
      : v.prospectoId ? [await db.collection('prospectos').doc(v.prospectoId).get()].filter((d) => d.exists) : [];
    const batch = db.batch();
    negocios.forEach((d) => batch.update(d.ref, { lat: v.lat, lng: v.lng, ubicacionCorregidaEn: Timestamp.now() }));
    batch.update(ref, { ubicacionReportada: 'aceptada', ubicacionValida: true, distanciaValidacionMetros: 0 });
    await batch.commit();
    return res.json({ ok: true, negocios: negocios.length });
  }
  await ref.update({ ubicacionReportada: 'descartada' });
  res.json({ ok: true });
});

// Historial completo de un negocio (todas sus visitas, de cualquier
// vendedor) y quién lo tiene hoy en su ruta.
const MAX_HISTORIAL_NEGOCIO = 200;

visitasRouter.get('/negocio/:negocioId', requireAdmin, async (req, res) => {
  const { negocioId } = req.params;
  if (!esNegocioIdValido(negocioId)) return res.status(400).json({ error: 'negocio_invalido' });
  const [visitas, prospectosSnap, llamadas] = await Promise.all([
    visitasDeNegocio(negocioId, MAX_HISTORIAL_NEGOCIO),
    db.collection('prospectos').where('negocioId', '==', negocioId).get(),
    // Si el índice de llamadas aún se está creando, el historial sale igual.
    llamadasDeNegocio(negocioId, MAX_HISTORIAL_NEGOCIO).catch((err) => {
      console.error('llamadas del negocio:', err?.message || err);
      return [];
    }),
  ]);
  const prospectos = prospectosSnap.docs.map((d) => d.data() as ProspectoDoc & { giro?: string | null; telefono?: string | null; estado?: string; fechaPlan?: string | null; citaFecha?: string | null; citaHora?: string | null });
  const ficha = prospectos[0];
  const enRuta = prospectos.find((p) => p.estado === 'por_visitar' && p.vendedorId);
  const vendedorEnRuta = enRuta ? (await vendedoresPorId([enRuta.vendedorId!])).get(enRuta.vendedorId!) : undefined;
  res.json({
    negocioId,
    nombre: ficha?.nombre ?? visitas[0]?.nombreNegocio ?? 'Negocio',
    direccion: ficha?.direccion ?? visitas[0]?.direccion ?? '',
    giro: ficha?.giro ?? null,
    telefono: ficha?.telefono ?? null,
    enRuta: enRuta ? {
      vendedorNombre: vendedorEnRuta?.nombre ?? '—', fechaPlan: enRuta.fechaPlan ?? null,
      citaHora: enRuta.citaFecha && enRuta.citaFecha === enRuta.fechaPlan ? enRuta.citaHora ?? null : null,
    } : null,
    visitas: await conVendedor(visitas),
    llamadas,
  });
});

visitasRouter.get('/vendedor/:vendedorId', requireAdmin, async (req, res) => {
  const snap = await db.collection('visitas')
    .where('vendedorId', '==', req.params.vendedorId)
    .orderBy('createdAt', 'desc')
    .limit(100)
    .get();
  res.json(snap.docs.map((d) => shape(d.id, d.data() as VisitaDoc)));
});

// Las fotos ya no llegan como multipart: la app del vendedor las sube directo
// a Firebase Storage con el SDK cliente (ver apps/seller/src/uploadFotos.ts)
// y aquí solo llegan las URLs resultantes. Esto evita el límite fijo de
// 10 MB por request que impone el rewrite de Firebase Hosting hacia la
// función, que aplicaba sin importar el límite configurado en el servidor.
// Se valida que cada URL sea realmente una descarga de Storage dentro de la
// carpeta del propio vendedor, para que nadie pueda inyectar URLs arbitrarias
// a nombre de otro vendedor.
function fotoUrlValida(url: string, vendedorId: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.hostname !== 'firebasestorage.googleapis.com') return false;
  const [, objectPathRaw] = parsed.pathname.split('/o/');
  if (!objectPathRaw) return false;
  const objectPath = decodeURIComponent(objectPathRaw);
  return objectPath.startsWith(`visitas/${vendedorId}/`);
}

visitasRouter.post('/', async (req, res) => {
  const { vendedorId, prospectoId, leadId, esNegocioNuevo, nombreNegocio, direccion, giro, resultado, notas, lat, lng, gpsAccuracy, capturadoEn, reagendarPara, telefono, negocioEnOtroLugar, dealId, fotos: fotosRaw } = req.body as Record<string, string> & { fotos?: unknown };
  if (!vendedorId || !resultado) return res.status(400).json({ error: 'vendedorId y resultado son requeridos' });
  if (!(await puedeActuarComoVendedor(req.user!.email, vendedorId))) return vendedorAjeno(res);

  // La app del vendedor solo permite capturar fotos en el momento (cámara en
  // vivo vía getUserMedia, sin selector de archivos) — se exige al menos una
  // aquí también para que nadie pueda saltarse ese requisito pegándole
  // directo a la API.
  const fotosCandidatas = Array.isArray(fotosRaw) ? fotosRaw.filter((f): f is string => typeof f === 'string') : [];
  if (fotosCandidatas.length === 0) return res.status(400).json({ error: 'foto_requerida', message: 'Al menos una fotografía de evidencia es requerida.' });
  if (fotosCandidatas.length > MAX_FOTOS_POR_VISITA) return res.status(400).json({ error: 'fotos_invalidas', message: `Solo se permiten ${MAX_FOTOS_POR_VISITA} fotografías por visita.` });
  if (!fotosCandidatas.every((url) => fotoUrlValida(url, vendedorId))) return res.status(400).json({ error: 'fotos_invalidas', message: 'No se pudieron procesar las fotografías. Intenta de nuevo.' });

  const gpsLat = parseCoord(lat, -90, 90);
  const gpsLng = parseCoord(lng, -180, 180);
  const hasGps = gpsLat != null && gpsLng != null;

  // Donde el vendedor no puede ir no se registra nada. Si el GPS cae cerca
  // del borde (dentro del margen de su precisión) se deja pasar: puede estar
  // afuera. La app del vendedor aplica la misma regla antes de enviar.
  if (hasGps) {
    const enZona = evaluarPunto({ lat: gpsLat!, lng: gpsLng! }, parseCoord(gpsAccuracy, 0, 100000), await zonasDeVendedor(vendedorId));
    if (enZona?.estado === 'dentro') {
      const motivo = enZona.zona.mostrarMotivo && enZona.zona.motivo ? ` (${enZona.zona.motivo})` : '';
      return res.status(403).json({ error: 'ZONA_RESTRINGIDA', message: `Estás en una zona donde no puedes visitar negocios${motivo}. Esta visita no se puede registrar.` });
    }
  }

  const esNuevo = esNegocioNuevo === 'true' || esNegocioNuevo === '1';
  let duplicado: MotivoDuplicado | null = null;
  // El vendedor puede capturar o corregir el teléfono del negocio en la visita.
  const telefonoCapturado = normalizarTelefono(telefono);
  const createdAt = parseCapturadoEn(capturadoEn) ?? Timestamp.now();
  const [prospectoDoc, vendedorDoc] = await Promise.all([
    prospectoId ? db.collection('prospectos').doc(prospectoId).get() : null,
    db.collection('vendedores').doc(vendedorId).get(),
  ]);
  let prospecto = prospectoDoc?.exists ? ({ id: prospectoDoc.id, ...(prospectoDoc.data() as ProspectoDoc) }) : null;
  // Solo puede cerrar negocios de su propia ruta.
  if (prospecto && prospecto.vendedorId && prospecto.vendedorId !== vendedorId) prospecto = null;

  // Un prospecto de la lista de uno de sus territorios: se valida el cerco
  // contra su ubicación y se toma (abajo) solo si la visita procede.
  let lead: (LeadDoc & { id: string }) | null = null;
  if (!prospecto && typeof leadId === 'string' && leadId && !(esNegocioNuevo === 'true' || esNegocioNuevo === '1')) {
    const [leadDoc, territorios] = await Promise.all([db.collection(COL_LEADS).doc(leadId).get(), territoriosDeVendedor(vendedorId)]);
    if (leadDoc.exists && territorios.includes(leadDoc.get('territorioId'))) lead = { id: leadDoc.id, ...(leadDoc.data() as LeadDoc) };
  }
  const objetivo = prospecto ?? lead;

  // Cerco: un negocio de su ruta con ubicación conocida solo se registra
  // estando a `radioCercoMetros` o menos (y con un GPS al menos así de
  // preciso). Se revisa antes de tocar el negocio: una visita rechazada no
  // debe marcarlo como visitado.
  const gpsAcc = parseCoord(gpsAccuracy, 0, 100000);
  const { radioCercoMetros: radio } = await leerConfigApp();
  let fueraDeCerco = false;
  let ubicacionReportada: 'pendiente' | null = null;
  if (!esNuevo && objetivo && objetivo.lat != null && objetivo.lng != null && resultado !== RESULTADO_NO_VALIDO) {
    const dist = hasGps ? haversineMetros({ lat: gpsLat!, lng: gpsLng! }, { lat: objetivo.lat, lng: objetivo.lng }) : null;
    const dentro = dist != null && dist <= radio && (gpsAcc == null || gpsAcc <= radio);
    if (!dentro) {
      if (hasGps && (negocioEnOtroLugar === 'true' || negocioEnOtroLugar === '1')) ubicacionReportada = 'pendiente';
      else if (Date.now() - createdAt.toMillis() > RETRASO_COLA_MS) fueraDeCerco = true;
      else {
        const message = dist == null ? 'Necesitamos tu ubicación GPS para registrar la visita. Revisa que la ubicación esté encendida.'
          : dist <= radio ? `Tu GPS no es preciso ahora (±${Math.round(gpsAcc!)} m). Sal a la calle o espera unos segundos e intenta de nuevo.`
            : `Estás a ${Math.round(dist)} m del negocio: acércate a menos de ${radio} m para registrar la visita.`;
        return res.status(403).json({ error: 'FUERA_DE_CERCO', message });
      }
    }
  }

  let leadDeOtro = false;
  if (lead && !prospecto) {
    const tomado = await tomarLead(lead.id, vendedorId);
    if (tomado) {
      prospecto = tomado.prospecto;
      leadDeOtro = tomado.deOtro;
    }
  }

  let creadoAhora = false;
  if (esNuevo && !prospecto) {
    const nombre = nombreNegocio || 'Nuevo negocio';
    const dir = direccion || 'Ubicación actual';
    // Antes de crearlo, para no encontrarse a sí mismo.
    duplicado = await buscarDuplicado(vendedorId, { nombre, direccion: dir, lat: gpsLat, lng: gpsLng });
    // "Volver otro día" también vale para un negocio nuevo: entra a su ruta
    // ese día, con la ubicación donde lo encontró (así el cerco aplica al regresar).
    const reagenda = resultado === RESULTADO_REAGENDA;
    const data = {
      vendedorId, negocioId: negocioIdDe({ nombre, direccion: dir, lat: gpsLat, lng: gpsLng }),
      nombre, direccion: dir,
      giro: giro || undefined, telefono: telefonoCapturado, origen: 'calle',
      estado: reagenda ? 'por_visitar' : 'visitado', visitadoEn: createdAt,
      ...(reagenda ? { fechaPlan: fechaReagenda(reagendarPara, createdAt), orden: 0, reagendado: true } : {}),
      lat: hasGps ? gpsLat : null, lng: hasGps ? gpsLng : null, createdAt: Timestamp.now(),
    };
    const ref = await db.collection('prospectos').add(data);
    prospecto = { id: ref.id, ...data };
    creadoAhora = true;
  } else if (prospecto) {
    const prospectoRef = db.collection('prospectos').doc(prospecto.id);
    // Prospectos de antes de negocioId lo reciben en su primera visita.
    if (!prospecto.negocioId) {
      prospecto.negocioId = negocioIdDe(prospecto);
      await prospectoRef.update({ negocioId: prospecto.negocioId });
    }
    // "Se reagenda visita" no cierra el negocio: vuelve a su ruta en la
    // fecha que eligió el vendedor (mañana si no eligió ninguna). En los dos
    // casos, la cita que tuviera agendada por teléfono ya se cumplió.
    const tel = telefonoCapturado ? { telefono: telefonoCapturado, telefonoInvalido: false } : {};
    if (resultado === RESULTADO_REAGENDA) {
      await prospectoRef.update({ estado: 'por_visitar', fechaPlan: fechaReagenda(reagendarPara, createdAt), orden: 0, reagendado: true, citaFecha: null, citaHora: null, ...tel });
    } else {
      await prospectoRef.update({ estado: 'visitado', visitadoEn: createdAt, reagendado: false, citaFecha: null, citaHora: null, ...tel });
    }
  }

  // "Hecha en el negocio": GPS real dentro del cerco. Solo se puede medir
  // si el negocio ya tenía ubicación (del DENUE, o de cuando lo registraron
  // en la calle) y no se creó en esta misma visita (compararlo consigo
  // mismo siempre daría "sí"). Si no, se deja en null (no aplica).
  let ubicacionValida: boolean | null = null;
  let distanciaValidacionMetros: number | null = null;
  if (hasGps && !creadoAhora && prospecto && prospecto.lat != null && prospecto.lng != null) {
    const distancia = haversineMetros({ lat: gpsLat!, lng: gpsLng! }, { lat: prospecto.lat, lng: prospecto.lng });
    distanciaValidacionMetros = Math.round(distancia);
    ubicacionValida = distancia <= radio;
  }
  const sospecha = hasGps ? await sospechasGps(vendedorId, { lat: gpsLat!, lng: gpsLng!, en: createdAt }) : [];

  // Si el teléfono no entregó GPS, usamos la ubicación conocida del prospecto
  // (p. ej. coordenadas DENUE) para que la visita siga apareciendo en el mapa de calor.
  const vendedor = vendedorDoc.data() as { nombre?: string; productoId?: string; zona?: string | null; hubManagerNombre?: string | null } | undefined;
  const productoNombre = vendedor?.productoId ? (await productosPorId([vendedor.productoId])).get(vendedor.productoId) ?? null : null;
  const nombreFinal = nombreNegocio || prospecto?.nombre || 'Negocio';
  const direccionFinal = direccion || prospecto?.direccion || '';
  const visitaData: VisitaDoc = {
    vendedorId,
    vendedorNombre: vendedor?.nombre ?? '',
    productoId: vendedor?.productoId ?? null,
    productoNombre,
    zona: vendedor?.zona ?? null,
    hubManagerNombre: vendedor?.hubManagerNombre ?? null,
    negocioId: prospecto?.negocioId ?? negocioIdDe({ nombre: nombreFinal, direccion: direccionFinal, lat: gpsLat, lng: gpsLng }),
    prospectoId: prospecto?.id ?? null,
    ...(prospecto?.leadId ? { leadId: prospecto.leadId, territorioId: prospecto.territorioId ?? null } : {}),
    ...(leadDeOtro ? { leadDeOtro: true } : {}),
    esNegocioNuevo: esNuevo,
    ...(esNuevo ? { propio: !duplicado } : {}),
    nombreNegocio: nombreFinal,
    direccion: direccionFinal,
    resultado,
    notas: notas || null,
    fotos: fotosCandidatas,
    lat: hasGps ? gpsLat : prospecto?.lat ?? null,
    lng: hasGps ? gpsLng : prospecto?.lng ?? null,
    gpsAccuracy: hasGps ? parseCoord(gpsAccuracy, 0, 100000) : null,
    ubicacionValida,
    distanciaValidacionMetros,
    ...(fueraDeCerco ? { fueraDeCerco: true } : {}),
    ...(ubicacionReportada ? { ubicacionReportada } : {}),
    ...(sospecha.length ? { sospechaGps: sospecha } : {}),
    // Queda pendiente hasta ligarla (abajo, si el vendedor ya la eligió).
    ...(resultado === SOLICITUD ? { solicitudPendiente: true } : {}),
    // Una visita registrada sin señal se reenvía después desde la cola local
    // del teléfono; capturadoEn conserva la hora real en que se hizo la visita
    // para que el avance del día y la racha no se muevan al día del reenvío.
    createdAt,
  };
  const ref = await db.collection('visitas').add(visitaData);

  // La solicitud que eligió. Si no se puede ligar (ya la tiene otra visita,
  // HubSpot no responde…), la visita se guarda igual y queda sin ligar: se
  // liga después desde "Mi ruta" o sola (ver solicitudes.ts). Nunca se
  // rechaza la visita por esto: una visita en cola se perdería.
  let solicitud: ResultadoLigar | null = null;
  if (resultado === SOLICITUD && typeof dealId === 'string' && /^\d{1,20}$/.test(dealId)) {
    solicitud = await ligar(ref.id, dealId, 'vendedor').catch(() => ({ ok: false as const, motivo: 'error' as const }));
  }
  const final = solicitud?.ok ? { ...visitaData, dealId, dealNombre: solicitud.nombre, solicitudPendiente: false, vinculoSolicitud: 'vendedor' as const } : visitaData;

  // `duplicado`: la app le avisa que este negocio no cuenta como nuevo.
  res.status(201).json({ ...shape(ref.id, final), duplicado, solicitud });
});
