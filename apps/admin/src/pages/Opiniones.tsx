import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import {
  api, audioOpinion, type CalificacionesResponse, type EsfuerzoResponse, type EsfuerzoTarea, type EstadoReporte, type Reporte, type VendedorOpinion,
} from '../api';
import { useFilters } from '../filters';
import { haceCuanto, toISODate } from '../lib/dateRanges';
import { FilterBar, PageHeader } from '../components/FilterBar';
import { BarrasHorizontales } from '../components/Graficas';
import { Aviso, Avatar, Ayuda, Card, StatTile, boton } from '../components/ui';
import { useToast } from '../toast';
import { ReproductorSesion } from '../components/ReproductorSesion';

// "Opiniones": lo que nos dicen los vendedores desde su app.
//   - Reportes: "Reportar un problema" (en su menú) o el aviso que les sale
//     tras toques de frustración. Con nota de voz y la grabación de la sesión.
//   - Calificación del mes: "¿Qué te parece la app?" (1 a 5 estrellas), una
//     vez al mes, y quién falta por contestar (para que el líder lo recuerde).
//   - Facilidad de tareas: "¿Qué tan fácil fue…?" al terminar una tarea.

type Pestana = 'reportes' | 'calificacion' | 'esfuerzo';

const ESTADOS: { valor: EstadoReporte; etiqueta: string; color: string; fondo: string }[] = [
  { valor: 'nuevo', etiqueta: 'Nuevo', color: '#a8322a', fondo: '#fdeeec' },
  { valor: 'visto', etiqueta: 'Visto', color: '#1d4f8f', fondo: '#eef4fb' },
  { valor: 'en_proceso', etiqueta: 'En proceso', color: '#94500f', fondo: '#fff5ea' },
  { valor: 'resuelto', etiqueta: 'Resuelto', color: '#14623b', fondo: '#ecf8f0' },
];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const nombreMes = (periodo: string) => `${MESES[Number(periodo.slice(5, 7)) - 1]} ${periodo.slice(0, 4)}`;
const fechaHora = (iso: string) => new Date(iso).toLocaleString('es-MX', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const estrellasTxt = (n: number) => '★'.repeat(n) + '☆'.repeat(5 - n);
// "1 dic, 9:45 p.m. (hace 2 h)": lo relativo solo si es reciente.
const cuando = (iso: string) => {
  const rel = haceCuanto(iso);
  return rel.startsWith('hace') ? `${fechaHora(iso)} (${rel})` : fechaHora(iso);
};

const AYUDA_CALIFICACION = 'Una vez al mes (desde el día 10) la app le pregunta al vendedor "¿Qué te parece la app?". Si la contesta, ya no le sale hasta el mes siguiente. Si no, se insiste más: del día 18 queda fija en su pantalla y en los últimos 5 días sale al abrir la app y le llega un aviso a la tablet.';
const AYUDA_ESFUERZO = 'Al terminar una tarea, la app pregunta "¿Qué tan fácil fue…?" de 1 (muy difícil) a 5 (muy fácil). Cada tarea se le pregunta a un vendedor como máximo cada 14 días y nunca más de una pregunta al día. Las respuestas de visitas que se bloquearon antes de guardarse (lejos, sin GPS…) se cuentan aparte para no mezclarlas con el promedio.';

function Pestanas({ valor, onCambio, nuevos }: { valor: Pestana; onCambio: (v: Pestana) => void; nuevos: number }) {
  const op = (v: Pestana, etiqueta: ReactNode) => (
    <button
      role="tab" aria-selected={valor === v} onClick={() => onCambio(v)}
      style={{ border: 'none', background: valor === v ? '#fff' : 'transparent', color: valor === v ? '#0f5132' : '#5a665f', fontWeight: 600, fontSize: 13.5, padding: '8px 16px', borderRadius: 8, boxShadow: valor === v ? '0 1px 3px rgba(0,0,0,.1)' : 'none', display: 'inline-flex', alignItems: 'center', gap: 7 }}
    >{etiqueta}</button>
  );
  return (
    <div role="tablist" style={{ display: 'inline-flex', gap: 4, background: '#e2eae4', borderRadius: 10, padding: 4, marginBottom: 16, flexWrap: 'wrap' }}>
      {op('reportes', <>Reportes{nuevos > 0 && <span style={{ fontSize: 11.5, fontWeight: 700, background: '#c0392b', color: '#fff', borderRadius: 9, padding: '1px 7px' }}>{nuevos}</span>}</>)}
      {op('calificacion', 'Calificación del mes')}
      {op('esfuerzo', 'Facilidad de tareas')}
    </div>
  );
}

export function Opiniones() {
  const [pestana, setPestana] = useState<Pestana>('reportes');
  const [sesionAbierta, setSesionAbierta] = useState<string | null>(null);
  const [nuevos, setNuevos] = useState(0);

  return (
    <div className="screen">
      <PageHeader
        icon={<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="#157347" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /><line x1="8" y1="9" x2="16" y2="9" /><line x1="8" y1="13" x2="13" y2="13" /></svg>}
        title="Opiniones"
        subtitle="Lo que nos dicen los vendedores desde su app: problemas, ideas, la calificación del mes y qué tan fácil es cada tarea"
      />
      <FilterBar sinFechas={pestana === 'calificacion'} />
      <Pestanas valor={pestana} onCambio={setPestana} nuevos={nuevos} />
      {pestana === 'reportes' && <Reportes onVerGrabacion={setSesionAbierta} onNuevos={setNuevos} />}
      {pestana === 'calificacion' && <Calificacion />}
      {pestana === 'esfuerzo' && <Esfuerzo />}
      {sesionAbierta && <ReproductorSesion sesionId={sesionAbierta} onClose={() => setSesionAbierta(null)} />}
    </div>
  );
}

// ——— Piezas comunes ———

function Vendedor({ v, detalle }: { v: VendedorOpinion; detalle?: ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
      <Avatar color={v.color} iniciales={v.iniciales} size={32} />
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 13.5, fontWeight: 600, color: '#263238' }}>{v.nombre}</div>
        {detalle && <div style={{ fontSize: 12, color: '#8a978f' }}>{detalle}</div>}
      </div>
    </div>
  );
}

