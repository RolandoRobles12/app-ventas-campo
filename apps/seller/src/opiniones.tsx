import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api, ApiError, type Vendedor } from './api';
import { fechaLocal } from './fechas';
import { nombreDispositivo, nuevoId, onEvento, pantallaActual, sesionActual } from './analitica';
import { AvisoFrustracion, HojaReporte, PantallaCalificacion, PreguntaEsfuerzo } from './components/Opiniones';

// Lo que nos dicen los vendedores dentro de la app (el admin lo ve en
// "Opiniones"):
//
//   - Reportar un problema: siempre en su menú (tocando sus iniciales), y
//     un aviso discreto cuando la app nota toques de frustración.
//   - Calificación del mes ("¿Qué te parece la app?"): sale al abrir la app
//     (cualquier día). Si la contesta, ya no sale hasta el mes siguiente; si
//     no, se insiste más con el tiempo (ver etapaCalificacion). Nunca
//     bloquea la app.
//   - Esfuerzo ("¿Qué tan fácil fue…?") al terminar una tarea importante:
//     cada tarea como máximo una vez cada 14 días y nunca más de una
//     pregunta al día.
//
// Todo se guarda primero en la tablet y se manda cuando hay señal.

export type Tarea = 'visita' | 'negocio_nuevo' | 'llamada' | 'llegar' | 'ligar';
// Las de registrar una visita se preguntan en "Visita guardada"; las demás,
// en una tarjeta flotante sobre "Mi ruta".
export const TAREAS_EN_VISITA: Tarea[] = ['visita', 'negocio_nuevo', 'llegar'];

const CADA_TAREA_MS = 14 * 86_400_000;
// Si no la contesta, a los 7 días de la primera vez queda fija en Mi ruta.
const INSISTIR_MS = 7 * 86_400_000;
const DIAS_FINALES = 5;
// Etapa 1: si toca "Ahora no", vuelve a salir hasta 2 días después.
const POSPONER_ETAPA1_MS = 2 * 86_400_000;
// Una llegada cuenta para la visita que se registra después (si fue reciente).
const LLEGADA_VALIDA_MS = 3 * 60 * 60 * 1000;
// Toques de frustración: 2 rachas en la misma pantalla en menos de 90 s.
const FRUSTRACION_VENTANA_MS = 90_000;
const FRUSTRACION_PAUSA_MS = 1500;

interface EstadoLocal {
  esfuerzo: Record<string, number>;
  ultimoEsfuerzoDia: string | null;
  calificacion: {
    periodo: string; contestada: boolean; posposiciones: number; ultimaPosposicion: number | null;
    // Cuándo se le mostró por primera vez este mes (de ahí cuenta la insistencia).
    primeraVez?: number | null;
  };
  // Día en que se le mostró sola la calificación (no se repite el mismo día).
  calificacionMostradaDia?: string | null;
  // Día en que salió al abrir la app (últimos días del mes).
  aperturaDia?: string | null;
  frustracionDia?: string | null;
}

export interface PreguntaActiva { id: string; tarea: Tarea; tuvoBloqueo: boolean; sinSenal: boolean; ruta: string }

// 0: nada que pedir; 1: hoja con "Ahora no" al abrir la app; 2: además
// tarjeta fija en "Mi ruta" y punto rojo en sus iniciales (7 días después de
// la primera vez); 3: además sale en pantalla completa al abrir la app y llega
// un aviso a la tablet (últimos 5 días del mes, para que no se le pase).
export type EtapaCalificacion = 0 | 1 | 2 | 3;

