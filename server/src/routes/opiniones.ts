import { Router } from 'express';
import { db, Timestamp } from '../db.js';
import { isEmptyRestriction, parseCsvParam, parseDateRangeQuery } from '../firestore-helpers.js';
import { puedeActuarComoVendedor, requireAdmin, vendedorAjeno } from '../auth.js';
import { fechaMx, hoyMx } from '../fechas.js';
import { bucket } from '../storageBucket.js';
import { getRecientesPorVendedor, getVendedoresDocs, resolveVendedorIds } from './_filters.js';
import { SESION_ID } from './interacciones.js';
import {
  ESTADOS_REPORTE, TAREAS_ESFUERZO, TIPOS_REPORTE, diasDelMes, idCalificacion, periodoAnterior, periodoDe,
} from '../opiniones.js';

// Lo que nos dicen los vendedores dentro de la app:
//   - Reportes ("Reportar un problema", siempre disponible en su menú, y el
//     aviso que sale cuando la app nota toques de frustración): texto y/o
//     nota de voz, con la pantalla y la sesión (para ver la grabación).
//   - Calificación del mes ("¿Qué te parece la app?", 1 a 5 estrellas): una
//     por vendedor y mes; si la contesta, ya no le sale hasta el siguiente.
//   - Esfuerzo ("¿Qué tan fácil fue…?") al terminar una tarea importante.
// El vendedor manda lo suyo (también lo que guardó sin señal); el resumen y
// la bandeja son solo de admin (página "Opiniones").
export const opinionesRouter = Router();

const COL_REPORTES = 'reportes';
const COL_CALIFICACIONES = 'calificaciones';
const COL_ESFUERZO = 'esfuerzo';
// Por vendedor: cuándo se le preguntó cada tarea y cuántas veces pospuso la
// calificación del mes (para no repetir preguntas aunque cambie de tablet).
const COL_ESTADO = 'opinionEstado';

const ID = /^[A-Za-z0-9-]{8,64}$/;
const PERIODO = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_ANTIGUEDAD_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_TEXTO = 2000;
// ~1 min de voz en Opus/AAC pesa unos 200–500 KB; en base64, un tercio más.
const MAX_AUDIO_BASE64 = 1_400_000;
const MIME_AUDIO: Record<string, string> = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/aac': 'aac' };
const MAX_DOCS = 3000;

const texto = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

// Instante de captura (llegan sin señal hasta días después).
function capturado(v: unknown): Timestamp {
  const n = Number(v);
  const ahora = Date.now();
  return Timestamp.fromMillis(Number.isFinite(n) && n <= ahora + 5 * 60_000 && n >= ahora - MAX_ANTIGUEDAD_MS ? Math.round(n) : ahora);
}

// Nota de voz en base64 → Storage. Devuelve la ruta o null si no venía.
async function guardarAudio(vendedorId: string, id: string, audio: unknown): Promise<string | null | 'invalido'> {
  if (audio == null) return null;
  const a = audio as { base64?: unknown; tipo?: unknown };
  const tipo = typeof a.tipo === 'string' ? a.tipo.split(';')[0].trim() : '';
  const ext = MIME_AUDIO[tipo];
  if (!ext || typeof a.base64 !== 'string' || !a.base64 || a.base64.length > MAX_AUDIO_BASE64) return 'invalido';
  const path = `opiniones/${vendedorId}/${id}.${ext}`;
  await bucket().file(path).save(Buffer.from(a.base64, 'base64'), { contentType: tipo, resumable: false });
  return path;
}

// ——— App del vendedor ———

// Qué se le ha preguntado: la app lo combina con lo que guardó en la tablet.
opinionesRouter.get('/estado/:vendedorId', async (req, res) => {
  const { vendedorId } = req.params;
  if (!(await puedeActuarComoVendedor(req.user!.email, vendedorId))) return vendedorAjeno(res);
  const periodo = periodoDe(hoyMx());
  const [estado, calif] = await Promise.all([
    db.collection(COL_ESTADO).doc(vendedorId).get(),
    db.collection(COL_CALIFICACIONES).doc(idCalificacion(vendedorId, periodo)).get(),
  ]);
  const e = estado.data() ?? {};
  const c = (e.calificacion ?? {}) as { periodo?: string; posposiciones?: number; ultimaPosposicion?: number; primeraVez?: number };
  res.json({
    esfuerzo: (e.esfuerzo ?? {}) as Record<string, number>,
    ultimoEsfuerzoDia: (e.ultimoEsfuerzoDia as string | undefined) ?? null,
    calificacion: {
      periodo,
      contestada: calif.exists,
      posposiciones: c.periodo === periodo ? c.posposiciones ?? 0 : 0,
      ultimaPosposicion: c.periodo === periodo ? c.ultimaPosposicion ?? null : null,
      primeraVez: c.periodo === periodo ? c.primeraVez ?? null : null,
    },
  });
});

