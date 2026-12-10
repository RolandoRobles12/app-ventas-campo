import { Router } from 'express';
import { db, FieldValue, Timestamp } from '../db.js';
import { chunkArray } from '../firestore-helpers.js';
import { isDenueConfigured, puntoEnPoligono, type PuntoGeo } from '../integrations/denue.js';
import { ESTRATOS, GIROS_CON_SCIAN, SCIAN_POR_GIRO, TAMANO_PAGINA, cuantificar, paginaArea } from '../integrations/denueArea.js';
import { contornoMunicipio, estados, municipios, municipiosEnCuadro, municipiosPais } from '../integrations/inegiGeo.js';
import {
  COL_LEADS, COL_TERRITORIOS, aplicarResumen, contarCeldas, geohashDe, resumenRef, idLead, negociosTrabajados,
  type ImportacionTerritorio, type LeadDoc, type TerritorioDoc,
} from '../leads/modelo.js';

// Territorios (solo admin): el líder elige municipios, giros y vendedores; los
// negocios se importan del DENUE por pasos y quedan como una lista compartida.
//   GET  /geo/estados · /geo/municipios (todo el país) · /geo/municipios/:ent
//   GET  /geo/contorno/:cvegeo
//   GET  /geo/cuadro/:lng/:lat → contornos de los municipios en ese cuadro de
//                                1° (el mapa los pide para elegir con un clic)
//   GET  /opciones           → giros con código SCIAN y los tamaños que se buscan
//   POST /contar             → cuántos negocios hay (antes de crear)
//   GET  /  · GET /:id       → lista y detalle con avance
//   POST /                   → crea (sin importar todavía)
//   PATCH /:id               → nombre, vendedores, activo; y la búsqueda
//                              (municipios, giros, tamaño, recorte): entonces
//                              se vuelve a importar
//   POST /:id/importar       → un paso de la importación (el admin lo repite)
//   DELETE /:id              → un paso de la eliminación (el admin lo repite)
//   GET  /:id/puntos         → coordenadas de sus negocios, por páginas (mapa)
export const territoriosRouter = Router();

const MAX_MUNICIPIOS = 30;
const ESCRITURAS_POR_LOTE = 400;
// Cada paso de importación corre a lo más esto y responde: así funciona igual
// en Cloud Functions (sin trabajo en segundo plano) y se puede retomar.
const PASO_MS = 18_000;
const PUNTOS_POR_PAGINA = 5000;
const LEADS_POR_REVISION = 1000;

const bad = (res: import('express').Response, message: string, error = 'INVALIDO') => res.status(400).json({ error, message });

territoriosRouter.get('/geo/estados', async (_req, res) => res.json(await estados()));
territoriosRouter.get('/geo/municipios/:ent', async (req, res) => res.json(await municipios(req.params.ent)));
territoriosRouter.get('/geo/contorno/:cvegeo', async (req, res) => res.json(await contornoMunicipio(req.params.cvegeo)));
territoriosRouter.get('/geo/municipios', async (_req, res) => {
  res.set('Cache-Control', 'private, max-age=86400');
  res.json(await municipiosPais());
});
territoriosRouter.get('/geo/cuadro/:lng/:lat', async (req, res) => {
  const lng = Number(req.params.lng), lat = Number(req.params.lat);
  if (!Number.isInteger(lng) || !Number.isInteger(lat)) return bad(res, 'Cuadro inválido.');
  res.set('Cache-Control', 'private, max-age=86400');
  res.json(await municipiosEnCuadro(lng, lat));
});

territoriosRouter.get('/opciones', (_req, res) => {
  res.json({
    denue: isDenueConfigured(),
    giros: GIROS_CON_SCIAN.map((g) => ({ giro: g, scian: SCIAN_POR_GIRO[g] })),
    estratos: ESTRATOS_TERRITORIO.map((v) => ({ valor: v, etiqueta: ESTRATOS[v] })),
  });
});

// El tamaño no se elige: siempre se buscan micronegocios y pequeños (de 0 a
// 10 personas); los más grandes casi nunca son clientes.
const ESTRATOS_TERRITORIO = [1, 2];

interface ConfigBusqueda { municipios: { cvegeo: string; nombre: string }[]; giros: string[]; estratos: number[] }