const periodoActual = () => fechaLocal().slice(0, 7);
function diasDelMes(periodo: string): number {
  const [y, m] = periodo.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

export function etapaCalificacion(e: EstadoLocal, hoy = fechaLocal(), ahora = Date.now()): EtapaCalificacion {
  const periodo = hoy.slice(0, 7);
  const c = e.calificacion.periodo === periodo ? e.calificacion : null;
  if (c?.contestada) return 0;
  if (Number(hoy.slice(8, 10)) > diasDelMes(periodo) - DIAS_FINALES) return 3;
  return c?.primeraVez && ahora - c.primeraVez >= INSISTIR_MS ? 2 : 1;
}

// ——— Lo guardado en la tablet ———

const llaveEstado = (vendedorId: string) => `aviva.opiniones.${vendedorId}`;
const vacio = (): EstadoLocal => ({
  esfuerzo: {}, ultimoEsfuerzoDia: null,
  calificacion: { periodo: periodoActual(), contestada: false, posposiciones: 0, ultimaPosposicion: null },
});

function leerEstado(vendedorId: string): EstadoLocal {
  try {
    const e = JSON.parse(localStorage.getItem(llaveEstado(vendedorId)) || 'null') as EstadoLocal | null;
    if (!e) return vacio();
    // Mes nuevo: la calificación empieza de cero.
    if (e.calificacion?.periodo !== periodoActual()) e.calificacion = vacio().calificacion;
    return { ...vacio(), ...e };
  } catch {
    return vacio();
  }
}
function guardarEstado(vendedorId: string, e: EstadoLocal) {
  try { localStorage.setItem(llaveEstado(vendedorId), JSON.stringify(e)); } catch { /* sin espacio */ }
}

type EstadoServidor = Awaited<ReturnType<typeof api.opinionEstado>>;
// Lo de la tablet y lo del servidor (si cambió de tablet) se juntan: manda
// lo más reciente de cada lado.
function combinar(local: EstadoLocal, s: EstadoServidor): EstadoLocal {
  const esfuerzo = { ...local.esfuerzo };
  for (const [t, ms] of Object.entries(s.esfuerzo)) esfuerzo[t] = Math.max(esfuerzo[t] ?? 0, ms);
  const ultimoEsfuerzoDia = [local.ultimoEsfuerzoDia, s.ultimoEsfuerzoDia].filter(Boolean).sort().pop() ?? null;
  const lc = local.calificacion;
  const sc = s.calificacion;
  const calificacion = lc.periodo === sc.periodo
    ? {
      periodo: sc.periodo, contestada: lc.contestada || sc.contestada,
      posposiciones: Math.max(lc.posposiciones, sc.posposiciones),
      ultimaPosposicion: Math.max(lc.ultimaPosposicion ?? 0, sc.ultimaPosposicion ?? 0) || null,
      primeraVez: Math.min(lc.primeraVez || Infinity, sc.primeraVez || Infinity) || null,
    }
    : { ...sc };
  return { ...local, esfuerzo, ultimoEsfuerzoDia, calificacion };
}

const llaveLlegadas = 'aviva.opiniones.llegadas';
// "Cómo llegar" avisó "Ya llegaste": la visita que siga a ese negocio
// puede preguntar qué tan fácil fue llegar.
export function marcarLlegada(prospectoId: string) {
  try {
    const m = JSON.parse(localStorage.getItem(llaveLlegadas) || '{}') as Record<string, number>;
    const ahora = Date.now();
    for (const [k, t] of Object.entries(m)) if (ahora - t > LLEGADA_VALIDA_MS) delete m[k];
    m[prospectoId] = ahora;
    localStorage.setItem(llaveLlegadas, JSON.stringify(m));
  } catch { /* sin espacio */ }
}
export function llegoHacePoco(prospectoId: string | null | undefined): boolean {
  if (!prospectoId) return false;
  try {
    const t = (JSON.parse(localStorage.getItem(llaveLlegadas) || '{}') as Record<string, number>)[prospectoId];
    return !!t && Date.now() - t < LLEGADA_VALIDA_MS;
  } catch {
    return false;
  }
}

// ——— Cola sin señal (IndexedDB: las notas de voz no caben en localStorage) ———

interface Pendiente { ruta: string; body: Record<string, unknown> }
const DB = 'aviva-opiniones';
const STORE = 'cola';

function abrirDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE, { autoIncrement: true }); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
function tx<T>(modo: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return abrirDb().then((db) => new Promise<T>((resolve, reject) => {
    const r = fn(db.transaction(STORE, modo).objectStore(STORE));
    r.onsuccess = () => { resolve(r.result); db.close(); };
    r.onerror = () => { reject(r.error); db.close(); };
  }));
}

let enviando = false;
async function enviarCola(): Promise<void> {
  if (enviando || !navigator.onLine) return;
  enviando = true;
  try {
    for (;;) {
      const keys = await tx('readonly', (s) => s.getAllKeys());
      if (!keys.length) return;
      const item = await tx<Pendiente>('readonly', (s) => s.get(keys[0]));
      try {
        await api.enviarOpinion(item.ruta, item.body);
      } catch (err) {
        // 4xx (menos 401): el servidor nunca lo va a aceptar, se tira.
        if (!(err instanceof ApiError && err.status !== 401 && err.status < 500)) return;
      }
      await tx('readwrite', (s) => s.delete(keys[0]));
    }
  } catch {
    /* sin IndexedDB: se reintenta después */
  } finally {
    enviando = false;
  }
}

