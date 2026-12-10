import express from 'express';
// Debe importarse antes de crear cualquier Router: parchea Express para que
// un handler async que rechaza (p.ej. una query de Firestore sin índice)
// llegue al middleware de errores de abajo en vez de quedar como una
// promesa sin capturar que tumba TODO el proceso (Node la trata como
// excepción fatal) — antes de esto, un solo request con error apagaba el
// servidor completo para todos los usuarios, no solo devolvía un 500.
import 'express-async-errors';
import cors from 'cors';

import { requireAuth, requireAdmin, bootstrapInitialAdmins } from './auth.js';
import { authRouter } from './routes/auth.js';
import { usuariosRouter } from './routes/usuarios.js';
import { productosRouter } from './routes/productos.js';
import { vendedoresRouter } from './routes/vendedores.js';
import { equipoRouter } from './routes/equipo.js';
import { territoriosRouter } from './routes/territorios.js';
import { leadsRouter } from './routes/leads.js';
import { prospectosRouter } from './routes/prospectos.js';
import { visitasRouter } from './routes/visitas.js';
import { ubicacionesRouter } from './routes/ubicaciones.js';
import { progresoRouter } from './routes/progreso.js';
import { tableroRouter } from './routes/tablero.js';
import { mapaRouter } from './routes/mapa.js';
import { seguimientoRouter } from './routes/seguimiento.js';
import { llamadasRouter } from './routes/llamadas.js';
import { zonasRestringidasRouter } from './routes/zonasRestringidas.js';
import { configRouter } from './routes/config.js';
import { notificacionesRouter } from './routes/notificaciones.js';
import { solicitudesRouter } from './routes/solicitudes.js';
import { interaccionesRouter } from './routes/interacciones.js';
import { grabacionesRouter } from './routes/grabaciones.js';
import { bucket } from './storageBucket.js';
import { opinionesRouter } from './routes/opiniones.js';

export const app = express();
const origins = (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);

app.use(cors({ origin: origins.length ? origins : true }));
// 2 MB: los fragmentos de grabación de sesiones (gzip en base64) llegan en
// el body (ver routes/grabaciones.ts); el resto de las peticiones son chicas.
app.use(express.json({ limit: '2mb' }));

app.get('/api/health', (_req, res) => res.json({ ok: true }));

app.use('/api', requireAuth);

app.use('/api/auth', authRouter);
// Solo panel de admin: cualquier cuenta @avivacredito.com pasaba requireAuth,
// pero de aquí para abajo además hace falta un doc en `usuarios` (rol admin).
app.use('/api/usuarios', requireAdmin, usuariosRouter);
app.use('/api/productos', requireAdmin, productosRouter);
app.use('/api/vendedores', requireAdmin, vendedoresRouter);
app.use('/api/equipo', requireAdmin, equipoRouter);
app.use('/api/territorios', requireAdmin, territoriosRouter);
app.use('/api/tablero', requireAdmin, tableroRouter);
app.use('/api/mapa', requireAdmin, mapaRouter);
app.use('/api/seguimiento', requireAdmin, seguimientoRouter);
// Mixtos: la app del vendedor también usa algunas rutas de estos routers
// (ver comentarios dentro de cada archivo); requireAdmin se aplica ahí
// ruta por ruta, no a nivel router. `progreso` solo lo usa la app del
// vendedor (cada quien el suyo, igual que prospectos/visitas). En `llamadas`
// el vendedor registra las suyas y el admin las consulta.
app.use('/api/prospectos', prospectosRouter);
app.use('/api/leads', leadsRouter);
app.use('/api/visitas', visitasRouter);
app.use('/api/ubicaciones', ubicacionesRouter);
app.use('/api/progreso', progresoRouter);
app.use('/api/llamadas', llamadasRouter);
// La app del vendedor lee las suyas; crearlas y editarlas es solo de admin.
app.use('/api/zonas-restringidas', zonasRestringidasRouter);
// Leer la config: cualquiera con sesión; cambiarla: solo admin.
app.use('/api/config', configRouter);
// El vendedor registra su tablet para recibir los recordatorios de citas.
app.use('/api/notificaciones', notificacionesRouter);
// Ligar "Hizo solicitud" con su solicitud de HubSpot: el vendedor las suyas, el admin cualquiera.
app.use('/api/solicitudes', solicitudesRouter);
// Uso de la app: el vendedor manda sus eventos y fragmentos de grabación;
// el resumen, las grabaciones y a quién grabar son solo de admin.
app.use('/api/interacciones', interaccionesRouter);
app.use('/api/grabaciones', grabacionesRouter);
// Opiniones de los vendedores (reportes, calificación del mes y qué tan
// fácil fue cada tarea): el vendedor manda las suyas; verlas es solo de admin.
app.use('/api/opiniones', opinionesRouter);

app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  // Bucket mal configurado: una línea que dice qué arreglar en vez de la
  // respuesta completa de Google (que se repite cada vez que la app reintenta).
  if (err?.code === 404 && /bucket does not exist/i.test(err?.message ?? '')) {
    console.error(`Storage: no existe el bucket "${bucket().name}". Revisa STORAGE_BUCKET en server/.env (o quítala): el de este proyecto se ve en Firebase → Storage, normalmente "<proyecto>.firebasestorage.app".`);
  } else console.error(err);
  res.status(500).json({ error: 'internal_error', message: err?.message });
});

// Se dispara al cargar este módulo (una vez por arranque/cold start, tanto en
// dev vía server/src/index.ts como en Cloud Functions vía functions/src/index.ts,
// que ambos importan `app` desde aquí). No bloquea el arranque del servidor.
bootstrapInitialAdmins().catch((err) => console.error('bootstrapInitialAdmins falló:', err?.message || err));
