import type { Prospecto } from './api';
import { fechaLocal } from './fechas';

export interface Posicion { lat: number; lng: number; accuracy: number }

export interface Parada extends Prospecto {
  // Metros desde donde está el vendedor ahora (null sin GPS o sin coordenadas).
  distanciaM: number | null;
  atrasada: boolean;
}

export function distanciaMetros(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function textoDistancia(m: number | null | undefined): string | null {
  if (m == null) return null;
  if (m < 1000) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  return `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}

// Minutos caminando: a 4.5 km/h y con 30 % más por las vueltas de las
// calles (la distancia es en línea recta). Muy lejos no se dice.
export function minutosCaminando(m: number | null | undefined): number | null {
  if (m == null) return null;
  const min = Math.max(1, Math.round((m * 1.3) / 75));
  return min > 90 ? null : min;
}

// "160 m · 3 min" (o solo la distancia si queda muy lejos para caminar).
export function textoDistanciaCaminando(m: number | null | undefined): string | null {
  const d = textoDistancia(m);
  const min = minutosCaminando(m);
  return d && min != null ? `${d} · ${min} min` : d;
}

export function comoLlegarUrl(p: { lat?: number | null; lng?: number | null; direccion: string }): string {
  const destino = p.lat != null && p.lng != null ? `${p.lat},${p.lng}` : encodeURIComponent(p.direccion);
  return `https://www.google.com/maps/dir/?api=1&destination=${destino}`;
}

// Hora de la cita agendada por teléfono ("HH:MM"), si sigue vigente: si el
// negocio se movió a otro día después de agendarla, ya no aplica.
export function horaCita(p: Prospecto): string | null {
  return p.citaHora && p.citaFecha && p.citaFecha === p.fechaPlan ? p.citaHora : null;
}

// "14:30" → "2:30 pm".
export function textoHora(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

const minutosDelDia = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

// "Atrasada": un negocio que el vendedor dejó para un día que ya pasó
// ("Volver otro día" o cita por teléfono). Sin rutas por día, lo demás no
// tiene fecha que vencer.
const conFechaPropia = (p: Prospecto) => !!p.reagendado || !!p.citaFecha;

export function conDistancia(p: Prospecto, pos: Posicion | null, hoy = fechaLocal()): Parada {
  return {
    ...p,
    distanciaM: pos && p.lat != null && p.lng != null ? distanciaMetros(pos, { lat: p.lat, lng: p.lng }) : null,
    atrasada: conFechaPropia(p) && !!p.fechaPlan && p.fechaPlan < hoy,
  };
}

export function porCercania(a: Parada, b: Parada): number {
  if (a.distanciaM != null && b.distanciaM != null) return a.distanciaM - b.distanciaM;
  if (a.distanciaM != null) return -1;
  if (b.distanciaM != null) return 1;
  return (a.fechaPlan ?? '').localeCompare(b.fechaPlan ?? '') || a.nombre.localeCompare(b.nombre);
}

export interface ListaCerca {
  // Citas de hoy (agendadas por teléfono), por hora.
  citasHoy: Parada[];
  // Sus pendientes y los negocios de su territorio, del más cercano al más
  // lejano según dónde está ahora.
  cerca: Parada[];
  // Los que dejó para otro día ("Volver otro día" o cita), por fecha.
  agendados: Parada[];
  visitadasHoy: Prospecto[];
}

// Junta lo suyo (negocios que ya trabaja: reagendados, citas, listas de
// antes) con los prospectos de su territorio. Ya no hay ruta por día: lo que
// manda es la cercanía.
export function agruparCerca(propios: Prospecto[], territorio: Prospecto[], pos: Posicion | null, hoy = fechaLocal()): ListaCerca {
  const pendientes = propios.filter((p) => p.estado === 'por_visitar').map((p) => conDistancia(p, pos, hoy));
  const esCitaHoy = (p: Parada) => p.fechaPlan === hoy && !!horaCita(p);
  const paraDespues = (p: Parada) => conFechaPropia(p) && !!p.fechaPlan && p.fechaPlan > hoy;
  const citasHoy = pendientes.filter(esCitaHoy).sort((a, b) => horaCita(a)!.localeCompare(horaCita(b)!));
  const yaSuyos = new Set(propios.map((p) => p.negocioId).filter(Boolean));
  const cerca = [
    ...pendientes.filter((p) => !esCitaHoy(p) && !paraDespues(p)),
    ...territorio.filter((p) => !p.negocioId || !yaSuyos.has(p.negocioId)).map((p) => conDistancia(p, pos, hoy)),
  ].sort(porCercania);
  const agendados = pendientes.filter(paraDespues).sort((a, b) => (a.fechaPlan ?? '').localeCompare(b.fechaPlan ?? ''));
  const visitadasHoy = propios.filter((p) => p.estado === 'visitado' && p.visitadoEn && fechaLocal(new Date(p.visitadoEn)) === hoy);
  return { citasHoy, cerca, agendados, visitadasHoy };
}

// Una cita manda cuando falta una hora o menos (o ya pasó su hora; antes si
// le toma más llegar); si no, el negocio más cercano.
const MINUTOS_ANTES_DE_CITA = 60;

export function siguienteParada(r: ListaCerca, ahora = new Date()): Parada | undefined {
  const minutoActual = ahora.getHours() * 60 + ahora.getMinutes();
  // Si queda lejos, manda antes: lo que tarda en llegar caminando y 15 min de holgura.
  const cita = r.citasHoy.find((c) => minutosDelDia(horaCita(c)!) - minutoActual <= Math.max(MINUTOS_ANTES_DE_CITA, (minutosCaminando(c.distanciaM) ?? 0) + 15));
  return cita ?? r.cerca[0] ?? r.citasHoy[0];
}