async function encolar(ruta: string, body: Record<string, unknown>): Promise<void> {
  try {
    await tx('readwrite', (s) => s.add({ ruta, body } satisfies Pendiente));
  } catch {
    // Sin IndexedDB (modo privado): se intenta directo.
    await api.enviarOpinion(ruta, body).catch(() => {});
    return;
  }
  enviarCola();
}

export function blobABase64(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
}
const audioParaEnviar = async (audio: Blob | null) => (audio ? { base64: await blobABase64(audio), tipo: audio.type || 'audio/webm' } : undefined);

// ——— Contexto ———

interface OpinionState {
  // Ya se combinó lo de la tablet con lo del servidor (o no hubo señal).
  listo: boolean;
  etapa: EtapaCalificacion;
  pregunta: PreguntaActiva | null;
  // Terminó una tarea: si toca, se le pregunta qué tan fácil fue.
  terminoTarea: (candidatas: Tarea[], ctx?: { tuvoBloqueo?: boolean; sinSenal?: boolean }) => void;
  responderEsfuerzo: (puntaje: number | null, motivos?: string[], comentario?: string) => void;
  // "Mi ruta" avisa que ya está lista (ahí se pide la calificación del mes).
  enMiRuta: () => void;
  abrirCalificacion: (estrellas?: number) => void;
  abrirReporte: () => void;
}

const OpinionContext = createContext<OpinionState | null>(null);

