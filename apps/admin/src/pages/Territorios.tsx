import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type MetasVendedor, type Territorio, type Vendedor } from '../api';
import { useFilters } from '../filters';
import { useToast } from '../toast';
import { FilterBar, PageHeader } from '../components/FilterBar';
import { Aviso, Avatar, Card, boton } from '../components/ui';
import { prodBadgeStyle } from '../badges';

// Territorios: listas grandes de negocios (municipios completos) que
// comparten los vendedores asignados. Ya no hay ruta por día: cada vendedor
// ve los negocios más cercanos a donde está, y el primero que visita uno se
// lo queda. Aquí también se fijan las metas diarias de cada vendedor.

export const ICONO_TERRITORIO = (
  <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="#157347" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 3 3 6v15l6-3 6 3 6-3V3l-6 3-6-3z" /><path d="M9 3v15M15 6v15" />
  </svg>
);

const num = (n: number) => n.toLocaleString('es-MX');

// El nombre que antes se ponía solo («Tehuacán y 4 más»): conviene cambiarlo.
export const nombreAutomatico = (nombre: string) => /^.+ y \d+ más$/.test(nombre.trim());

export function resumenMunicipios(t: Pick<Territorio, 'municipios' | 'recorte'>): string {
  const [a, ...resto] = t.municipios.map((m) => m.nombre);
  return `${a ?? '—'}${resto.length ? ` +${resto.length}` : ''}${t.recorte ? ' · recortado' : ''}`;
}

// El estado de la importación en palabras, con su color.
export function estadoImportacion(t: Territorio): { texto: string; color: string; fondo: string; pct: number | null } {
  const i = t.importacion;
  const pct = i.tareas ? Math.round((i.tarea / i.tareas) * 100) : 0;
  if (t.eliminando) return { texto: 'Eliminándose', color: '#a8322a', fondo: '#fbe3e0', pct: null };
  if (!t.activo) {
    const falta = t.importacion.estado === 'lista' ? '' : t.importacion.estado === 'pendiente' && !t.total ? ' · sin importar' : ' · importación a medias';
    return { texto: `Pausado${falta}`, color: falta ? '#94500f' : '#5a665f', fondo: falta ? '#fdecdb' : '#eef2ee', pct: null };
  }
  if (i.estado === 'lista') return { texto: 'Activo', color: '#1c7a4f', fondo: '#dcf1e5', pct: null };
  if (i.error) return { texto: 'Importación detenida', color: '#a8322a', fondo: '#fbe3e0', pct };
  if (i.depurar) return { texto: 'Actualizando', color: '#1d4f8f', fondo: '#e2ecfb', pct: 0 };
  if (i.estado === 'pendiente') return { texto: i.depurados != null ? 'Por actualizar' : 'Sin importar', color: '#94500f', fondo: '#fdecdb', pct };
  return { texto: `Importando ${pct}%`, color: '#1d4f8f', fondo: '#e2ecfb', pct };
}