// Una respuesta (o una pregunta que no contestó: puntaje null).
opinionesRouter.post('/esfuerzo', async (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const { id, vendedorId, tarea } = b;
  if (typeof id !== 'string' || !ID.test(id) || typeof vendedorId !== 'string' || !vendedorId || typeof tarea !== 'string' || !TAREAS_ESFUERZO[tarea]) {
    return res.status(400).json({ error: 'datos_invalidos', message: 'id, vendedorId y tarea son requeridos' });
  }
  const puntaje = b.puntaje == null ? null : Number(b.puntaje);
  if (puntaje !== null && !(Number.isInteger(puntaje) && puntaje >= 1 && puntaje <= 5)) {
    return res.status(400).json({ error: 'puntaje_invalido', message: 'El puntaje va de 1 a 5.' });
  }
  if (!(await puedeActuarComoVendedor(req.user!.email, vendedorId))) return vendedorAjeno(res);
  const validos = TAREAS_ESFUERZO[tarea].motivos;
  const motivos = Array.isArray(b.motivos) ? [...new Set(b.motivos.filter((m): m is string => typeof m === 'string' && m in validos))] : [];
  const createdAt = capturado(b.capturadoEn);
  const dia = fechaMx(createdAt.toDate());
  await db.collection(COL_ESFUERZO).doc(id).set({
    vendedorId, tarea, puntaje, motivos,
    comentario: texto(b.comentario, 500),
    tuvoBloqueo: b.tuvoBloqueo === true,
    sinSenal: b.sinSenal === true,
    sesionId: typeof b.sesionId === 'string' && SESION_ID.test(b.sesionId) ? b.sesionId : null,
    createdAt, dia, recibidoEn: Timestamp.now(),
  });
  // Se guarda cuándo se preguntó (contestara o no) para no repetirla antes de tiempo.
  await db.runTransaction(async (tx) => {
    const ref = db.collection(COL_ESTADO).doc(vendedorId);
    const e = (await tx.get(ref)).data() ?? {};
    const antes = (e.esfuerzo ?? {}) as Record<string, number>;
    tx.set(ref, {
      esfuerzo: { ...antes, [tarea]: Math.max(antes[tarea] ?? 0, createdAt.toMillis()) },
      ultimoEsfuerzoDia: !e.ultimoEsfuerzoDia || dia > e.ultimoEsfuerzoDia ? dia : e.ultimoEsfuerzoDia,
    }, { merge: true });
  });
  res.status(201).json({ ok: true });
});

// La calificación del mes. Tocar una estrella ya la guarda; el comentario o
// la nota de voz llegan después (mismo documento).
opinionesRouter.post('/calificacion', async (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const { vendedorId, periodo } = b;
  const estrellas = Number(b.estrellas);
  if (typeof vendedorId !== 'string' || !vendedorId || typeof periodo !== 'string' || !PERIODO.test(periodo) || !(Number.isInteger(estrellas) && estrellas >= 1 && estrellas <= 5)) {
    return res.status(400).json({ error: 'datos_invalidos', message: 'vendedorId, periodo y estrellas (1 a 5) son requeridos' });
  }
  if (!(await puedeActuarComoVendedor(req.user!.email, vendedorId))) return vendedorAjeno(res);
  const docId = idCalificacion(vendedorId, periodo);
  const audioPath = await guardarAudio(vendedorId, `calificacion-${periodo}`, b.audio);
  if (audioPath === 'invalido') return res.status(400).json({ error: 'audio_invalido', message: 'La nota de voz no es válida o es muy larga.' });
  const ref = db.collection(COL_CALIFICACIONES).doc(docId);
  const createdAt = capturado(b.capturadoEn);
  const comentario = texto(b.comentario, MAX_TEXTO);
  await db.runTransaction(async (tx) => {
    const previo = await tx.get(ref);
    tx.set(ref, {
      vendedorId, periodo, estrellas,
      ...(previo.exists ? {} : { createdAt, sesionId: typeof b.sesionId === 'string' && SESION_ID.test(b.sesionId) ? b.sesionId : null }),
      ...(comentario ? { comentario } : {}),
      ...(audioPath ? { audioPath } : {}),
      actualizadoEn: Timestamp.now(),
    }, { merge: true });
  });
  res.status(201).json({ ok: true });
});

