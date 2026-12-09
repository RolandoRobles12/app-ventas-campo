import { getIdToken } from '@aviva/ui';

export interface Vendedor {
  id: string;
  nombre: string;
  iniciales: string;
  color: string;
  producto: string;
  zona: string | null;
  rutaConfig: { visitasPorDia: number; propiosPorDia?: number; dias: number[]; zonas: { etiqueta: string }[] } | null;
  // Metas diarias que fija su líder: prospectos y negocios nuevos.
  metas?: { prospectos: number; externos: number } | null;
  // Vendedor de prueba de un admin (sus datos no cuentan en los indicadores).
  prueba?: boolean;
  // Cuándo vio el recorrido de bienvenida (null: todavía no).
  onboardingVisto?: string | null;
  // Última versión de "Novedades" que vio.
  novedadesVistas?: string | null;
  // El admin pidió grabar sus sesiones de la app hasta este día (YYYY-MM-DD).
  grabarHasta?: string | null;
}

export interface Prospecto {
  id: string;
  vendedorId: string;
  // El mismo negocio en cualquier ruta (de este u otro vendedor).
  negocioId?: string;
  nombre: string;
  direccion: string;
  giro?: string | null;
  distanciaKm?: number | null;
  telefono?: string | null;
  origen: string;
  estado: 'por_visitar' | 'visitado';
  // Prospecto de su territorio que todavía no es de nadie (id "lead:<leadId>"):
  // al registrar la visita se manda leadId y el primero que lo visita se lo queda.
  leadId?: string;
  lat?: number | null;
  lng?: number | null;
  // Día en que le toca (YYYY-MM-DD) y número de parada ese día; los pone el
  // planeador de rutas del admin. null en listas viejas sin fecha.
  fechaPlan?: string | null;
  orden?: number | null;
  reagendado?: boolean;
  // Cita agendada por teléfono: vale solo si citaFecha === fechaPlan.
  citaFecha?: string | null;
  citaHora?: string | null;
  ultimaLlamada?: { resultado: ResultadoLlamada; en: string } | null;
  // El vendedor reportó que el número no es del negocio.
  telefonoInvalido?: boolean;
  visitadoEn?: string | null;
  // Ventana semanal de rutas viejas (antes de fechaPlan).
  semanaInicio?: string | null;
  semanaHasta?: string | null;
}

export type ResultadoLlamada = 'cita' | 'llamar_despues' | 'no_contesto' | 'no_interesa' | 'numero_equivocado';

export interface NuevaLlamada {
  vendedorId: string;
  prospectoId: string;
  resultado: ResultadoLlamada;
  citaFecha?: string;
  citaHora?: string;
  telefonoNuevo?: string;
  notas?: string;
  capturadoEn: number;
}

export interface VisitaReciente {
  id: string;
  prospectoId: string | null;
  nombreNegocio: string;
  direccion: string;
  resultado: string;
  notas: string | null;
  fotos: number;
  esNegocioNuevo: boolean;
  // Negocio nuevo que cuenta para su meta (false: ya era de alguien).
  propio?: boolean | null;
  // Ya tiene su solicitud ligada.
  ligada?: boolean;
  ubicacionValida: boolean | null;
  createdAt: string;
}

// Por qué un "negocio nuevo" no cuenta para la meta: ya era de alguien.
// Una solicitud de HubSpot del vendedor que puede ligar a su visita.
export interface OpcionSolicitud { id: string; nombre: string; creado: number; ligadaA: { visitaId: string; nombreNegocio: string } | null }
export type EstadoSolicitudes = 'ok' | 'sin_configurar' | 'sin_cuenta' | 'error';
export type ResultadoLigar = { ok: true; nombre: string } | { ok: false; motivo: 'ocupada' | 'no_es_suya' | 'no_encontrada' | 'error' };

export type MotivoDuplicado = 'en_tu_ruta' | 'ruta_de_otro' | 'visitado_reciente';

// Una visita anterior al mismo negocio, de este vendedor o de otro.
export interface Antecedente {
  fecha: string | null;
  resultado: string;
  notas: string | null;
  vendedorNombre: string;
  propia: boolean;
}

// Un prospecto de sus territorios, con la distancia a donde lo pidió.
export interface LeadCercano {
  id: string; territorioId: string; negocioId: string; nombre: string; direccion: string; giro: string; telefono: string | null;
  lat: number; lng: number; distanciaM: number;
}
export interface RespuestaCerca { items: LeadCercano[]; radioM: number; hayMas: boolean; sinTerritorio: boolean }

export interface Progreso {
  hoy: string;
  visitasHoy: number;
  visitasPorDia: number | null;
  // Metas del día que fija su líder (null: no tiene; 0 en su día de descanso)
  // y cuántos prospectos distintos lleva. Servidores anteriores no los mandan.
  metaProspectos?: number | null;
  metaExternos?: number | null;
  prospectosHoy?: number;
  trabajaHoy?: boolean;
  // Meta de negocios nuevos de hoy (0: no tiene) y cuántos lleva.
  propiosPorDia?: number;
  nuevosHoy?: number;
  propiosHoy?: number;
  // "Hizo solicitud" de los últimos días que siguen sin su solicitud de HubSpot.
  solicitudesSinLigar?: { visitaId: string; nombreNegocio: string; createdAt: string }[];
  // Solicitudes suyas que no están en ninguna visita (tipificó otro resultado).
  solicitudesSinVisita?: { dealId: string; nombre: string; creado: number }[];
  racha: number;
  semana: { fecha: string; visitas: number }[];
  recientes: VisitaReciente[];
}

