// Lo que comparten la API de opiniones (routes/opiniones.ts) y el aviso
// programado de fin de mes (recordatorios.ts): qué se pregunta y cuándo.

// Tareas en las que se pregunta qué tan fácil fue (effort score). La misma
// escala en todas (1 = muy difícil … 5 = muy fácil) para poder compararlas.
// Cada tarea se le pregunta a un vendedor como máximo una vez cada 14 días,
// y nunca más de una pregunta de esfuerzo al día (lo decide la app).
export const TAREAS_ESFUERZO: Record<string, { titulo: string; motivos: Record<string, string> }> = {
  visita: {
    titulo: 'Registrar una visita',
    motivos: { ubicacion: 'Ubicación / GPS', fotos: 'Las fotos', solicitud: 'No encontré la solicitud', pasos: 'Muchos pasos', lenta: 'La app estuvo lenta', otro: 'Otro' },
  },
  negocio_nuevo: {
    titulo: 'Registrar un negocio nuevo',
    motivos: { ubicacion: 'Ubicación / GPS', fotos: 'Las fotos', datos: 'Escribir los datos', lenta: 'La app estuvo lenta', otro: 'Otro' },
  },
  llamada: {
    titulo: 'Anotar una llamada',
    motivos: { resultado: 'Elegir el resultado', cita: 'Agendar la cita', lenta: 'La app estuvo lenta', otro: 'Otro' },
  },
  llegar: {
    titulo: 'Llegar al negocio',
    motivos: { mapa: 'El mapa me mandó mal', negocio: 'No encontré el negocio', ubicarme: 'Tardó en ubicarme', otro: 'Otro' },
  },
  ligar: {
    titulo: 'Ligar una solicitud',
    motivos: { no_aparecia: 'No aparecía la solicitud', cual: 'No sabía cuál elegir', lenta: 'La app estuvo lenta', otro: 'Otro' },
  },
};

export const TIPOS_REPORTE: Record<string, string> = { problema: 'Algo no funciona', idea: 'Una idea' };
export const ESTADOS_REPORTE = ['nuevo', 'visto', 'en_proceso', 'resuelto'] as const;

// La calificación del mes se pide desde el día 10 (para que ya haya usado
// la app varios días) y en los últimos 5 días del mes se insiste más: sale
// al abrir la app y se manda un aviso a la tablet.
export const DIA_INICIO_CALIFICACION = 10;
export const DIAS_FINALES = 5;

// "2026-12-01" → "2026-12"
export const periodoDe = (fechaIso: string) => fechaIso.slice(0, 7);

export function diasDelMes(periodo: string): number {
  const [y, m] = periodo.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function periodoAnterior(periodo: string): string {
  const [y, m] = periodo.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

export const idCalificacion = (vendedorId: string, periodo: string) => `${vendedorId}_${periodo}`;