// "Ahora no": se vuelve a preguntar después, cada vez con más insistencia.
opinionesRouter.post('/calificacion/posponer', async (req, res) => {
  const { vendedorId, periodo, en, primeraVez } = (req.body ?? {}) as Record<string, unknown>;
  if (typeof vendedorId !== 'string' || !vendedorId || typeof periodo !== 'string' || !PERIODO.test(periodo)) {
    return res.status(400).json({ error: 'datos_invalidos', message: 'vendedorId y periodo son requeridos' });
  }
  if (!(await puedeActuarComoVendedor(req.user!.email, vendedorId))) return vendedorAjeno(res);
  const cuando = capturado(en).toMillis();
  await db.runTransaction(async (tx) => {
    const ref = db.collection(COL_ESTADO).doc(vendedorId);
    const c = ((await tx.get(ref)).data()?.calificacion ?? {}) as { periodo?: string; posposiciones?: number; primeraVez?: number };
    const mismo = c.periodo === periodo;
    // Primera vez que se le mostró este mes: de ahí cuenta la insistencia.
    const primera = Math.min(mismo && c.primeraVez ? c.primeraVez : Infinity, primeraVez == null ? cuando : capturado(primeraVez).toMillis(), cuando);
    tx.set(ref, { calificacion: { periodo, posposiciones: (mismo ? c.posposiciones ?? 0 : 0) + 1, ultimaPosposicion: cuando, primeraVez: primera } }, { merge: true });
  });
  res.status(204).end();
});

// "Reportar un problema" (o una idea).
opinionesRouter.post('/reportes', async (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const { id, vendedorId, tipo } = b;
  if (typeof id !== 'string' || !ID.test(id) || typeof vendedorId !== 'string' || !vendedorId || typeof tipo !== 'string' || !TIPOS_REPORTE[tipo]) {
    return res.status(400).json({ error: 'datos_invalidos', message: 'id, vendedorId y tipo son requeridos' });
  }
  const textoReporte = texto(b.texto, MAX_TEXTO);
  if (!textoReporte && b.audio == null) return res.status(400).json({ error: 'vacio', message: 'Escribe o graba qué pasó.' });
  if (!(await puedeActuarComoVendedor(req.user!.email, vendedorId))) return vendedorAjeno(res);
  const ref = db.collection(COL_REPORTES).doc(id);
  // Reintento de uno que ya llegó (sin señal se reenvía): no se duplica.
  if ((await ref.get()).exists) return res.status(200).json({ ok: true });
  const audioPath = await guardarAudio(vendedorId, `reporte-${id}`, b.audio);
  if (audioPath === 'invalido') return res.status(400).json({ error: 'audio_invalido', message: 'La nota de voz no es válida o es muy larga.' });
  const createdAt = capturado(b.capturadoEn);
  await ref.set({
    vendedorId, tipo, texto: textoReporte, audioPath,
    pantalla: texto(b.pantalla, 40),
    origen: b.origen === 'frustracion' ? 'frustracion' : 'menu',
    sesionId: typeof b.sesionId === 'string' && SESION_ID.test(b.sesionId) ? b.sesionId : null,
    dispositivo: texto(b.dispositivo, 40),
    version: texto(b.version, 40),
    enLinea: b.enLinea !== false,
    createdAt, dia: fechaMx(createdAt.toDate()),
    estado: 'nuevo', actualizadoEn: Timestamp.now(), recibidoEn: Timestamp.now(),
  });
  res.status(201).json({ ok: true });
});

// ——— Admin ———