function NotaDeVoz({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  if (url) return <audio src={url} controls autoPlay style={{ height: 36, maxWidth: '100%' }} />;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      <button
        style={boton.suave} disabled={cargando}
        onClick={() => { setCargando(true); setError(''); audioOpinion(path).then(setUrl).catch((e) => setError(e.message)).finally(() => setCargando(false)); }}
      >▶ {cargando ? 'Cargando…' : 'Escuchar nota de voz'}</button>
      {error && <span style={{ fontSize: 12, color: '#a8322a' }}>{error}</span>}
    </span>
  );
}

function Vacio({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <Card>
      <div style={{ padding: '24px 8px', textAlign: 'center', color: '#5a665f', fontSize: 13.5, lineHeight: 1.6 }}>
        <div style={{ fontSize: 16, fontWeight: 600, color: '#263238', marginBottom: 6 }}>{titulo}</div>
        {children}
      </div>
    </Card>
  );
}

const chip = (activo: boolean): CSSProperties => ({
  border: `1px solid ${activo ? '#157347' : '#d5e0d8'}`, background: activo ? '#e7f4ec' : '#fff', color: activo ? '#0f5132' : '#5a665f',
  borderRadius: 16, padding: '6px 12px', fontSize: 12.5, fontWeight: 600, cursor: 'pointer',
});

// ——— Reportes ———