function leerBusqueda(body: any): ConfigBusqueda | string {
  const municipios = Array.isArray(body?.municipios)
    ? body.municipios.filter((m: any) => m && /^\d{5}$/.test(m.cvegeo)).map((m: any) => ({ cvegeo: m.cvegeo as string, nombre: String(m.nombre ?? '').slice(0, 120) }))
    : [];
  if (!municipios.length) return 'Elige al menos un municipio.';
  if (municipios.length > MAX_MUNICIPIOS) return `Un territorio puede tener hasta ${MAX_MUNICIPIOS} municipios.`;
  const giros = Array.isArray(body?.giros) ? [...new Set((body.giros as unknown[]).filter((g): g is string => typeof g === 'string' && !!SCIAN_POR_GIRO[g]))] : [];
  if (!giros.length) return 'Elige al menos un giro.';
  return { municipios, giros, estratos: [...ESTRATOS_TERRITORIO] };
}

function leerRecorte(raw: unknown): PuntoGeo[] | null | string {
  if (raw == null) return null;
  if (!Array.isArray(raw)) return 'El contorno no es válido.';
  const pts = raw.filter((p: any) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng)).map((p: any) => ({ lat: p.lat, lng: p.lng }));
  if (!pts.length) return null;
  if (pts.length < 3) return 'El contorno necesita al menos 3 esquinas.';
  return pts.slice(0, 500);
}

// El conteo del DENUE por municipio y giro (sin filtros de calidad ni recorte).
territoriosRouter.post('/contar', async (req, res) => {
  const b = leerBusqueda(req.body);
  if (typeof b === 'string') return bad(res, b);
  if (!isDenueConfigured()) return res.status(501).json({ error: 'DENUE_NOT_CONFIGURED', message: 'El DENUE no está configurado en el servidor (falta DENUE_TOKEN).' });
  const scian = [...new Set(b.giros.flatMap((g) => SCIAN_POR_GIRO[g]))];
  try {
    const filas = await cuantificar(scian, b.municipios.map((m) => m.cvegeo), b.estratos);
    const giroDe = (codigo: string) => b.giros.find((g) => SCIAN_POR_GIRO[g].includes(codigo)) ?? codigo;
    const porMunicipio = b.municipios.map((m) => ({ ...m, total: filas.filter((f) => f.municipio === m.cvegeo).reduce((s, f) => s + f.total, 0) }));
    const porGiro = b.giros.map((g) => ({ giro: g, total: filas.filter((f) => giroDe(f.scian) === g).reduce((s, f) => s + f.total, 0) }));
    res.json({ total: filas.reduce((s, f) => s + f.total, 0), porMunicipio, porGiro });
  } catch (err: any) {
    res.status(502).json({ error: 'DENUE_REQUEST_FAILED', message: err?.message || 'No se pudo consultar el DENUE' });
  }
});

const importacionInicial = (tareas: number): ImportacionTerritorio => ({
  estado: 'pendiente', tarea: 0, registro: 1, tareas, recibidos: 0, creados: 0,
  enOtroTerritorio: 0, yaTrabajados: 0, fueraDelRecorte: 0, calidad: 0, error: null, actualizadoEn: null,
});

// Las consultas que hay que hacer, en orden: municipio × actividad × estrato.
function tareasDe(t: Pick<TerritorioDoc, 'municipios' | 'giros' | 'estratos'>) {
  const out: { cvegeo: string; giro: string; scian: string; estrato: number }[] = [];
  for (const m of t.municipios) for (const giro of t.giros) for (const scian of SCIAN_POR_GIRO[giro] ?? []) for (const estrato of t.estratos) out.push({ cvegeo: m.cvegeo, giro, scian, estrato });
  return out;
}

function shape(id: string, t: TerritorioDoc) {
  return {
    id, nombre: t.nombre, productoId: t.productoId, estado: t.estado, municipios: t.municipios, recorte: t.recorte,
    giros: t.giros, estratos: t.estratos, vendedorIds: t.vendedorIds, activo: t.activo, eliminando: !!t.eliminando,
    total: t.total, visitados: t.visitados,
    importacion: { ...t.importacion, actualizadoEn: t.importacion.actualizadoEn?.toDate().toISOString() ?? null },
    createdAt: t.createdAt.toDate().toISOString(),
  };
}

territoriosRouter.get('/', async (_req, res) => {
  const snap = await db.collection(COL_TERRITORIOS).orderBy('createdAt', 'desc').get();
  res.json(snap.docs.map((d) => shape(d.id, d.data() as TerritorioDoc)));
});