type InfoVendedor = { id: string; nombre: string; iniciales: string; color: string; lider: string | null; prueba: boolean; estado: string };

async function infoVendedores(ids: string[] | null): Promise<Map<string, InfoVendedor>> {
  const docs = await getVendedoresDocs(ids);
  return new Map(docs.map((d) => {
    const v = d.data();
    return [d.id, {
      id: d.id, nombre: v.nombre ?? '—', iniciales: v.iniciales ?? '?', color: v.color ?? '#8a978f',
      lider: v.hubManagerNombre ?? null, prueba: v.prueba === true, estado: v.estado ?? 'Activo',
    }];
  }));
}
const vendedorDe = (info: Map<string, InfoVendedor>, id: string) => {
  const v = info.get(id);
  return { id, nombre: v?.nombre ?? '—', iniciales: v?.iniciales ?? '?', color: v?.color ?? '#8a978f', lider: v?.lider ?? null };
};

// Bandeja de reportes del periodo.
opinionesRouter.get('/reportes', requireAdmin, async (req, res) => {
  const { vendedorIds, productoIds, desde, hasta } = req.query as Record<string, string | undefined>;
  const ids = await resolveVendedorIds(parseCsvParam(vendedorIds), parseCsvParam(productoIds));
  if (isEmptyRestriction(ids)) return res.json({ items: [], porEstado: {}, truncado: false });
  const rango = parseDateRangeQuery(desde, hasta);
  const docs = await getRecientesPorVendedor(COL_REPORTES, ids, MAX_DOCS, (q) => (rango
    ? q.where('createdAt', '>=', Timestamp.fromDate(rango.start)).where('createdAt', '<', Timestamp.fromDate(rango.end))
    : q));
  const info = await infoVendedores([...new Set(docs.map((d) => d.get('vendedorId') as string))]);
  // Si esa sesión se grabó, el admin la puede reproducir desde el reporte.
  const sesiones = [...new Set(docs.map((d) => d.get('sesionId') as string | null).filter((s): s is string => !!s))];
  const grabadas = new Set<string>();
  for (let i = 0; i < sesiones.length; i += 100) {
    const refs = sesiones.slice(i, i + 100).map((s) => db.collection('grabaciones').doc(s));
    if (refs.length) (await db.getAll(...refs, { fieldMask: ['vendedorId'] })).forEach((s) => { if (s.exists) grabadas.add(s.id); });
  }
  const porEstado: Record<string, number> = {};
  const items = docs.map((d) => {
    const r = d.data();
    porEstado[r.estado] = (porEstado[r.estado] ?? 0) + 1;
    return {
      id: d.id, tipo: r.tipo as string, texto: r.texto ?? null, audioPath: r.audioPath ?? null,
      pantalla: r.pantalla ?? null, origen: r.origen ?? 'menu', estado: r.estado ?? 'nuevo', nota: r.nota ?? null,
      sesionId: r.sesionId ?? null, grabada: !!r.sesionId && grabadas.has(r.sesionId),
      dispositivo: r.dispositivo ?? null, enLinea: r.enLinea !== false,
      createdAt: (r.createdAt as Timestamp).toDate().toISOString(),
      vendedor: vendedorDe(info, r.vendedorId),
    };
  });
  res.json({ items, porEstado, truncado: docs.length >= MAX_DOCS });
});

opinionesRouter.patch('/reportes/:id', requireAdmin, async (req, res) => {
  const { estado, nota } = (req.body ?? {}) as Record<string, unknown>;
  const cambios: Record<string, unknown> = { actualizadoEn: Timestamp.now(), actualizadoPor: req.user!.email };
  if (estado !== undefined) {
    if (!ESTADOS_REPORTE.includes(estado as (typeof ESTADOS_REPORTE)[number])) return res.status(400).json({ error: 'estado_invalido', message: 'Estado inválido.' });
    cambios.estado = estado;
  }
  if (nota !== undefined) cambios.nota = texto(nota, MAX_TEXTO);
  const ref = db.collection(COL_REPORTES).doc(req.params.id);
  if (!(await ref.get()).exists) return res.status(404).json({ error: 'no_encontrado', message: 'Ese reporte ya no existe.' });
  await ref.update(cambios);
  res.status(204).end();
});

