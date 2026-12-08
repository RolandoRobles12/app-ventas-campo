import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, type EstadoRuta, type Vendedor } from '../api';
import { useFilters } from '../filters';
import { useToast } from '../toast';
import { FilterBar, PageHeader } from '../components/FilterBar';
import { Aviso, Avatar, Card, Modal, boton } from '../components/ui';
import { prodBadgeStyle } from '../badges';
import { etiquetaDia, siguienteDiaDeTrabajo, sumarDias, toISODate } from '../lib/dateRanges';
import { etiquetaZonas } from '../lib/zonas';

type Filtro = 'todos' | 'sin_ruta' | 'por_vencer' | 'con_ruta';

const DURACION = ['', '1 semana', '2 semanas', '3 semanas', '1 mes'];
// Negocios que su ruta trae por día (el resto de la meta los encuentra él).
const deRutaPorDia = (v: Vendedor) => (v.rutaConfig ? v.rutaConfig.visitasPorDia - (v.rutaConfig.propiosPorDia || 0) : 10);
// Lo mismo que usa el servidor al repartir atrasadas: la mitad de su meta diaria.
const topeAtrasadas = (v: Vendedor) => Math.max(1, Math.ceil(deRutaPorDia(v) / 2));

// Desde qué día agrega "Renovar": el día de trabajo siguiente a lo que ya
// tiene planeado (u hoy, si ya no le queda nada). Igual que el servidor.
function inicioRenovacion(v: Vendedor, e: EstadoRuta | undefined): string {
  const hoy = toISODate(new Date());
  const desde = e?.hasta && e.hasta >= hoy ? sumarDias(e.hasta, 1) : hoy;
  return siguienteDiaDeTrabajo(desde, v.rutaConfig?.dias ?? [1, 2, 3, 4, 5, 6]);
}

// Situación de la ruta de cada vendedor, en palabras.
function situacion(e: EstadoRuta | undefined): { filtro: Exclude<Filtro, 'todos'>; texto: string; color: string; fondo: string } {
  if (!e || e.pendientes === 0) return { filtro: 'sin_ruta', texto: 'Sin ruta', color: '#a8322a', fondo: '#fbe3e0' };
  if (e.hasta == null) return { filtro: 'con_ruta', texto: `${e.pendientes} sin fecha`, color: '#5a665f', fondo: '#eef2ee' };
  if (e.diasRestantes != null && e.diasRestantes <= 2) {
    return { filtro: 'por_vencer', texto: e.diasRestantes < 0 ? 'Vencida' : `Hasta ${etiquetaDia(e.hasta).toLowerCase()}`, color: '#94500f', fondo: '#fdecdb' };
  }
  return { filtro: 'con_ruta', texto: `Hasta ${etiquetaDia(e.hasta).toLowerCase()}`, color: '#1c7a4f', fondo: '#dcf1e5' };
}