function Reportes({ onVerGrabacion, onNuevos }: { onVerGrabacion: (sesionId: string) => void; onNuevos: (n: number) => void }) {
  const { fProductos, fVendedores, fRango, fDesde, fHasta } = useFilters();
  const { showToast } = useToast();
  const [items, setItems] = useState<Reporte[] | null>(null);
  const [truncado, setTruncado] = useState(false);
  const [error, setError] = useState('');
  const [cargando, setCargando] = useState(false);
  const [fEstado, setFEstado] = useState<EstadoReporte | 'abiertos' | 'todos'>('abiertos');
  const [fTipo, setFTipo] = useState<'todos' | 'problema' | 'idea'>('todos');

  useEffect(() => {
    if (fRango === 'personalizado' && (!fDesde || !fHasta)) return;
    setCargando(true);
    setError('');
    api.reportes({ vendedorIds: fVendedores.length ? fVendedores : undefined, productoIds: fVendedores.length ? undefined : fProductos, desde: fDesde, hasta: fHasta })
      .then((r) => { setItems(r.items); setTruncado(r.truncado); })
      .catch((e) => { setItems(null); setError(e.message || 'No se pudieron cargar los reportes.'); })
      .finally(() => setCargando(false));
  }, [fProductos, fVendedores, fRango, fDesde, fHasta]);

  useEffect(() => { onNuevos(items?.filter((r) => r.estado === 'nuevo').length ?? 0); }, [items, onNuevos]);

  const cambiarEstado = (r: Reporte, estado: EstadoReporte) => {
    const antes = r.estado;
    setItems((xs) => xs?.map((x) => (x.id === r.id ? { ...x, estado } : x)) ?? null);
    api.cambiarReporte(r.id, { estado }).catch((e) => {
      setItems((xs) => xs?.map((x) => (x.id === r.id ? { ...x, estado: antes } : x)) ?? null);
      showToast(e.message || 'No se pudo cambiar el estado.', 'error');
    });
  };

  const visibles = useMemo(() => (items ?? []).filter((r) => (fTipo === 'todos' || r.tipo === fTipo)
    && (fEstado === 'todos' || (fEstado === 'abiertos' ? r.estado !== 'resuelto' : r.estado === fEstado))), [items, fEstado, fTipo]);

  if (error) return <Aviso tono="error">{error}</Aviso>;
  if (!items) return <div style={{ padding: 40, textAlign: 'center', color: '#8a978f', fontSize: 13 }}>{cargando ? 'Cargando…' : ''}</div>;
  const cuenta = (e: EstadoReporte) => items.filter((r) => r.estado === e).length;
  const problemas = items.filter((r) => r.tipo === 'problema').length;

  return (
    <div style={{ opacity: cargando ? 0.6 : 1, transition: 'opacity .15s' }}>
      {truncado && <div style={{ marginBottom: 16 }}><Aviso tono="alerta">Hay muchos reportes en este periodo: se muestran los más recientes. Acorta el rango de fechas para verlos todos.</Aviso></div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14, marginBottom: 16 }}>
        <StatTile label="Reportes" value={items.length} sub={`${problemas} ${problemas === 1 ? 'problema' : 'problemas'} · ${items.length - problemas} ${items.length - problemas === 1 ? 'idea' : 'ideas'}`} />
        <StatTile label="Sin revisar" value={cuenta('nuevo')} tono={cuenta('nuevo') ? 'mal' : 'bien'} sub={cuenta('nuevo') ? 'Márcalos como vistos al leerlos' : 'Todo revisado'} />
        <StatTile label="En proceso" value={cuenta('en_proceso')} />
        <StatTile label="Resueltos" value={cuenta('resuelto')} tono="bien" />
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14, alignItems: 'center' }}>
        <button style={chip(fEstado === 'abiertos')} onClick={() => setFEstado('abiertos')}>Sin resolver</button>
        {ESTADOS.map((e) => <button key={e.valor} style={chip(fEstado === e.valor)} onClick={() => setFEstado(e.valor)}>{e.etiqueta} · {cuenta(e.valor)}</button>)}
        <button style={chip(fEstado === 'todos')} onClick={() => setFEstado('todos')}>Todos</button>
        <span style={{ width: 1, height: 22, background: '#dfe6e1', margin: '0 4px' }} />
        <button style={chip(fTipo === 'todos')} onClick={() => setFTipo('todos')}>Problemas e ideas</button>
        <button style={chip(fTipo === 'problema')} onClick={() => setFTipo('problema')}>🐞 Problemas</button>
        <button style={chip(fTipo === 'idea')} onClick={() => setFTipo('idea')}>💡 Ideas</button>
      </div>

      {!items.length ? (
        <Vacio titulo="Todavía no hay reportes en este periodo">Los vendedores reportan desde su app: tocando sus iniciales → "Reportar un problema". También les sale un aviso cuando la app nota que tocan varias veces algo que no responde.</Vacio>
      ) : !visibles.length ? (
        <Vacio titulo="Nada con estos filtros">Cambia el estado o el tipo para ver más reportes.</Vacio>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {visibles.map((r) => {
            const est = ESTADOS.find((e) => e.valor === r.estado) ?? ESTADOS[0];
            return (
              <Card key={r.id} padding="14px 18px" style={{ borderLeft: `4px solid ${r.tipo === 'problema' ? '#e07a6f' : '#e8c35a'}` }}>
                <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                  <div style={{ flex: '1 1 380px', minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', justifyContent: 'space-between' }}>
                      <Vendedor v={r.vendedor} detalle={[r.vendedor.lider && `Líder: ${r.vendedor.lider}`, cuando(r.createdAt)].filter(Boolean).join(' · ')} />
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 12, fontWeight: 600, background: r.tipo === 'problema' ? '#fdeeec' : '#fff7df', color: r.tipo === 'problema' ? '#a8322a' : '#7a5600', borderRadius: 10, padding: '3px 9px' }}>{r.tipo === 'problema' ? '🐞 Algo no funciona' : '💡 Idea'}</span>
                        {r.origen === 'frustracion' && <span title="La app le ofreció reportar después de notar toques repetidos sin respuesta" style={{ fontSize: 12, fontWeight: 600, background: '#f4eefb', color: '#6b2f93', borderRadius: 10, padding: '3px 9px' }}>Tras toques de frustración</span>}
                      </div>
                    </div>
                    {r.texto && <div style={{ fontSize: 14, color: '#263238', lineHeight: 1.55, marginTop: 10, whiteSpace: 'pre-wrap' }}>{r.texto}</div>}
                    {r.audioPath && <div style={{ marginTop: 10 }}><NotaDeVoz path={r.audioPath} /></div>}
                    <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 10, fontSize: 12, color: '#8a978f', alignItems: 'center' }}>
                      {r.pantalla && <span>Pantalla: <b style={{ color: '#5a665f', fontWeight: 600 }}>{r.pantalla}</b></span>}
                      {r.dispositivo && <span>{r.dispositivo}</span>}
                      {!r.enLinea && <span>Lo mandó sin señal</span>}
                      {r.grabada && r.sesionId
                        ? <button style={{ ...boton.secundario, padding: '5px 10px', fontSize: 12.5 }} onClick={() => onVerGrabacion(r.sesionId!)}>▶ Ver la grabación de ese momento</button>
                        : <span title="Solo se graba una parte de las sesiones (Uso de la app → Grabaciones)">Sin grabación de esa sesión</span>}
                    </div>
                  </div>
                  <div style={{ flex: 'none', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                    <select
                      value={r.estado} onChange={(e) => cambiarEstado(r, e.target.value as EstadoReporte)} aria-label="Estado del reporte"
                      style={{ border: `1px solid ${est.color}55`, background: est.fondo, color: est.color, fontWeight: 600, fontSize: 12.5, borderRadius: 8, padding: '6px 8px', cursor: 'pointer' }}
                    >
                      {ESTADOS.map((e) => <option key={e.valor} value={e.valor}>{e.etiqueta}</option>)}
                    </select>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ——— Calificación del mes ———

function Calificacion() {
  const { fProductos, fVendedores } = useFilters();
  const { showToast } = useToast();
  const [periodo, setPeriodo] = useState(() => toISODate(new Date()).slice(0, 7));
  const [datos, setDatos] = useState<CalificacionesResponse | null>(null);
  const [error, setError] = useState('');
  const [cargando, setCargando] = useState(false);

  useEffect(() => {
    if (!/^\d{4}-\d{2}$/.test(periodo)) return;
    setCargando(true);
    setError('');
    api.calificaciones({ periodo, vendedorIds: fVendedores.length ? fVendedores : undefined, productoIds: fVendedores.length ? undefined : fProductos })
      .then(setDatos)
      .catch((e) => { setDatos(null); setError(e.message || 'No se pudo cargar la calificación.'); })
      .finally(() => setCargando(false));
  }, [periodo, fProductos, fVendedores]);

  // Quién falta, agrupado por líder (para mandárselo a cada uno).
  const porLider = useMemo(() => {
    const m = new Map<string, VendedorOpinion[]>();
    for (const v of datos?.faltan ?? []) m.set(v.lider ?? 'Sin líder asignado', [...(m.get(v.lider ?? 'Sin líder asignado') ?? []), v]);
    // Los que no tienen líder, al final.
    return [...m.entries()].sort(([a], [b]) => (a === 'Sin líder asignado' ? 1 : b === 'Sin líder asignado' ? -1 : a.localeCompare(b)));
  }, [datos]);

  const copiarFaltan = () => {
    const txt = porLider.map(([lider, vs]) => `${lider}:\n${vs.map((v) => `- ${v.nombre}`).join('\n')}`).join('\n\n');
    navigator.clipboard?.writeText(`Falta su calificación de la app de ${nombreMes(periodo)}:\n\n${txt}`)
      .then(() => showToast('Lista copiada: pégala en el chat de cada líder.'))
      .catch(() => showToast('No se pudo copiar.', 'error'));
  };

  const selector = (
    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#5a665f', fontWeight: 600, marginBottom: 16 }}>
      Mes
      <input type="month" value={periodo} max={toISODate(new Date()).slice(0, 7)} onChange={(e) => e.target.value && setPeriodo(e.target.value)} style={{ border: '1px solid #cfdcd3', borderRadius: 8, padding: '7px 10px', fontSize: 13, color: '#263238' }} />
    </label>
  );

  if (error) return <>{selector}<Aviso tono="error">{error}</Aviso></>;
  if (!datos) return <>{selector}<div style={{ padding: 40, textAlign: 'center', color: '#8a978f', fontSize: 13 }}>{cargando ? 'Cargando…' : ''}</div></>;

  const n = datos.respuestas.length;
  const tasa = datos.activos ? Math.round((n / datos.activos) * 100) : 0;
  const esActual = datos.periodo === datos.hoy.slice(0, 7);
  const dia = Number(datos.hoy.slice(8, 10));
  const quedan = esActual ? datos.diasDelMes - dia + 1 : 0;
  const diff = datos.promedio != null && datos.anterior.promedio != null ? Math.round((datos.promedio - datos.anterior.promedio) * 10) / 10 : null;
  const comentarios = datos.respuestas.filter((r) => r.comentario || r.audioPath);

  return (
    <div style={{ opacity: cargando ? 0.6 : 1, transition: 'opacity .15s' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>{selector}<span style={{ marginBottom: 16 }}><Ayuda texto={AYUDA_CALIFICACION} /></span></div>
      {esActual && dia < 10 && <div style={{ marginBottom: 16 }}><Aviso tono="info">La pregunta del mes empieza a salirles a los vendedores el día 10.</Aviso></div>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 14, marginBottom: 16 }}>
        <StatTile
          label="Calificación promedio" value={datos.promedio != null ? <>{datos.promedio.toFixed(1)} <span style={{ fontSize: 20, color: '#e0a100' }}>★</span></> : '—'}
          sub={diff != null ? `${diff > 0 ? '+' : ''}${diff.toFixed(1)} vs. ${nombreMes(datos.anterior.periodo)} (${datos.anterior.promedio!.toFixed(1)})` : datos.anterior.respuestas ? undefined : 'Sin datos del mes anterior'}
          tono={diff == null || diff === 0 ? 'neutro' : diff > 0 ? 'bien' : 'mal'}
        />
        <StatTile label="Contestaron" value={`${n} de ${datos.activos}`} sub={`${tasa}% de los vendedores activos`} tono={tasa >= 80 ? 'bien' : tasa < 50 && !esActual ? 'mal' : 'neutro'} />
        <StatTile label="Faltan por contestar" value={datos.faltan.length} sub={esActual ? `${quedan === 1 ? 'Queda 1 día' : `Quedan ${quedan} días`} del mes` : 'El mes ya terminó'} tono={datos.faltan.length ? 'mal' : 'bien'} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', gap: 16, marginBottom: 16, alignItems: 'start' }}>
        <Card titulo="Cómo calificaron" subtitulo={`${n} ${n === 1 ? 'respuesta' : 'respuestas'} en ${nombreMes(datos.periodo)}`}>
          {n ? <BarrasHorizontales items={[5, 4, 3, 2, 1].map((e) => ({ etiqueta: `${estrellasTxt(e)}`, valor: datos.distribucion[e - 1] }))} />
            : <div style={{ color: '#9aa39c', fontSize: 12.5 }}>Nadie ha contestado todavía.</div>}
        </Card>
        <Card
          titulo="Quién falta por contestar" subtitulo="Por líder, para recordarlo en la junta del día"
          accion={datos.faltan.length ? <button style={boton.secundario} onClick={copiarFaltan}>Copiar lista</button> : undefined}
        >
          {!datos.faltan.length ? <div style={{ color: '#1c7a4f', fontSize: 13, fontWeight: 600 }}>¡Todos contestaron! 🎉</div> : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxHeight: 360, overflowY: 'auto' }}>
              {porLider.map(([lider, vs]) => (
                <div key={lider}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#6f7d75', textTransform: 'uppercase', letterSpacing: '.5px', marginBottom: 6 }}>{lider} · {vs.length}</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {vs.map((v) => (
                      <span key={v.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: '#f4f7f5', borderRadius: 16, padding: '3px 10px 3px 3px', fontSize: 12.5, color: '#263238' }}>
                        <Avatar color={v.color} iniciales={v.iniciales} size={22} />{v.nombre}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Card titulo="Lo que nos dijeron" subtitulo={'Qué mejorarían (3 estrellas o menos) y qué es lo que más les sirve (4 o 5)'}>
        {!comentarios.length ? <div style={{ color: '#9aa39c', fontSize: 12.5 }}>Nadie dejó comentarios este mes.</div> : (
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {comentarios.map((r) => (
              <div key={r.vendedor.id} style={{ padding: '12px 0', borderTop: '1px solid #f0f3f1', display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                <div style={{ flex: '0 0 230px' }}><Vendedor v={r.vendedor} detalle={fechaHora(r.fecha)} /></div>
                <div style={{ flex: '1 1 320px', minWidth: 0 }}>
                  <div style={{ color: '#e0a100', fontSize: 15, letterSpacing: 1 }}>{estrellasTxt(r.estrellas)} <span style={{ color: '#8a978f', fontSize: 12, letterSpacing: 0 }}>{r.estrellas <= 3 ? 'Qué mejoraría' : 'Lo que más le sirve'}</span></div>
                  {r.comentario && <div style={{ fontSize: 13.5, color: '#263238', lineHeight: 1.55, marginTop: 4, whiteSpace: 'pre-wrap' }}>{r.comentario}</div>}
                  {r.audioPath && <div style={{ marginTop: 8 }}><NotaDeVoz path={r.audioPath} /></div>}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

// ——— Facilidad de tareas ———

function colorPuntaje(p: number | null): string {
  if (p == null) return '#9aa39c';
  return p >= 4 ? '#1c7a4f' : p >= 3 ? '#b07a10' : '#b23a2b';
}

function Esfuerzo() {
  const { fProductos, fVendedores, fRango, fDesde, fHasta } = useFilters();
  const [datos, setDatos] = useState<EsfuerzoResponse | null>(null);
  const [error, setError] = useState('');
  const [cargando, setCargando] = useState(false);

  useEffect(() => {
    if (fRango === 'personalizado' && (!fDesde || !fHasta)) return;
    setCargando(true);
    setError('');
    api.esfuerzo({ vendedorIds: fVendedores.length ? fVendedores : undefined, productoIds: fVendedores.length ? undefined : fProductos, desde: fDesde, hasta: fHasta })
      .then(setDatos)
      .catch((e) => { setDatos(null); setError(e.message || 'No se pudo cargar la facilidad de las tareas.'); })
      .finally(() => setCargando(false));
  }, [fProductos, fVendedores, fRango, fDesde, fHasta]);

  if (error) return <Aviso tono="error">{error}</Aviso>;
  if (!datos) return <div style={{ padding: 40, textAlign: 'center', color: '#8a978f', fontSize: 13 }}>{cargando ? 'Cargando…' : ''}</div>;
  const total = datos.tareas.reduce((s, t) => s + t.respuestas + t.conBloqueo.respuestas, 0);

  return (
    <div style={{ opacity: cargando ? 0.6 : 1, transition: 'opacity .15s' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#5a665f', marginBottom: 14 }}>
        Promedio de 1 (muy difícil) a 5 (muy fácil) de cada tarea <Ayuda texto={AYUDA_ESFUERZO} />
      </div>
      {!total ? (
        <Vacio titulo="Todavía no hay respuestas en este periodo">La pregunta sale al terminar una visita, una llamada, al llegar a un negocio con "Cómo llegar" o al ligar una solicitud: cada tarea como máximo cada 14 días por vendedor.</Vacio>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 16, marginBottom: 16, alignItems: 'start' }}>
          {datos.tareas.map((t) => <TarjetaTarea key={t.tarea} t={t} />)}
        </div>
      )}
      {datos.comentarios.length > 0 && (
        <Card titulo="Comentarios" subtitulo={'Lo que escribieron al elegir "Otro" cuando algo les costó trabajo'}>
          {datos.comentarios.map((c, i) => (
            <div key={i} style={{ padding: '10px 0', borderTop: i ? '1px solid #f0f3f1' : undefined, display: 'flex', gap: 14, flexWrap: 'wrap' }}>
              <div style={{ flex: '0 0 230px' }}><Vendedor v={c.vendedor} detalle={fechaHora(c.fecha)} /></div>
              <div style={{ flex: '1 1 300px', fontSize: 13.5, color: '#263238', lineHeight: 1.5 }}>
                <div style={{ fontSize: 12, color: '#8a978f' }}>{c.titulo} · {c.puntaje} de 5</div>
                {c.comentario}
              </div>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}

function TarjetaTarea({ t }: { t: EsfuerzoTarea }) {
  const preguntadas = t.respuestas + t.omitidas + t.conBloqueo.respuestas;
  const maxSemana = 5;
  return (
    <Card titulo={t.titulo} subtitulo={preguntadas ? `${t.respuestas + t.conBloqueo.respuestas} ${t.respuestas + t.conBloqueo.respuestas === 1 ? 'respuesta' : 'respuestas'} de ${preguntadas} veces que se preguntó` : 'Todavía no se ha preguntado'}>
      {!t.respuestas ? <div style={{ color: '#9aa39c', fontSize: 12.5 }}>Sin respuestas en este periodo.</div> : (
        <>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 16, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 34, fontWeight: 600, color: colorPuntaje(t.promedio), lineHeight: 1 }}>{t.promedio?.toFixed(1)}<span style={{ fontSize: 15, color: '#8a978f', fontWeight: 500 }}> / 5</span></div>
            <div style={{ fontSize: 12.5, color: '#5a665f' }}><b style={{ color: '#1c7a4f' }}>{t.pctFacil}%</b> fácil o muy fácil</div>
            <div style={{ fontSize: 12.5, color: '#5a665f' }}><b style={{ color: '#b23a2b' }}>{t.pctDificil}%</b> difícil o muy difícil</div>
          </div>
          {t.semanas.length > 1 && (
            <div style={{ marginTop: 14 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#6f7d75', marginBottom: 6 }}>Por semana</div>
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, height: 70 }}>
                {t.semanas.slice(-12).map((s) => (
                  <div key={s.semana} title={`Semana del ${s.semana}: ${s.promedio?.toFixed(1)} (${s.respuestas} ${s.respuestas === 1 ? 'respuesta' : 'respuestas'})`} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, height: '100%', justifyContent: 'flex-end' }}>
                    <span style={{ fontSize: 10.5, color: '#5a665f', fontVariantNumeric: 'tabular-nums' }}>{s.promedio?.toFixed(1)}</span>
                    <span style={{ width: '100%', maxWidth: 28, height: `${((s.promedio ?? 0) / maxSemana) * 44}px`, background: colorPuntaje(s.promedio), opacity: 0.8, borderRadius: '4px 4px 0 0' }} />
                    <span style={{ fontSize: 10, color: '#9aa39c' }}>{s.semana.slice(8, 10)}/{s.semana.slice(5, 7)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {t.motivos.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#6f7d75', marginBottom: 6 }}>Qué les costó trabajo</div>
              <BarrasHorizontales items={t.motivos.map((m) => ({ etiqueta: m.etiqueta, valor: m.veces }))} />
            </div>
          )}
        </>
      )}
      {t.conBloqueo.respuestas > 0 && (
        <div style={{ marginTop: 12, fontSize: 12, color: '#8a978f', lineHeight: 1.5 }}>
          Aparte: {t.conBloqueo.respuestas} {t.conBloqueo.respuestas === 1 ? 'respuesta' : 'respuestas'} de visitas que no se pudieron guardar al primer intento (promedio {t.conBloqueo.promedio?.toFixed(1)}).
        </div>
      )}
    </Card>
  );
}