export function Territorios() {
  const { vendedores, productos, fProductos, fVendedores, reload } = useFilters();
  const navigate = useNavigate();
  const [territorios, setTerritorios] = useState<Territorio[] | null>(null);
  const [error, setError] = useState('');
  const [busqueda, setBusqueda] = useState('');

  useEffect(() => {
    api.territorios().then(setTerritorios).catch((e) => setError(e.message || 'No se pudieron leer los territorios'));
  }, []);

  const nombreProducto = (id: string) => productos.find((p) => p.id === id)?.nombre ?? '—';
  const visibles = (territorios ?? [])
    .filter((t) => !fProductos.length || fProductos.includes(t.productoId))
    .filter((t) => !fVendedores.length || t.vendedorIds.some((id) => fVendedores.includes(id)))
    .filter((t) => !busqueda.trim() || `${t.nombre} ${t.municipios.map((m) => m.nombre).join(' ')}`.toLowerCase().includes(busqueda.trim().toLowerCase()));

  return (
    <div className="screen">
      <PageHeader
        icon={ICONO_TERRITORIO} title="Territorios"
        subtitle="Negocios del DENUE por municipio que comparten tus vendedores, y sus metas diarias"
        right={<button style={boton.primario} onClick={() => navigate('/territorios/nuevo')}>+ Nuevo territorio</button>}
      />
      <FilterBar sinFechas />

      {error && <div style={{ marginBottom: 12 }}><Aviso tono="error">{error}</Aviso></div>}

      <Card
        titulo="Territorios" padding={0} paddingEncabezado="16px 18px 0"
        subtitulo="Cada vendedor ve primero los negocios más cercanos a donde está. El primero que visita uno se lo queda y ya no les sale a los demás."
        accion={
          <input
            value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="Buscar territorio o municipio"
            style={{ border: '1px solid #d6e0d9', borderRadius: 8, padding: '8px 11px', fontSize: 13, width: 240, marginTop: 14, marginRight: 18 }}
          />
        }
      >
        <div style={{ display: 'grid', gridTemplateColumns: GRID_T, gap: 12, padding: '10px 18px', fontSize: 12, fontWeight: 600, color: '#6f7d75', borderBottom: '1px solid #eef2ee', borderTop: '1px solid #eef2ee' }}>
          <div>Territorio</div><div>Producto</div><div style={{ textAlign: 'right' }}>Negocios</div><div>Visitados</div><div>Vendedores</div><div>Estado</div>
        </div>
        {territorios == null && !error && <div style={{ padding: 26, textAlign: 'center', color: '#8a978f', fontSize: 13 }}>Cargando territorios…</div>}
        {territorios != null && visibles.length === 0 && (
          <div style={{ padding: 30, textAlign: 'center', color: '#6f7d75', fontSize: 13.5 }}>
            {territorios.length === 0
              ? <>Aún no hay territorios. <Link to="/territorios/nuevo" style={{ fontWeight: 600 }}>Crea el primero</Link>: eliges municipios y giros, y se traen todos sus negocios del DENUE.</>
              : 'Ningún territorio con estos filtros.'}
          </div>
        )}
        {visibles.map((t) => {
          const s = estadoImportacion(t);
          const pct = t.total ? Math.round((t.visitados / t.total) * 100) : 0;
          const asignados = t.vendedorIds.map((id) => vendedores.find((v) => v.id === id)).filter((v): v is Vendedor => !!v);
          return (
            <Link key={t.id} to={`/territorios/${t.id}`} className="rowh" style={{ display: 'grid', gridTemplateColumns: GRID_T, gap: 12, alignItems: 'center', padding: '12px 18px', borderBottom: '1px solid #f2f5f2', fontSize: 13, color: 'inherit', textDecoration: 'none' }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, color: '#263238' }}>
                  {t.nombre}
                  {nombreAutomatico(t.nombre) && <span title="Es el nombre automático: edítalo para ponerle uno propio" style={{ marginLeft: 6, fontSize: 10.5, fontWeight: 700, color: '#94500f', background: '#fdecdb', borderRadius: 999, padding: '1px 7px' }}>Ponle nombre</span>}
                </div>
                <div style={{ fontSize: 12, color: '#8a978f', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{resumenMunicipios(t)} · {t.giros.length} {t.giros.length === 1 ? 'giro' : 'giros'}</div>
              </div>
              <div><span style={prodBadgeStyle(nombreProducto(t.productoId))}>{nombreProducto(t.productoId)}</span></div>
              <div style={{ textAlign: 'right', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{num(t.total)}</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ width: 70, height: 7, borderRadius: 4, background: '#edf1ee', overflow: 'hidden' }}>
                  <span style={{ display: 'block', height: '100%', width: `${pct}%`, background: '#22a36c' }} />
                </span>
                <span style={{ fontVariantNumeric: 'tabular-nums', color: '#3a4a41' }}>{num(t.visitados)} <span style={{ color: '#9aa39c' }}>({pct}%)</span></span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center' }}>
                {asignados.slice(0, 5).map((v, i) => (
                  <span key={v.id} title={v.nombre} style={{ marginLeft: i ? -7 : 0, border: '2px solid #fff', borderRadius: '50%', display: 'inline-flex' }}><Avatar color={v.color} iniciales={v.iniciales} size={26} /></span>
                ))}
                {asignados.length > 5 && <span style={{ marginLeft: 6, fontSize: 12, color: '#6f7d75' }}>+{asignados.length - 5}</span>}
                {asignados.length === 0 && <span style={{ fontSize: 12, color: '#a8322a' }}>Sin vendedores</span>}
              </div>
              <div><span style={{ fontSize: 12, fontWeight: 600, padding: '4px 10px', borderRadius: 20, color: s.color, background: s.fondo, whiteSpace: 'nowrap' }}>{s.texto}</span></div>
            </Link>
          );
        })}
      </Card>

      <MetasEquipo territorios={territorios ?? []} onGuardado={reload} />
    </div>
  );
}

const GRID_T = 'minmax(220px, 2fr) 120px 90px 170px 150px 160px';
const GRID_M = 'minmax(200px, 1.6fr) minmax(160px, 1.4fr) 130px 130px 90px 150px';

// Metas diarias de cada vendedor activo: prospectos de su territorio y
// negocios nuevos que encuentra él. Solo cuentan en sus días de trabajo.
function MetasEquipo({ territorios, onGuardado }: { territorios: Territorio[]; onGuardado: () => void }) {
  const { vendedores, fProductos, fVendedores } = useFilters();
  const { showToast } = useToast();
  const [cambios, setCambios] = useState<Record<string, MetasVendedor>>({});
  const [guardando, setGuardando] = useState<string | null>(null);

  const activos = useMemo(() => vendedores
    .filter((v) => v.estado !== 'Baja')
    .filter((v) => (!fProductos.length || fProductos.includes(v.productoId)) && (!fVendedores.length || fVendedores.includes(v.id)))
    .sort((a, b) => a.nombre.localeCompare(b.nombre)), [vendedores, fProductos, fVendedores]);
  const territoriosDe = (id: string) => territorios.filter((t) => t.activo && t.vendedorIds.includes(id));
  const sinTerritorio = activos.filter((v) => territorios.length > 0 && territoriosDe(v.id).length === 0);
  const sinMetas = activos.filter((v) => !v.metas);

  const valor = (v: Vendedor): MetasVendedor => cambios[v.id] ?? v.metas ?? { prospectos: 0, externos: 0 };
  const cambiar = (v: Vendedor, campo: keyof MetasVendedor, texto: string) => {
    const n = Math.max(0, Math.min(200, Math.round(Number(texto) || 0)));
    setCambios((c) => ({ ...c, [v.id]: { ...valor(v), [campo]: n } }));
  };
  const guardar = async (v: Vendedor) => {
    const m = cambios[v.id];
    if (!m) return;
    setGuardando(v.id);
    try {
      await api.guardarMetas(v.id, m);
      setCambios((c) => { const { [v.id]: _, ...resto } = c; return resto; });
      showToast(`Metas de ${v.nombre.split(' ')[0]} guardadas`);
      onGuardado();
    } catch (e: any) {
      showToast(e.message || 'No se pudieron guardar las metas', 'error');
    } finally {
      setGuardando(null);
    }
  };

  return (
    <Card
      titulo="Metas diarias por vendedor" padding={0} paddingEncabezado="16px 18px 0" style={{ marginTop: 16 }}
      subtitulo="Prospectos: negocios de su territorio que debe visitar al día. Negocios nuevos: los que encuentra él en la calle (externos). Cuentan solo en sus días de trabajo."
    >
      {(sinTerritorio.length > 0 || sinMetas.length > 0) && (
        <div style={{ padding: '0 18px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {sinTerritorio.length > 0 && (
            <Aviso tono="alerta">
              <b>{sinTerritorio.length === 1 ? '1 vendedor no tiene' : `${sinTerritorio.length} vendedores no tienen`} territorio</b>: no les sale ningún prospecto cerca. {sinTerritorio.slice(0, 4).map((v) => v.nombre.split(' ')[0]).join(', ')}{sinTerritorio.length > 4 ? '…' : ''}
            </Aviso>
          )}
          {sinMetas.length > 0 && <Aviso tono="info">{sinMetas.length === 1 ? '1 vendedor aún no tiene' : `${sinMetas.length} vendedores aún no tienen`} metas: escríbelas abajo y guarda.</Aviso>}
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: GRID_M, gap: 12, padding: '10px 18px', fontSize: 12, fontWeight: 600, color: '#6f7d75', borderBottom: '1px solid #eef2ee', borderTop: '1px solid #eef2ee' }}>
        <div>Vendedor</div><div>Territorio</div><div>Prospectos / día</div><div>Negocios nuevos / día</div><div /><div />
      </div>
      {activos.length === 0 && <div style={{ padding: 26, textAlign: 'center', color: '#9aa39c', fontSize: 13 }}>Ningún vendedor activo en este filtro.</div>}
      {activos.map((v) => {
        const m = valor(v);
        const sucio = !!cambios[v.id];
        const ts = territoriosDe(v.id);
        return (
          <div key={v.id} className="rowh" style={{ display: 'grid', gridTemplateColumns: GRID_M, gap: 12, alignItems: 'center', padding: '10px 18px', borderBottom: '1px solid #f2f5f2', fontSize: 13 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
              <Avatar color={v.color} iniciales={v.iniciales} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, color: '#263238' }}>{v.nombre}{v.prueba && <span style={{ marginLeft: 6, fontSize: 10.5, fontWeight: 700, color: '#7b1da3', background: '#f3e6f9', borderRadius: 999, padding: '1px 7px' }}>Prueba</span>}</div>
                <span style={prodBadgeStyle(v.producto)}>{v.producto}</span>
              </div>
            </div>
            <div style={{ minWidth: 0, color: '#5a665f', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {ts.length ? ts.map((t, i) => <span key={t.id}>{i ? ', ' : ''}<Link to={`/territorios/${t.id}`}>{t.nombre}</Link></span>) : <span style={{ color: '#a8322a' }}>Sin territorio</span>}
            </div>
            <input
              type="number" min={0} max={200} value={m.prospectos} aria-label={`Meta de prospectos de ${v.nombre}`}
              onChange={(e) => cambiar(v, 'prospectos', e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') guardar(v); }}
              style={{ width: 90, border: '1px solid #d6e0d9', borderRadius: 8, padding: '7px 9px', fontSize: 13.5, fontVariantNumeric: 'tabular-nums' }}
            />
            <input
              type="number" min={0} max={200} value={m.externos} aria-label={`Meta de negocios nuevos de ${v.nombre}`}
              onChange={(e) => cambiar(v, 'externos', e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') guardar(v); }}
              style={{ width: 90, border: '1px solid #d6e0d9', borderRadius: 8, padding: '7px 9px', fontSize: 13.5, fontVariantNumeric: 'tabular-nums' }}
            />
            <div>
              {sucio && (
                <button style={{ ...boton.primario, padding: '7px 12px', opacity: guardando === v.id ? 0.6 : 1 }} disabled={guardando === v.id} onClick={() => guardar(v)}>
                  {guardando === v.id ? 'Guardando…' : 'Guardar'}
                </button>
              )}
            </div>
            <div style={{ textAlign: 'right' }}>
              <Link to={`/zonas/${v.id}`} style={{ fontSize: 12.5, fontWeight: 600 }} title="Zonas donde este vendedor no puede visitar ni prospectar">Donde no puede ir →</Link>
            </div>
          </div>
        );
      })}
    </Card>
  );
}