territoriosRouter.post('/', async (req, res) => {
  const b = leerBusqueda(req.body);
  if (typeof b === 'string') return bad(res, b);
  const recorte = leerRecorte(req.body?.recorte);
  if (typeof recorte === 'string') return bad(res, recorte);
  const nombre = typeof req.body?.nombre === 'string' ? req.body.nombre.trim().slice(0, 80) : '';
  if (!nombre) return bad(res, 'Ponle nombre al territorio.');
  const productoId = typeof req.body?.productoId === 'string' ? req.body.productoId : '';
  if (!productoId || !(await db.collection('productos').doc(productoId).get()).exists) return bad(res, 'Elige el producto.');
  const vendedorIds = Array.isArray(req.body?.vendedorIds) ? [...new Set((req.body.vendedorIds as unknown[]).filter((x): x is string => typeof x === 'string'))] : [];
  const doc: TerritorioDoc = {
    nombre, productoId, estado: b.municipios[0].cvegeo.slice(0, 2), municipios: b.municipios, recorte,
    giros: b.giros, estratos: b.estratos, vendedorIds, activo: true,
    importacion: importacionInicial(tareasDe(b).length), total: 0, visitados: 0, resumenListo: true,
    creadoPor: req.user?.email ?? null, createdAt: Timestamp.now(),
  };
  const ref = await db.collection(COL_TERRITORIOS).add(doc);
  res.status(201).json(shape(ref.id, doc));
});

async function leer(id: string) {
  const doc = await db.collection(COL_TERRITORIOS).doc(id).get();
  return doc.exists ? (doc.data() as TerritorioDoc) : null;
}

// Detalle: además, cuántos negocios del territorio visitó cada vendedor.
territoriosRouter.get('/:id', async (req, res) => {
  const t = await leer(req.params.id);
  if (!t) return res.status(404).json({ error: 'NOT_FOUND', message: 'No existe ese territorio.' });
  const porVendedor = await Promise.all(t.vendedorIds.map(async (vendedorId) => ({
    vendedorId,
    visitados: (await db.collection(COL_LEADS).where('territorioId', '==', req.params.id).where('visitadoPor', '==', vendedorId).count().get()).data().count,
  })));
  res.json({ ...shape(req.params.id, t), porVendedor });
});

const mismos = <T,>(a: T[], b: T[]) => a.length === b.length && a.every((x) => b.includes(x));

territoriosRouter.patch('/:id', async (req, res) => {
  const ref = db.collection(COL_TERRITORIOS).doc(req.params.id);
  const t = await leer(req.params.id);
  if (!t) return res.status(404).json({ error: 'NOT_FOUND', message: 'No existe ese territorio.' });
  if (t.eliminando) return res.status(409).json({ error: 'ELIMINANDO', message: 'Este territorio se está eliminando.' });
  const cambios: Partial<TerritorioDoc> = {};
  if (typeof req.body?.nombre === 'string') {
    const n = req.body.nombre.trim().slice(0, 80);
    if (!n) return bad(res, 'Ponle nombre al territorio.');
    cambios.nombre = n;
  }
  if (Array.isArray(req.body?.vendedorIds)) cambios.vendedorIds = [...new Set((req.body.vendedorIds as unknown[]).filter((x): x is string => typeof x === 'string'))];
  if (typeof req.body?.activo === 'boolean') cambios.activo = req.body.activo;

  // La búsqueda: si cambia, se quitan los negocios sin visitar que ya no
  // entran y, si ahora abarca más, se vuelve a importar (los que ya están no
  // se repiten). El producto no cambia: de él depende el id de cada negocio.
  let reimportar = false;
  if (req.body?.municipios !== undefined) {
    const b = leerBusqueda(req.body);
    if (typeof b === 'string') return bad(res, b);
    cambios.estado = b.municipios[0].cvegeo.slice(0, 2);
    const recorte = leerRecorte(req.body?.recorte);
    if (typeof recorte === 'string') return bad(res, recorte);
    const antes = t.municipios.map((m) => m.cvegeo);
    const ahora = b.municipios.map((m) => m.cvegeo);
    const recorteIgual = JSON.stringify(t.recorte ?? null) === JSON.stringify(recorte);
    const cambia = !mismos(antes, ahora) || !mismos(t.giros, b.giros) || !mismos(t.estratos, b.estratos) || !recorteIgual;
    if (cambia) {
      // Abarca más si entra un municipio, giro o tamaño nuevo, o cambia el
      // recorte (salvo que solo se haya puesto donde no había).
      const amplia = ahora.some((c) => !antes.includes(c)) || b.giros.some((g) => !t.giros.includes(g))
        || b.estratos.some((e) => !t.estratos.includes(e)) || (!recorteIgual && t.recorte != null);
      const pendiente = t.importacion.estado !== 'lista';
      const tareas = tareasDe(b).length;
      cambios.municipios = b.municipios;
      cambios.giros = b.giros;
      cambios.estratos = b.estratos;
      cambios.recorte = recorte;
      cambios.busquedaVersion = (t.busquedaVersion ?? 0) + 1;
      cambios.importacion = amplia || pendiente
        ? { ...importacionInicial(tareas), depurar: true, depurarDespues: null, depurados: 0 }
        // Solo se reduce: basta con quitar lo que ya no entra.
        : { ...t.importacion, estado: 'pendiente', tareas, tarea: tareas, registro: 1, error: null, depurar: true, depurarDespues: null, depurados: 0 };
      reimportar = true;
    }
  }
  if (Object.keys(cambios).length) await ref.update(cambios);
  res.json({ ...shape(ref.id, { ...t, ...cambios }), reimportar });
});