export function OpinionProvider({ vendedor, modalAbierto, children }: { vendedor: Vendedor; modalAbierto: boolean; children: ReactNode }) {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const [estado, setEstadoState] = useState<EstadoLocal>(() => leerEstado(vendedor.id));
  const estadoRef = useRef(estado);
  const setEstado = useCallback((f: (e: EstadoLocal) => EstadoLocal) => {
    const nuevo = f(estadoRef.current);
    estadoRef.current = nuevo;
    guardarEstado(vendedor.id, nuevo);
    setEstadoState(nuevo);
  }, [vendedor.id]);
  const [cargado, setCargado] = useState(false);

  const [pregunta, setPregunta] = useState<PreguntaActiva | null>(null);
  const preguntaRef = useRef<PreguntaActiva | null>(null);
  preguntaRef.current = pregunta;
  // Calificación abierta: 'hoja' (sobre Mi ruta) o 'pantalla' (al abrir la app).
  const [calificacion, setCalificacion] = useState<{ modo: 'hoja' | 'pantalla'; estrellas?: number } | null>(null);
  const [reporte, setReporte] = useState<{ origen: 'menu' | 'frustracion'; pantalla: string } | null>(null);
  const [frustracion, setFrustracion] = useState<string | null>(null);

  // Estado del servidor (por si cambió de tablet) y lo pendiente por mandar.
  useEffect(() => {
    let vivo = true;
    api.opinionEstado(vendedor.id)
      .then((s) => { if (vivo) setEstado((e) => combinar(e, s)); })
      .catch(() => {})
      .finally(() => { if (vivo) setCargado(true); });
    enviarCola();
    const onLine = () => { enviarCola(); };
    window.addEventListener('online', onLine);
    const t = setInterval(enviarCola, 2 * 60_000);
    return () => { vivo = false; window.removeEventListener('online', onLine); clearInterval(t); };
  }, [vendedor.id, setEstado]);

  const etapa = etapaCalificacion(estado);
  // Quien apenas hoy vio la bienvenida todavía no conoce la app: se le pregunta otro día.
  const nuevoHoy = !vendedor.onboardingVisto || fechaLocal(new Date(vendedor.onboardingVisto)) === fechaLocal();

  // ——— Esfuerzo ———

  const cerrarPregunta = useCallback((puntaje: number | null, motivos: string[] = [], comentario?: string) => {
    const p = preguntaRef.current;
    if (!p) return;
    preguntaRef.current = null;
    setPregunta(null);
    encolar('/esfuerzo', {
      id: p.id, vendedorId: vendedor.id, tarea: p.tarea, puntaje, motivos,
      ...(comentario?.trim() ? { comentario: comentario.trim() } : {}),
      tuvoBloqueo: p.tuvoBloqueo, sinSenal: p.sinSenal, sesionId: sesionActual(), capturadoEn: Date.now(),
    });
  }, [vendedor.id]);

  const terminoTarea = useCallback((candidatas: Tarea[], ctx: { tuvoBloqueo?: boolean; sinSenal?: boolean } = {}) => {
    const e = estadoRef.current;
    const hoy = fechaLocal();
    if (preguntaRef.current || e.ultimoEsfuerzoDia === hoy) return;
    // El día que se le pidió la calificación del mes no se le pregunta más.
    if (e.calificacionMostradaDia === hoy) return;
    const ahora = Date.now();
    const tarea = candidatas
      .filter((t) => ahora - (e.esfuerzo[t] ?? 0) >= CADA_TAREA_MS)
      .sort((a, b) => (e.esfuerzo[a] ?? 0) - (e.esfuerzo[b] ?? 0))[0];
    if (!tarea) return;
    // Cuenta como preguntada aunque no conteste (así no se repite antes de tiempo).
    setEstado((x) => ({ ...x, esfuerzo: { ...x.esfuerzo, [tarea]: ahora }, ultimoEsfuerzoDia: hoy }));
    const p = { id: nuevoId(), tarea, tuvoBloqueo: !!ctx.tuvoBloqueo, sinSenal: !!ctx.sinSenal, ruta: window.location.pathname };
    preguntaRef.current = p;
    setPregunta(p);
  }, [setEstado]);

  // Si se va de la pantalla sin contestar, queda como no contestada.
  useEffect(() => {
    const p = preguntaRef.current;
    if (p && p.ruta !== pathname) cerrarPregunta(null);
  }, [pathname, cerrarPregunta]);

  // ——— Calificación del mes ———

  const marcarMostrada = useCallback(() => setEstado((e) => ({
    ...e,
    calificacionMostradaDia: fechaLocal(),
    calificacion: { ...e.calificacion, primeraVez: e.calificacion.primeraVez ?? Date.now() },
  })), [setEstado]);

  // Al abrir la app, en cuanto "Mi ruta" está lista y sin nada encima.
  const enMiRuta = useCallback(() => {
    const e = estadoRef.current;
    const et = etapaCalificacion(e);
    const hoy = fechaLocal();
    if (!cargado || !et || nuevoHoy || calificacion || preguntaRef.current || modalAbierto || e.calificacionMostradaDia === hoy) return;
    if (et === 1 && e.ultimoEsfuerzoDia === hoy) return;
    if (et === 1 && e.calificacion.ultimaPosposicion && Date.now() - e.calificacion.ultimaPosposicion < POSPONER_ETAPA1_MS) return;
    marcarMostrada();
    setCalificacion({ modo: 'hoja' });
  }, [cargado, nuevoHoy, calificacion, modalAbierto, marcarMostrada]);

  // Últimos días del mes: sale al abrir la app (una vez al día).
  useEffect(() => {
    if (!cargado || modalAbierto || nuevoHoy || etapa !== 3 || calificacion) return;
    const hoy = fechaLocal();
    if (estadoRef.current.aperturaDia === hoy) return;
    marcarMostrada();
    setEstado((e) => ({ ...e, aperturaDia: hoy }));
    setCalificacion({ modo: 'pantalla' });
  }, [cargado, modalAbierto, etapa]); // eslint-disable-line react-hooks/exhaustive-deps

  // Desde el aviso de la tablet (/?calificar=1).
  useEffect(() => {
    if (!new URLSearchParams(search).has('calificar')) return;
    navigate(pathname, { replace: true });
    if (etapaCalificacion(estadoRef.current)) { marcarMostrada(); setCalificacion({ modo: 'hoja' }); }
  }, [search]); // eslint-disable-line react-hooks/exhaustive-deps

  const calificar = useCallback((estrellas: number) => {
    const periodo = periodoActual();
    setEstado((e) => ({ ...e, calificacion: { ...e.calificacion, periodo, contestada: true } }));
    encolar('/calificacion', { vendedorId: vendedor.id, periodo, estrellas, sesionId: sesionActual(), capturadoEn: Date.now() });
  }, [vendedor.id, setEstado]);

  const comentarCalificacion = useCallback(async (estrellas: number, comentario: string, audio: Blob | null) => {
    if (!comentario.trim() && !audio) return;
    encolar('/calificacion', {
      vendedorId: vendedor.id, periodo: periodoActual(), estrellas, capturadoEn: Date.now(),
      ...(comentario.trim() ? { comentario: comentario.trim() } : {}),
      ...(audio ? { audio: await audioParaEnviar(audio) } : {}),
    });
  }, [vendedor.id]);

  const posponer = useCallback(() => {
    const en = Date.now();
    setEstado((e) => ({ ...e, calificacion: { ...e.calificacion, posposiciones: e.calificacion.posposiciones + 1, ultimaPosposicion: en } }));
    encolar('/calificacion/posponer', { vendedorId: vendedor.id, periodo: periodoActual(), en, primeraVez: estadoRef.current.calificacion.primeraVez ?? en });
  }, [vendedor.id, setEstado]);

  // ——— Reportes ———

  const enviarReporte = useCallback(async (r: { tipo: 'problema' | 'idea'; texto: string; audio: Blob | null }) => {
    const datos = reporte ?? { origen: 'menu' as const, pantalla: pantallaActual() };
    await encolar('/reportes', {
      id: nuevoId(), vendedorId: vendedor.id, tipo: r.tipo,
      ...(r.texto.trim() ? { texto: r.texto.trim() } : {}),
      ...(r.audio ? { audio: await audioParaEnviar(r.audio) } : {}),
      pantalla: datos.pantalla, origen: datos.origen, sesionId: sesionActual(),
      dispositivo: nombreDispositivo(), enLinea: navigator.onLine, capturadoEn: Date.now(),
    });
  }, [reporte, vendedor.id]);

  // Toques de frustración: dos rachas en la misma pantalla en poco tiempo →
  // "¿Algo no funcionó? Avísanos" (una vez al día).
  useEffect(() => {
    let rachas: { t: number; p: string }[] = [];
    let ultimoToque = 0;
    return onEvento((ev) => {
      if (ev.k !== 'toque' || !ev.r) return;
      const nuevaRacha = ev.t - ultimoToque > FRUSTRACION_PAUSA_MS;
      ultimoToque = ev.t;
      if (!nuevaRacha) return;
      rachas = [...rachas.filter((r) => ev.t - r.t < FRUSTRACION_VENTANA_MS), { t: ev.t, p: ev.p }];
      if (rachas.filter((r) => r.p === ev.p).length < 2) return;
      const hoy = fechaLocal();
      if (estadoRef.current.frustracionDia === hoy) return;
      setEstado((e) => ({ ...e, frustracionDia: hoy }));
      rachas = [];
      setFrustracion(ev.p);
    });
  }, [setEstado]);

  const valor: OpinionState = {
    listo: cargado,
    etapa,
    pregunta,
    terminoTarea,
    responderEsfuerzo: cerrarPregunta,
    enMiRuta,
    abrirCalificacion: (estrellas) => {
      if (estrellas) calificar(estrellas);
      setCalificacion({ modo: 'hoja', estrellas });
    },
    abrirReporte: () => setReporte({ origen: 'menu', pantalla: pantallaActual() }),
  };

  return (
    <OpinionContext.Provider value={valor}>
      {children}
      {pregunta && !TAREAS_EN_VISITA.includes(pregunta.tarea) && <PreguntaEsfuerzo flotante />}
      {frustracion && !reporte && (
        <AvisoFrustracion
          onAbrir={() => { setReporte({ origen: 'frustracion', pantalla: frustracion }); setFrustracion(null); }}
          onCerrar={() => setFrustracion(null)}
        />
      )}
      {reporte && <HojaReporte frustracion={reporte.origen === 'frustracion'} onEnviar={enviarReporte} onCerrar={() => setReporte(null)} />}
      {calificacion && (
        <PantallaCalificacion
          modo={calificacion.modo}
          estrellasIniciales={calificacion.estrellas}
          nombre={vendedor.nombre.split(' ')[0]}
          onCalificar={calificar}
          onComentar={comentarCalificacion}
          onPosponer={() => { posponer(); setCalificacion(null); }}
          onCerrar={() => setCalificacion(null)}
        />
      )}
    </OpinionContext.Provider>
  );
}

export function useOpinion(): OpinionState {
  const ctx = useContext(OpinionContext);
  if (!ctx) throw new Error('useOpinion debe usarse dentro de OpinionProvider');
  return ctx;
}