// Nota de voz de un reporte o calificación (el navegador no puede mandar el
// token en <audio src>: el admin la baja con fetch y la reproduce local).
opinionesRouter.get('/audio', requireAdmin, async (req, res) => {
  const path = String(req.query.path ?? '');
  if (!/^opiniones\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.(webm|ogg|m4a|mp3|aac)$/.test(path)) return res.status(400).json({ error: 'ruta_invalida' });
  const file = bucket().file(path);
  const [existe] = await file.exists();
  if (!existe) return res.status(404).json({ error: 'no_encontrado', message: 'La nota de voz ya no existe.' });
  const [meta] = await file.getMetadata();
  const [contenido] = await file.download();
  res.setHeader('Content-Type', String(meta.contentType || 'audio/webm'));
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.send(contenido);
});

function resumenEstrellas(docs: FirebaseFirestore.DocumentData[]) {
  const distribucion = [0, 0, 0, 0, 0];
  let suma = 0;
  for (const d of docs) { distribucion[d.estrellas - 1]++; suma += d.estrellas; }
  return { respuestas: docs.length, promedio: docs.length ? Math.round((suma / docs.length) * 10) / 10 : null, distribucion };
}

async function calificacionesDe(periodo: string, ids: string[] | null): Promise<FirebaseFirestore.QueryDocumentSnapshot[]> {
  if (isEmptyRestriction(ids)) return [];
  const snap = await db.collection(COL_CALIFICACIONES).where('periodo', '==', periodo).get();
  const permitidos = ids ? new Set(ids) : null;
  return snap.docs.filter((d) => !permitidos || permitidos.has(d.get('vendedorId')));
}

// La calificación de un mes: promedio, comparación con el anterior, los
// comentarios y quién falta por contestar (para que el líder lo recuerde).
opinionesRouter.get('/calificaciones', requireAdmin, async (req, res) => {
  const { vendedorIds, productoIds } = req.query as Record<string, string | undefined>;
  const periodo = typeof req.query.periodo === 'string' && PERIODO.test(req.query.periodo) ? req.query.periodo : periodoDe(hoyMx());
  const ids = await resolveVendedorIds(parseCsvParam(vendedorIds), parseCsvParam(productoIds));
  const [actual, anterior, info] = await Promise.all([
    calificacionesDe(periodo, ids),
    calificacionesDe(periodoAnterior(periodo), ids),
    infoVendedores(ids),
  ]);
  // Faltan: vendedores activos del filtro (los de prueba solo si se eligieron).
  const elegidos = new Set(parseCsvParam(vendedorIds));
  const contestaron = new Set(actual.map((d) => d.get('vendedorId') as string));
  const activos = [...info.values()].filter((v) => v.estado !== 'Baja' && (!v.prueba || elegidos.has(v.id)));
  const faltan = activos.filter((v) => !contestaron.has(v.id))
    .map((v) => vendedorDe(info, v.id))
    .sort((a, b) => (a.lider ?? '~').localeCompare(b.lider ?? '~') || a.nombre.localeCompare(b.nombre));
  const hoy = hoyMx();
  res.json({
    periodo,
    hoy,
    diasDelMes: diasDelMes(periodo),
    ...resumenEstrellas(actual.map((d) => d.data())),
    anterior: { periodo: periodoAnterior(periodo), ...resumenEstrellas(anterior.map((d) => d.data())) },
    activos: activos.length,
    respuestas: actual
      .map((d) => {
        const c = d.data();
        return {
          vendedor: vendedorDe(info, c.vendedorId), estrellas: c.estrellas as number, comentario: c.comentario ?? null,
          audioPath: c.audioPath ?? null, fecha: ((c.createdAt ?? c.actualizadoEn) as Timestamp).toDate().toISOString(),
        };
      })
      .sort((a, b) => b.fecha.localeCompare(a.fecha)),
    faltan,
  });
});

// Lunes (YYYY-MM-DD) de la semana de `dia`.
function lunesDe(dia: string): string {
  const [y, m, d] = dia.split('-').map(Number);
  const f = new Date(Date.UTC(y, m - 1, d));
  f.setUTCDate(f.getUTCDate() - ((f.getUTCDay() + 6) % 7));
  return f.toISOString().slice(0, 10);
}