// ¿Un negocio ya importado sigue entrando en la búsqueda del territorio?
const ESTRATO_POR_TEXTO = new Map(Object.entries(ESTRATOS).map(([n, txt]) => [txt.toLowerCase(), Number(n)]));
function sigueEntrando(l: Pick<LeadDoc, 'municipio' | 'giro' | 'estrato' | 'estratoNum' | 'lat' | 'lng'>, t: TerritorioDoc): boolean {
  if (!t.municipios.some((m) => m.cvegeo === l.municipio)) return false;
  if (!t.giros.includes(l.giro)) return false;
  const estrato = l.estratoNum ?? (l.estrato ? ESTRATO_POR_TEXTO.get(l.estrato.trim().toLowerCase()) : undefined);
  // Si no se sabe su tamaño, se queda.
  if (estrato != null && !t.estratos.includes(estrato)) return false;
  if (t.recorte && (l.lat == null || l.lng == null || !puntoEnPoligono({ lat: l.lat, lng: l.lng }, t.recorte))) return false;
  return true;
}

// Un paso de la importación. El admin lo llama una y otra vez (con una barra
// de avance) hasta que `importacion.estado` sea "lista". Si se cierra la
// página, se retoma donde quedó.
territoriosRouter.post('/:id/importar', async (req, res) => {
  const ref = db.collection(COL_TERRITORIOS).doc(req.params.id);
  const t = await leer(req.params.id);
  if (!t) return res.status(404).json({ error: 'NOT_FOUND', message: 'No existe ese territorio.' });
  if (t.eliminando) return res.status(409).json({ error: 'ELIMINANDO', message: 'Este territorio se está eliminando.' });
  if (t.importacion.estado === 'lista') return res.json(shape(ref.id, t));

  const tareas = tareasDe(t);
  const imp: ImportacionTerritorio = { ...t.importacion, estado: 'importando', tareas: tareas.length, error: null };
  const version = t.busquedaVersion ?? 0;
  const inicio = Date.now();
  let creados = 0;
  let quitados = 0;
  // Geohash de lo agregado y lo quitado en este paso (para el resumen por celdas).
  const agregadosGh: (string | null)[] = [];
  const quitadosGh: (string | null)[] = [];
  try {
    // Primero, tras editar: quitar los negocios sin visitar que ya no entran.
    while (imp.depurar && Date.now() - inicio < PASO_MS) {
      let q = db.collection(COL_LEADS).where('territorioId', '==', ref.id).orderBy('__name__')
        .select('estado', 'municipio', 'giro', 'estrato', 'estratoNum', 'lat', 'lng', 'geohash').limit(LEADS_POR_REVISION);
      if (imp.depurarDespues) q = q.startAfter(db.collection(COL_LEADS).doc(imp.depurarDespues));
      const snap = await q.get();
      const fuera = snap.docs.filter((d) => d.get('estado') === 'disponible' && !sigueEntrando(d.data() as LeadDoc, t));
      for (const lote of chunkArray(fuera, ESCRITURAS_POR_LOTE)) {
        const batch = db.batch();
        // Si un vendedor lo visitó mientras tanto, el lote falla y el
        // siguiente paso lo vuelve a revisar ya como visitado.
        for (const d of lote) batch.delete(d.ref, { lastUpdateTime: d.updateTime });
        await batch.commit();
        quitados += lote.length;
        quitadosGh.push(...lote.map((d) => d.get('geohash') as string | null));
        imp.depurados = (imp.depurados ?? 0) + lote.length;
      }
      if (snap.size < LEADS_POR_REVISION) { imp.depurar = false; imp.depurarDespues = null; }
      else imp.depurarDespues = snap.docs[snap.size - 1].id;
    }

    if (!imp.depurar && imp.tarea < tareas.length && !isDenueConfigured()) {
      throw Object.assign(new Error('El DENUE no está configurado en el servidor (falta DENUE_TOKEN).'), { sinDenue: true });
    }
    const trabajados = !imp.depurar && imp.tarea < tareas.length ? await negociosTrabajados(t.productoId) : new Set<string>();
    while (!imp.depurar && imp.tarea < tareas.length && Date.now() - inicio < PASO_MS) {
      // Si mientras tanto lo editaron o lo están eliminando, este paso se detiene.
      const ahora = (await ref.get()).data() as TerritorioDoc | undefined;
      if (!ahora || ahora.eliminando || (ahora.busquedaVersion ?? 0) !== version) break;
      const tarea = tareas[imp.tarea];
      const { negocios, recibidos, descartadosCalidad } = await paginaArea({
        area: { ent: tarea.cvegeo.slice(0, 2), mun: tarea.cvegeo.slice(2) }, scian: tarea.scian, estrato: tarea.estrato, giro: tarea.giro, inicio: imp.registro,
      });
      imp.recibidos += recibidos;
      imp.calidad += descartadosCalidad;

      const candidatos = negocios.filter((n) => {
        if (t.recorte && (n.lat == null || n.lng == null || !puntoEnPoligono({ lat: n.lat, lng: n.lng }, t.recorte))) { imp.fueraDelRecorte++; return false; }
        if (trabajados.has(n.negocioId)) { imp.yaTrabajados++; return false; }
        return true;
      });
      // El mismo negocio ya importado (en este u otro territorio del producto).
      const refs = candidatos.map((n) => db.collection(COL_LEADS).doc(idLead(t.productoId, n.denueId)));
      const existentes = refs.length ? await db.getAll(...refs) : [];
      const nuevos = candidatos.filter((_, i) => {
        const e = existentes[i];
        if (!e.exists) return true;
        if (e.get('territorioId') !== ref.id) imp.enOtroTerritorio++;
        return false;
      });
      for (const lote of chunkArray(nuevos, ESCRITURAS_POR_LOTE)) {
        const batch = db.batch();
        const ahora = Timestamp.now();
        for (const n of lote) {
          const lead: LeadDoc = {
            territorioId: ref.id, productoId: t.productoId, negocioId: n.negocioId, denueId: n.denueId,
            nombre: n.nombre, direccion: n.direccion, giro: n.giro, claseActividad: n.claseActividad, estrato: n.estrato,
            estratoNum: tarea.estrato,
            telefono: n.telefono, lat: n.lat, lng: n.lng, geohash: geohashDe(n.lat, n.lng), municipio: n.municipio,
            estado: 'disponible', visitadoPor: null, visitadoEn: null, prospectoId: null, createdAt: ahora,
          };
          batch.create(db.collection(COL_LEADS).doc(idLead(t.productoId, n.denueId)), lead);
        }
        await batch.commit();
      }
      creados += nuevos.length;
      imp.creados += nuevos.length;
      agregadosGh.push(...nuevos.map((n) => geohashDe(n.lat, n.lng)));

      // Página incompleta (o vacía): esa consulta ya no tiene más.
      if (recibidos < TAMANO_PAGINA) { imp.tarea++; imp.registro = 1; } else imp.registro += recibidos;
    }
    if (!imp.depurar && imp.tarea >= tareas.length) imp.estado = 'lista';
  } catch (err: any) {
    if (err?.sinDenue && !creados && !quitados) return res.status(501).json({ error: 'DENUE_NOT_CONFIGURED', message: err.message });
    // Se guarda lo avanzado; el siguiente paso reintenta la misma página.
    imp.error = err?.message || 'Error consultando el DENUE';
    console.error(`Importación del territorio ${ref.id}:`, imp.error);
  }
  imp.actualizadoEn = Timestamp.now();
  // El total siempre se ajusta; el avance solo si nadie cambió la búsqueda
  // (o lo empezó a eliminar) mientras corría este paso.
  const final = await db.runTransaction(async (tx) => {
    const d = await tx.get(ref);
    if (!d.exists) return null;
    const actual = d.data() as TerritorioDoc;
    const vigente = !actual.eliminando && (actual.busquedaVersion ?? 0) === version;
    const cambios: Record<string, unknown> = { total: FieldValue.increment(creados - quitados) };
    if (vigente) cambios.importacion = imp;
    tx.update(ref, cambios);
    return { ...actual, ...(vigente ? { importacion: imp } : {}), total: (actual.total ?? 0) + creados - quitados };
  });
  if (!final) return res.status(404).json({ error: 'NOT_FOUND', message: 'Ese territorio ya no existe.' });
  // Resumen por celdas (mapa del vendedor): lo agregado menos lo quitado.
  const delta = contarCeldas(agregadosGh);
  for (const [c, n] of contarCeldas(quitadosGh)) delta.set(c, (delta.get(c) ?? 0) - n);
  await aplicarResumen(ref.id, delta);
  res.json(shape(ref.id, final));
});

