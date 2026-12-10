import { onRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';

// El código de server/src se copia a ./_server antes de compilar (ver
// scripts/copy-server-src.mjs) y se compila junto con este archivo — no es
// un paquete npm aparte, así que no hay ninguna dependencia que Cloud Build
// tenga que resolver por fuera de esta misma carpeta.
//
// El import sigue siendo perezoso (dentro del handler, no a nivel de módulo
// con un top-level await): si _server/app.js fallara en cargar
// sincrónicamente, Cloud Run nunca llegaría a abrir el puerto y el
// healthcheck fallaría sin ningún log útil ("container failed to start").
// Así, el proceso siempre arranca y escucha; si falla al importarse, el
// error queda registrado en Cloud Logging y se responde 500 en vez de
// tumbar el contenedor completo.
let appPromise: ReturnType<typeof loadApp> | null = null;
function loadApp() {
  return import('./_server/app.js').then((m) => m.app);
}

// 120s: "Generar ruta" consulta el DENUE (hasta 20s por giro) además de
// Firestore; con el default de 60s una zona lenta podía cortarse a medias.
// 512 MiB: la primera vez que se pide un estado para el mapa de territorios
// se procesan sus contornos del INEGI (hasta ~200 MB); luego quedan en Storage.
export const api = onRequest({ timeoutSeconds: 120, memory: '512MiB' }, async (req, res) => {
  try {
    if (!appPromise) appPromise = loadApp();
    const app = await appPromise;
    app(req, res);
  } catch (err) {
    appPromise = null;
    console.error('No se pudo cargar _server/app.js:', err);
    res.status(500).json({ error: 'server_load_failed', message: err instanceof Error ? err.message : String(err) });
  }
});

// Altas y bajas del equipo de campo desde la base de colaboradores de
// aviva-recruiting (ver _server/equipo.ts), sin que nadie tenga que entrar al
// admin a darle "Sincronizar". Corre media hora después de las dos
// sincronizaciones diarias de aviva-recruiting (12:00 y 19:00) y una vez
// antes de que empiece el día en campo.
export const sincronizarEquipoProgramado = onSchedule(
  { schedule: '30 7,12,19 * * *', timeZone: 'America/Mexico_City', timeoutSeconds: 300 },
  async () => {
    const { isRecruitingConfigured } = await import('./_server/integrations/recruiting.js');
    if (!isRecruitingConfigured()) {
      console.log('Base de colaboradores no configurada (falta RECRUITING_PROJECT_ID) — se omite la sincronización.');
      return;
    }
    const { sincronizarEquipo } = await import('./_server/equipo.js');
    try {
      const r = await sincronizarEquipo({ origen: 'programada' });
      if (r.detenido) console.warn(`Sincronización de equipo detenida: ${r.detenido}`);
      else console.log(`Sincronización de equipo: ${r.altas.length} altas, ${r.bajas.length} bajas, ${r.reactivados.length} reingresos, ${r.actualizados} actualizados.`);
    } catch (err) {
      console.error('Sincronización de equipo (programada) falló:', err);
    }
  },
);

// Recordatorios de citas a la tablet del vendedor: el resumen de las 9:00 y
// los avisos 60 y 30 minutos antes de cada cita (ver _server/recordatorios.ts).
// Cada 5 minutos: un aviso puede llegar hasta 5 min después de su hora.
export const recordatoriosDeCitas = onSchedule(
  { schedule: 'every 5 minutes', timeZone: 'America/Mexico_City', timeoutSeconds: 120 },
  async () => {
    const { enviarRecordatorios } = await import('./_server/recordatorios.js');
    try {
      const r = await enviarRecordatorios();
      if (r.resumenes || r.avisos) console.log(`Recordatorios: ${r.resumenes} resúmenes, ${r.avisos} avisos de cita.`);
    } catch (err) {
      console.error('Recordatorios de citas fallaron:', err);
    }
  },
);

// Calificación del mes de la app: aviso a la tablet de quien no la ha
// contestado, en los últimos días del mes (ver _server/recordatorios.ts).
export const recordatorioCalificacion = onSchedule(
  { schedule: '47 10 * * *', timeZone: 'America/Mexico_City', timeoutSeconds: 300 },
  async () => {
    const { enviarRecordatorioCalificacion } = await import('./_server/recordatorios.js');
    try {
      const n = await enviarRecordatorioCalificacion();
      if (n) console.log(`Calificación del mes: aviso enviado a ${n} vendedores.`);
    } catch (err) {
      console.error('Aviso de calificación del mes falló:', err);
    }
  },
);

// "Hizo solicitud" que quedaron sin su solicitud de HubSpot (aún no aparecía
// o no había señal): se ligan solas con la solicitud del vendedor creada más
// cerca de la hora de la visita (ver _server/solicitudes.ts).
export const ligarSolicitudesPendientes = onSchedule(
  { schedule: 'every 15 minutes', timeZone: 'America/Mexico_City', timeoutSeconds: 300 },
  async () => {
    const { actualizarSinVisita, ligarPendientes } = await import('./_server/solicitudes.js');
    try {
      const r = await ligarPendientes();
      if (r.ligadas || r.pendientes) console.log(`Solicitudes: ${r.ligadas} ligadas solas, ${r.pendientes} siguen pendientes.`);
      // Después de ligar: lo que quede libre son solicitudes sin visita
      // (el vendedor tipificó otro resultado); "Mi ruta" le pregunta de cuál es.
      const sv = await actualizarSinVisita();
      if (sv.solicitudes) console.log(`Solicitudes sin visita: ${sv.solicitudes} de ${sv.vendedores} vendedores.`);
    } catch (err) {
      console.error('Ligar solicitudes pendientes falló:', err);
    }
  },
);

// Medición de uso de la app: borra las grabaciones de sesiones de más de 30
// días (con sus archivos en Storage) y los eventos de uso de más de 120 días
// (ver _server/routes/grabaciones.ts).
export const limpiarAnalitica = onSchedule(
  { schedule: '20 3 * * *', timeZone: 'America/Mexico_City', timeoutSeconds: 540 },
  async () => {
    const { limpiarAnalitica: limpiar } = await import('./_server/routes/grabaciones.js');
    try {
      const r = await limpiar();
      if (r.grabaciones || r.interacciones) console.log(`Limpieza de uso de la app: ${r.grabaciones} grabaciones, ${r.interacciones} lotes de eventos.`);
    } catch (err) {
      console.error('Limpieza de uso de la app falló:', err);
    }
  },
);