// Qué tan fácil es cada tarea en el periodo, por semana y por qué cuesta.
opinionesRouter.get('/esfuerzo', requireAdmin, async (req, res) => {
  const { vendedorIds, productoIds, desde, hasta } = req.query as Record<string, string | undefined>;
  const ids = await resolveVendedorIds(parseCsvParam(vendedorIds), parseCsvParam(productoIds));
  const rango = parseDateRangeQuery(desde, hasta);
  const docs = isEmptyRestriction(ids) ? [] : await getRecientesPorVendedor(COL_ESFUERZO, ids, MAX_DOCS * 2, (q) => (rango
    ? q.where('createdAt', '>=', Timestamp.fromDate(rango.start)).where('createdAt', '<', Timestamp.fromDate(rango.end))
    : q));
  type Acum = { n: number; omitidas: number; suma: number; faciles: number; dificiles: number; motivos: Map<string, number>; bloqueo: { n: number; suma: number }; semanas: Map<string, { n: number; suma: number }> };
  const nuevo = (): Acum => ({ n: 0, omitidas: 0, suma: 0, faciles: 0, dificiles: 0, motivos: new Map(), bloqueo: { n: 0, suma: 0 }, semanas: new Map() });
  const porTarea = new Map<string, Acum>(Object.keys(TAREAS_ESFUERZO).map((t) => [t, nuevo()]));
  const comentarios: { tarea: string; puntaje: number; comentario: string; fecha: string; vendedorId: string }[] = [];
  for (const d of docs) {
    const e = d.data();
    const a = porTarea.get(e.tarea);
    if (!a) continue;
    if (e.puntaje == null) { a.omitidas++; continue; }
    if (e.comentario) comentarios.push({ tarea: e.tarea, puntaje: e.puntaje, comentario: e.comentario, fecha: (e.createdAt as Timestamp).toDate().toISOString(), vendedorId: e.vendedorId });
    // Si la visita se bloqueó antes de guardarse se cuenta aparte: no
    // ensucia el promedio de la tarea.
    if (e.tuvoBloqueo) { a.bloqueo.n++; a.bloqueo.suma += e.puntaje; continue; }
    a.n++; a.suma += e.puntaje;
    if (e.puntaje >= 4) a.faciles++;
    if (e.puntaje <= 2) a.dificiles++;
    for (const m of e.motivos ?? []) a.motivos.set(m, (a.motivos.get(m) ?? 0) + 1);
    const s = lunesDe(e.dia);
    const sem = a.semanas.get(s) ?? { n: 0, suma: 0 };
    sem.n++; sem.suma += e.puntaje;
    a.semanas.set(s, sem);
  }
  const prom = (suma: number, n: number) => (n ? Math.round((suma / n) * 10) / 10 : null);
  const info = comentarios.length ? await infoVendedores([...new Set(comentarios.map((c) => c.vendedorId))]) : new Map<string, InfoVendedor>();
  res.json({
    tareas: [...porTarea.entries()].map(([tarea, a]) => ({
      tarea, titulo: TAREAS_ESFUERZO[tarea].titulo,
      respuestas: a.n, omitidas: a.omitidas, promedio: prom(a.suma, a.n),
      pctFacil: a.n ? Math.round((a.faciles / a.n) * 100) : null,
      pctDificil: a.n ? Math.round((a.dificiles / a.n) * 100) : null,
      motivos: [...a.motivos.entries()].map(([m, veces]) => ({ motivo: m, etiqueta: TAREAS_ESFUERZO[tarea].motivos[m] ?? m, veces })).sort((x, y) => y.veces - x.veces),
      conBloqueo: { respuestas: a.bloqueo.n, promedio: prom(a.bloqueo.suma, a.bloqueo.n) },
      semanas: [...a.semanas.entries()].map(([semana, s]) => ({ semana, respuestas: s.n, promedio: prom(s.suma, s.n) })).sort((x, y) => x.semana.localeCompare(y.semana)),
    })),
    comentarios: comentarios.sort((a, b) => b.fecha.localeCompare(a.fecha)).slice(0, 100)
      .map(({ vendedorId, ...c }) => ({ ...c, titulo: TAREAS_ESFUERZO[c.tarea].titulo, vendedor: vendedorDe(info, vendedorId) })),
    truncado: docs.length >= MAX_DOCS * 2,
  });
});