// Un paso de la eliminación: primero deja de salirle a los vendedores, luego
// se borran sus negocios por tandas y al final el territorio. El admin lo
// llama hasta que responda `eliminado`. Las visitas y los prospectos que ya
// tomó cada vendedor se conservan (son suyos, no del territorio).
territoriosRouter.delete('/:id', async (req, res) => {
  const ref = db.collection(COL_TERRITORIOS).doc(req.params.id);
  const t = await leer(req.params.id);
  if (!t) return res.json({ eliminado: true, borrados: 0, quedan: 0 });
  if (!t.eliminando) await ref.update({ eliminando: true, activo: false });
  const inicio = Date.now();
  let borrados = 0;
  while (Date.now() - inicio < PASO_MS) {
    const snap = await db.collection(COL_LEADS).where('territorioId', '==', ref.id).select().limit(ESCRITURAS_POR_LOTE).get();
    if (snap.empty) {
      await resumenRef(ref.id).delete();
      await ref.delete();
      return res.json({ eliminado: true, borrados, quedan: 0 });
    }
    const batch = db.batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    borrados += snap.size;
  }
  const quedan = (await db.collection(COL_LEADS).where('territorioId', '==', ref.id).count().get()).data().count;
  res.json({ eliminado: false, borrados, quedan });
});