// El servidor SÍ respondió pero rechazó la petición. Cualquier otro error de
// req() (fetch que truena, token que no se pudo refrescar) se trata como
// "sin red" — es la señal que usa offline.ts para encolar en vez de perder datos.
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await getIdToken();
  const authHeader: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...authHeader, ...init?.headers },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.message || body.error || `Error ${res.status}`);
  }
  if (res.status === 204) return undefined as T;
  return res.json();
}

export const api = {
  me: () => req<{ email: string; vendedor: Vendedor | null; baja: boolean }>('/auth/me'),
  prospectos: (vendedorId: string) => req<Prospecto[]>(`/prospectos/vendedor/${vendedorId}`),
  progreso: (vendedorId: string) => req<Progreso>(`/progreso/${vendedorId}`),
  leadsCerca: (vendedorId: string, p: { lat: number; lng: number }, limite: number) =>
    req<RespuestaCerca>(`/leads/cerca?${new URLSearchParams({ vendedorId, lat: String(p.lat), lng: String(p.lng), limite: String(limite) })}`),
  leadsArea: (vendedorId: string, p: { lat: number; lng: number }, radio: number) =>
    req<{ puntos: [number, number][]; ids: string[]; recortado: boolean; radioM?: number; sinTerritorio?: boolean }>(`/leads/area?${new URLSearchParams({ vendedorId, lat: String(p.lat), lng: String(p.lng), radio: String(Math.round(radio)) })}`),
  leadsResumen: (vendedorId: string) =>
    req<{ celdas: [number, number, number][]; total: number; sinTerritorio: boolean }>(`/leads/resumen?vendedorId=${encodeURIComponent(vendedorId)}`),
  lead: (vendedorId: string, leadId: string) =>
    req<Omit<LeadCercano, 'distanciaM'> & { estado: 'disponible' | 'visitado' }>(`/leads/${encodeURIComponent(leadId)}?vendedorId=${encodeURIComponent(vendedorId)}`),
  antecedentes: (vendedorId: string, prospectoIds: string[]) =>
    req<Record<string, Antecedente[]>>(`/prospectos/vendedor/${vendedorId}/antecedentes?ids=${prospectoIds.map(encodeURIComponent).join(',')}`),
  registrarVisita: (data: Record<string, unknown>) =>
    req<{ id: string; duplicado?: MotivoDuplicado | null; solicitud?: ResultadoLigar | null }>('/visitas', { method: 'POST', body: JSON.stringify(data) }),
  solicitudesParaLigar: (vendedorId: string, opts: { visitaId?: string; fresco?: boolean } = {}) =>
    req<{ estado: EstadoSolicitudes; items: OpcionSolicitud[] }>(`/solicitudes/vendedor/${vendedorId}?${new URLSearchParams({ ...(opts.visitaId ? { visitaId: opts.visitaId } : {}), ...(opts.fresco ? { fresco: '1' } : {}) })}`),
  // corregirResultado: la visita tenía otro resultado y pasa a "Hizo solicitud".
  ligarSolicitud: (visitaId: string, dealId: string, corregirResultado = false) =>
    req<{ ok: boolean; nombre: string }>('/solicitudes/ligar', { method: 'POST', body: JSON.stringify({ visitaId, dealId, corregirResultado }) }),
  corregirResultado: (visitaId: string, resultado: string) =>
    req<{ ok: boolean }>('/solicitudes/corregir', { method: 'POST', body: JSON.stringify({ visitaId, resultado }) }),
  descartarSinVisita: (vendedorId: string, dealId: string) =>
    req<void>('/solicitudes/sin-visita/descartar', { method: 'POST', body: JSON.stringify({ vendedorId, dealId }) }),
  config: () => req<{ radioCercoMetros: number; grabacionPorcentaje?: number }>('/config'),
  // Medición de uso (ver analitica.ts y grabacion.ts).
  registrarInteracciones: (lote: { vendedorId: string; sesionId: string; eventos: unknown[] }) =>
    req<{ guardados: number }>('/interacciones', { method: 'POST', body: JSON.stringify(lote) }),
  registrarFragmento: (data: Record<string, unknown>) =>
    req<{ ok: boolean }>('/grabaciones/fragmento', { method: 'POST', body: JSON.stringify(data) }),
  registrarTokenPush: (vendedorId: string, token: string) =>
    req<void>('/notificaciones/token', { method: 'POST', body: JSON.stringify({ vendedorId, token }) }),
  zonasRestringidas: (vendedorId: string) =>
    req<{ id: string; puntos: { lat: number; lng: number }[]; mensaje: string | null }[]>(`/zonas-restringidas/vendedor/${vendedorId}`),
  registrarLlamada: (data: NuevaLlamada) =>
    req<{ id: string }>('/llamadas', { method: 'POST', body: JSON.stringify(data) }),
  marcarOnboarding: () => req<void>('/auth/onboarding', { method: 'POST' }),
  marcarNovedades: (version: string) => req<void>('/auth/novedades', { method: 'POST', body: JSON.stringify({ version }) }),
  // Opiniones (ver opiniones.tsx): lo que se manda pasa antes por la cola de la tablet.
  opinionEstado: (vendedorId: string) => req<{
    esfuerzo: Record<string, number>; ultimoEsfuerzoDia: string | null;
    calificacion: { periodo: string; contestada: boolean; posposiciones: number; ultimaPosposicion: number | null; primeraVez: number | null };
  }>(`/opiniones/estado/${vendedorId}`),
  enviarOpinion: (ruta: string, body: Record<string, unknown>) =>
    req<unknown>(`/opiniones${ruta}`, { method: 'POST', body: JSON.stringify(body) }),
  registrarUbicacion: (data: { vendedorId: string; lat: number; lng: number; accuracy?: number; capturadoEn?: number }) =>
    req<{ ok: boolean }>('/ubicaciones', { method: 'POST', body: JSON.stringify(data) }),
};