export function Rutas() {
  const { vendedores, fProductos, fVendedores } = useFilters();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const filtro = (params.get('filtro') as Filtro) || 'todos';
  const [estado, setEstado] = useState<Map<string, EstadoRuta>>(new Map());
  const [cargado, setCargado] = useState(false);
  const [errorEstado, setErrorEstado] = useState('');
  const [status, setStatus] = useState<{ denue: boolean; googleMaps: boolean } | null>(null);
  const [busqueda, setBusqueda] = useState('');
  const [seleccion, setSeleccion] = useState<Set<string>>(new Set());
  const [renovando, setRenovando] = useState<{ hechos: number; total: number } | null>(null);
  const [confirmarRenovar, setConfirmarRenovar] = useState<string[] | null>(null);
  const [erroresRenovar, setErroresRenovar] = useState<string[]>([]);
  const [repartir, setRepartir] = useState<Vendedor | null>(null);
  const [repartiendo, setRepartiendo] = useState(false);

  const cargar = () => {
    api.rutasEstado()
      .then((r) => { setEstado(new Map(r.items.map((i) => [i.vendedorId, i]))); setErrorEstado(''); })
      .catch((err) => setErrorEstado(err.message || 'No se pudo leer el estado de las rutas'))
      .finally(() => setCargado(true));
  };
  useEffect(cargar, []);
  useEffect(() => { api.rutasStatus().then(setStatus).catch(() => {}); }, []);

  const activos = useMemo(() => vendedores
    .filter((v) => v.estado !== 'Baja')
    .filter((v) => (!fProductos.length || fProductos.includes(v.productoId)) && (!fVendedores.length || fVendedores.includes(v.id))), [vendedores, fProductos, fVendedores]);

  const conteo = useMemo(() => {
    const c = { todos: activos.length, sin_ruta: 0, por_vencer: 0, con_ruta: 0 };
    activos.forEach((v) => { c[situacion(estado.get(v.id)).filtro]++; });
    return c;
  }, [activos, estado]);

  const visibles = activos
    .filter((v) => filtro === 'todos' || situacion(estado.get(v.id)).filtro === filtro)
    .filter((v) => v.nombre.toLowerCase().includes(busqueda.toLowerCase()) || (v.zona ?? '').toLowerCase().includes(busqueda.toLowerCase()));

  const renovables = [...seleccion].filter((id) => vendedores.find((v) => v.id === id)?.rutaConfig);

  const renovar = async (ids: string[]) => {
    setConfirmarRenovar(null);
    setErroresRenovar([]);
    setRenovando({ hechos: 0, total: ids.length });
    const errores: string[] = [];
    let creados = 0;
    // Uno por uno (no en paralelo): cada renovación consulta el DENUE, que se
    // satura si se le piden muchas zonas a la vez.
    for (const [i, id] of ids.entries()) {
      try {
        creados += (await api.renovarRuta(id)).creados;
      } catch (err: any) {
        errores.push(`${vendedores.find((v) => v.id === id)?.nombre}: ${err.message}`);
      }
      setRenovando({ hechos: i + 1, total: ids.length });
    }
    setRenovando(null);
    setSeleccion(new Set());
    cargar();
    setErroresRenovar(errores);
    if (errores.length) showToast(`${ids.length - errores.length} rutas renovadas; ${errores.length} con problema (detalle arriba de la tabla)`, 'error');
    else showToast(`${ids.length === 1 ? 'Ruta renovada' : `${ids.length} rutas renovadas`} · ${creados} negocios nuevos`);
  };

  const repartirAtrasadas = async () => {
    if (!repartir) return;
    setRepartiendo(true);
    try {
      const r = await api.redistribuirAtrasadas(repartir.id);
      showToast(r.movidas
        ? `${r.movidas} visitas atrasadas de ${repartir.nombre} repartidas${r.desde ? ` del ${etiquetaDia(r.desde, false)} al ${etiquetaDia(r.hasta!, false)}` : ''}`
        : `${repartir.nombre} ya no tiene visitas atrasadas`);
      setRepartir(null);
      cargar();
    } catch (err: any) {
      showToast(err.message || 'No se pudieron repartir las visitas atrasadas', 'error');
    } finally {
      setRepartiendo(false);
    }
  };

  const toggle = (id: string) => setSeleccion((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });

  const FILTROS: { k: Filtro; label: string }[] = [
    { k: 'todos', label: 'Todos' }, { k: 'sin_ruta', label: 'Sin ruta' }, { k: 'por_vencer', label: 'Se acaba pronto' }, { k: 'con_ruta', label: 'Con ruta' },
  ];

  return (
    <div className="screen">
      <PageHeader
        icon={<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="#157347" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="6" cy="19" r="3" /><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15" /><circle cx="18" cy="5" r="3" /></svg>}
        title="Rutas" subtitle="Elige zona, giros y ritmo; la ruta se arma sola, día por día, con negocios reales del DENUE"
      />
      <FilterBar sinFechas />

      {errorEstado && (
        <div style={{ marginBottom: 14 }}><Aviso tono="error">No se pudo leer hasta cuándo tiene ruta cada vendedor ({errorEstado}). Si acabas de desplegar, revisa que los índices de Firestore ya estén creados.</Aviso></div>
      )}
      {status && !status.denue && (
        <div style={{ marginBottom: 14 }}><Aviso tono="alerta">El DENUE no está configurado en el servidor (<b>DENUE_TOKEN</b>): no se pueden generar rutas nuevas hasta configurarlo.</Aviso></div>
      )}

      <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap', alignItems: 'center' }}>
        {FILTROS.map((f) => {
          const activo = filtro === f.k;
          return (
            <button
              key={f.k}
              onClick={() => setParams(f.k === 'todos' ? {} : { filtro: f.k })}
              style={{
                border: `1.5px solid ${activo ? '#157347' : '#dbe3dd'}`, background: activo ? '#157347' : '#fff', color: activo ? '#fff' : '#3a4a41',
                borderRadius: 20, padding: '7px 14px', fontSize: 13, fontWeight: 600, cursor: 'pointer',
              }}
            >
              {f.label} <span style={{ opacity: 0.75 }}>· {conteo[f.k]}</span>
            </button>
          );
        })}
        <span style={{ flex: 1 }} />
        <input
          value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="Buscar vendedor o zona…"
          style={{ border: '1px solid #d9e1db', borderRadius: 8, padding: '9px 12px', fontSize: 13.5, width: 240, background: '#fff' }}
        />
      </div>

      {seleccion.size > 0 && (
        <div style={{ position: 'sticky', top: 0, zIndex: 10, marginBottom: 12, display: 'flex', alignItems: 'center', gap: 12, background: '#0f5132', color: '#fff', borderRadius: 10, padding: '10px 14px' }}>
          <span style={{ fontSize: 13.5, fontWeight: 600 }}>{seleccion.size} seleccionados</span>
          {renovables.length < seleccion.size && (
            <span style={{ fontSize: 12.5, color: '#cfe6d8' }}>· {seleccion.size - renovables.length} sin zona configurada (plánealos primero)</span>
          )}
          <span style={{ flex: 1 }} />
          <button style={{ ...boton.suave, background: 'rgba(255,255,255,.14)', color: '#fff' }} onClick={() => setSeleccion(new Set())}>Quitar selección</button>
          <button
            style={{ ...boton.primario, background: '#fff', color: '#0f5132', opacity: renovando || !renovables.length ? 0.6 : 1 }}
            disabled={!!renovando || !renovables.length}
            onClick={() => setConfirmarRenovar(renovables)}
          >
            {renovando ? `Renovando ${renovando.hechos}/${renovando.total}…` : `Renovar ${renovables.length} ${renovables.length === 1 ? 'ruta' : 'rutas'}`}
          </button>
        </div>
      )}

      {erroresRenovar.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <Aviso tono="error" accion={<button style={boton.suave} onClick={() => setErroresRenovar([])}>Cerrar</button>}>
            <b>{erroresRenovar.length === 1 ? 'Una ruta no se pudo renovar:' : `${erroresRenovar.length} rutas no se pudieron renovar:`}</b>
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{erroresRenovar.map((e) => <li key={e}>{e}</li>)}</ul>
          </Aviso>
        </div>
      )}

      <Card padding={0}>
        <div style={{ display: 'grid', gridTemplateColumns: GRID, gap: 12, padding: '12px 18px', fontSize: 12, fontWeight: 600, color: '#6f7d75', borderBottom: '1px solid #eef2ee', alignItems: 'center' }}>
          <input
            type="checkbox" aria-label="Seleccionar todos"
            checked={visibles.length > 0 && visibles.every((v) => seleccion.has(v.id))}
            onChange={(e) => setSeleccion(e.target.checked ? new Set(visibles.map((v) => v.id)) : new Set())}
            style={{ accentColor: '#157347', width: 15, height: 15 }}
          />
          <div>Vendedor</div><div>Zona de su ruta</div><div style={{ textAlign: 'right' }}>Hoy</div><div style={{ textAlign: 'right' }}>Pendientes</div><div>Ruta</div><div />
        </div>
        {!cargado && <div style={{ padding: 26, textAlign: 'center', color: '#8a978f', fontSize: 13 }}>Cargando rutas…</div>}
        {cargado && visibles.length === 0 && <div style={{ padding: 26, textAlign: 'center', color: '#9aa39c', fontSize: 13 }}>Ningún vendedor en este filtro.</div>}
        {cargado && visibles.map((v) => {
          const e = estado.get(v.id);
          const s = situacion(e);
          return (
            <div key={v.id} className="rowh" style={{ display: 'grid', gridTemplateColumns: GRID, gap: 12, alignItems: 'center', padding: '11px 18px', borderBottom: '1px solid #f2f5f2', fontSize: 13 }}>
              <input type="checkbox" checked={seleccion.has(v.id)} onChange={() => toggle(v.id)} aria-label={`Seleccionar a ${v.nombre}`} style={{ accentColor: '#157347', width: 15, height: 15 }} />
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <Avatar color={v.color} iniciales={v.iniciales} />
                <div style={{ minWidth: 0 }}>
                  <Link to={`/rutas/${v.id}`} style={{ fontWeight: 600, color: '#263238' }}>{v.nombre}</Link>
                  {v.prueba && <span style={{ marginLeft: 6, fontSize: 10.5, fontWeight: 700, color: '#7b1da3', background: '#f3e6f9', borderRadius: 999, padding: '1px 7px' }}>Prueba</span>}
                  <div><span style={prodBadgeStyle(v.producto)}>{v.producto}</span></div>
                </div>
              </div>
              <div style={{ color: '#5a665f', minWidth: 0 }}>
                <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{etiquetaZonas(v.rutaConfig) || v.zona || '—'}</div>
                {v.rutaConfig && (
                  <div style={{ fontSize: 11.5, color: '#9aa39c' }}>
                    {v.rutaConfig.visitasPorDia} visitas/día{v.rutaConfig.propiosPorDia ? ` (${v.rutaConfig.propiosPorDia} nuevos)` : ''} · {v.rutaConfig.giros.length} giros
                  </div>
                )}
              </div>
              <div style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{e?.hoy ?? 0}</div>
              <div style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                <b>{e?.pendientes ?? 0}</b>
                {e?.atrasadas ? (
                  <div style={{ fontSize: 11.5, color: '#a8322a' }}>
                    {e.atrasadas} atrasadas
                    <button
                      onClick={() => setRepartir(v)} title="Repartirlas en sus próximos días de trabajo"
                      style={{ display: 'block', marginLeft: 'auto', background: 'none', border: 'none', padding: 0, color: '#157347', fontWeight: 700, fontSize: 11.5, cursor: 'pointer' }}
                    >Repartir</button>
                  </div>
                ) : null}
              </div>
              <div><span style={{ fontSize: 12, fontWeight: 600, padding: '4px 10px', borderRadius: 20, color: s.color, background: s.fondo, whiteSpace: 'nowrap' }}>{s.texto}</span></div>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                {v.rutaConfig && (
                  <button style={boton.suave} disabled={!!renovando} onClick={() => setConfirmarRenovar([v.id])} title="Agrega el siguiente periodo con la misma zona, giros y ritmo">Renovar</button>
                )}
                <button style={boton.secundario} onClick={() => navigate(`/rutas/${v.id}`)}>{v.rutaConfig ? 'Ajustar' : 'Planear'}</button>
              </div>
            </div>
          );
        })}
      </Card>

      {confirmarRenovar && (() => {
        const lista = confirmarRenovar.map((id) => vendedores.find((v) => v.id === id)).filter((v): v is Vendedor => !!v?.rutaConfig);
        return (
          <Modal
            titulo={lista.length === 1 ? `Renovar la ruta de ${lista[0].nombre}` : `Renovar ${lista.length} rutas`}
            subtitulo="Se agrega el siguiente periodo con la misma zona, giros y ritmo, y se publica sin vista previa."
            onClose={() => setConfirmarRenovar(null)}
            pie={<>
              <button style={boton.secundario} onClick={() => setConfirmarRenovar(null)}>Cancelar</button>
              <button style={boton.primario} onClick={() => renovar(lista.map((v) => v.id))}>{lista.length === 1 ? 'Renovar ruta' : `Renovar ${lista.length} rutas`}</button>
            </>}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, color: '#3a4a41' }}>
              {lista.slice(0, 8).map((v) => (
                <div key={v.id} style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
                  <b style={{ flex: 'none' }}>{v.nombre}</b>
                  <span style={{ color: '#6f7d75' }}>
                    desde el {etiquetaDia(inicioRenovacion(v, estado.get(v.id)), false)} · {DURACION[v.rutaConfig!.semanas]} · {deRutaPorDia(v)} negocios por día
                  </span>
                </div>
              ))}
              {lista.length > 8 && <div style={{ color: '#6f7d75' }}>y {lista.length - 8} más.</div>}
              <div style={{ marginTop: 6, fontSize: 12.5, color: '#8a978f' }}>{lista.length === 1 ? 'Lo que ya tiene' : 'Lo que ya tienen'} pendiente no se toca. Para cambiar zona, giros o ritmo usa "Ajustar".</div>
            </div>
          </Modal>
        );
      })()}

      {repartir && (() => {
        const n = estado.get(repartir.id)?.atrasadas ?? 0;
        const tope = topeAtrasadas(repartir);
        return (
          <Modal
            titulo={`Repartir ${n} visitas atrasadas de ${repartir.nombre}`} onClose={() => !repartiendo && setRepartir(null)}
            pie={<>
              <button style={boton.secundario} onClick={() => setRepartir(null)} disabled={repartiendo}>Cancelar</button>
              <button style={{ ...boton.primario, opacity: repartiendo ? 0.6 : 1 }} onClick={repartirAtrasadas} disabled={repartiendo}>{repartiendo ? 'Repartiendo…' : 'Repartir'}</button>
            </>}
          >
            <div style={{ fontSize: 13.5, color: '#3a4a41', lineHeight: 1.55 }}>
              Hoy se le juntan en su lista sin límite. Al repartirlas:
              <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                <li>Pasan a sus próximos días de trabajo, a partir de mañana (≈ {Math.ceil(n / tope)} {Math.ceil(n / tope) === 1 ? 'día' : 'días'}).</li>
                <li>Cada día recibe como máximo <b>{tope} extra</b> (la mitad de lo que trae su ruta por día).</li>
                <li>Cada una va al día cuyas paradas le quedan más cerca, en el lugar del recorrido que menos lo alarga.</li>
              </ul>
            </div>
          </Modal>
        );
      })()}
    </div>
  );
}

const GRID = '20px minmax(200px, 1.6fr) minmax(160px, 1.4fr) 50px 90px 150px 190px';