// Coordenadas de los negocios del territorio, compactas y por páginas, para
// el mapa del admin: [lat, lng, visitado (0/1)] e ids en el mismo orden.
territoriosRouter.get('/:id/puntos', async (req, res) => {
  let q = db.collection(COL_LEADS).where('territorioId', '==', req.params.id)
    .orderBy('__name__').select('lat', 'lng', 'estado').limit(PUNTOS_POR_PAGINA);
  const despues = typeof req.query.despues === 'string' ? req.query.despues : '';
  if (despues) q = q.startAfter(db.collection(COL_LEADS).doc(despues));
  const snap = await q.get();
  const puntos: [number, number, number][] = [];
  const ids: string[] = [];
  for (const d of snap.docs) {
    const lat = d.get('lat');
    const lng = d.get('lng');
    if (lat == null || lng == null) continue;
    puntos.push([lat, lng, d.get('estado') === 'visitado' ? 1 : 0]);
    ids.push(d.id);
  }
  const ultimo = snap.docs[snap.docs.length - 1]?.id ?? null;
  res.json({ puntos, ids, siguiente: snap.size === PUNTOS_POR_PAGINA ? ultimo : null });
});

// Un negocio del territorio (al tocarlo en el mapa).
territoriosRouter.get('/:id/leads/:leadId', async (req, res) => {
  const d = await db.collection(COL_LEADS).doc(req.params.leadId).get();
  if (!d.exists || d.get('territorioId') !== req.params.id) return res.status(404).json({ error: 'NOT_FOUND', message: 'No existe ese negocio.' });
  const l = d.data() as LeadDoc;
  let vendedorNombre: string | null = null;
  if (l.visitadoPor) vendedorNombre = ((await db.collection('vendedores').doc(l.visitadoPor).get()).get('nombre') as string) ?? null;
  res.json({ id: d.id, ...l, createdAt: l.createdAt.toDate().toISOString(), visitadoEn: l.visitadoEn?.toDate().toISOString() ?? null, vendedorNombre });
});
