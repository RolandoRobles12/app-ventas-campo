import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { PuntoCapa } from '@aviva/ui';
import { api, type ContornoGeo, type LeadDetalle, type TerritorioDetalle, type Vendedor, type ZonaRestringida } from '../api';
import { useFilters } from '../filters';
import { useToast } from '../toast';
import { PageHeader } from '../components/FilterBar';
import { MultiSelectDropdown } from '../components/MultiSelectDropdown';
import { COLORES_LEAD, MapaTerritorio, NARANJA_RECORTE } from '../components/MapaTerritorio';
import { Aviso, Avatar, Card, Modal, StatTile, boton } from '../components/ui';
import { prodBadgeStyle } from '../badges';
import { ICONO_TERRITORIO, estadoImportacion } from './Territorios';

// Un territorio: la importación de sus negocios (por pasos, con avance), el
// mapa con todos ellos y quién los está trabajando.

const num = (n: number) => n.toLocaleString('es-MX');
const ESTRATOS: Record<number, string> = { 1: '0–5', 2: '6–10', 3: '11–30', 4: '31–50', 5: '51–100', 6: '101–250', 7: '251+' };
// Reintentos seguidos de un paso que falla antes de pedir que lo reintenten a mano.
const REINTENTOS = 3;

export function Territorio() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { vendedores, productos } = useFilters();
  const { showToast } = useToast();

  const [t, setT] = useState<TerritorioDetalle | null>(null);
  const [error, setError] = useState('');
  const [importando, setImportando] = useState(false);
  const [contornos, setContornos] = useState<Record<string, ContornoGeo>>({});
  const [puntos, setPuntos] = useState<PuntoCapa[]>([]);
  const [ids, setIds] = useState<string[]>([]);
  const [cargandoPuntos, setCargandoPuntos] = useState(false);
  const [sel, setSel] = useState<number | null>(null);
  const [lead, setLead] = useState<LeadDetalle | null>(null);
  const [zonas, setZonas] = useState<ZonaRestringida[]>([]);
  const [editando, setEditando] = useState(false);
  const [encuadrar, setEncuadrar] = useState(0);
  const [eliminar, setEliminar] = useState(false);
  const vivo = useRef(true);
  // Se vuelve a poner en true al montar: en desarrollo React monta, desmonta y vuelve a montar,
  // y si solo se apagara aquí la página se quedaría para siempre en "Cargando territorio…".
  useEffect(() => {
    vivo.current = true;
    return () => { vivo.current = false; };
  }, []);

  const cargar = () => api.territorio(id).then((x) => { if (vivo.current) setT(x); }).catch((e) => setError(e.message || 'No se pudo leer el territorio'));
  useEffect(() => { cargar(); api.zonasRestringidas().then(setZonas).catch(() => {}); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Contornos de sus municipios.
  useEffect(() => {
    if (!t) return;
    let n = 0;
    for (const m of t.municipios) {
      if (contornos[m.cvegeo]) continue;
      n++;
      api.contornoGeo(m.cvegeo).then((c) => { if (!vivo.current) return; setContornos((x) => ({ ...x, [m.cvegeo]: c })); setEncuadrar((k) => k + 1); }).catch(() => {});
    }
    if (!n) setEncuadrar((k) => k + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t?.id]);

  // Todos sus negocios para el mapa, por páginas de 5 000.
  const cargarPuntos = async () => {
    setCargandoPuntos(true);
    const ps: PuntoCapa[] = [];
    const is: string[] = [];
    try {
      let despues: string | null = null;
      do {
        const r = await api.puntosTerritorio(id, despues);
        if (!vivo.current) return;
        r.puntos.forEach(([lat, lng, v]) => ps.push({ lat, lng, tipo: v }));
        is.push(...r.ids);
        setPuntos([...ps]); setIds([...is]);
        despues = r.siguiente;
      } while (despues);
    } catch (e: any) {
      showToast(e.message || 'No se pudieron cargar los negocios del mapa', 'error');
    } finally {
      if (vivo.current) setCargandoPuntos(false);
    }
  };
  useEffect(() => { cargarPuntos(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // La importación: pasos de ~20 s hasta que termine. Si se sale de la
  // página se detiene; al volver se retoma donde quedó.
  const importar = async () => {
    if (importando) return;
    setImportando(true);
    let fallos = 0;
    try {
      for (;;) {
        if (!vivo.current) return;
        const r = await api.importarTerritorio(id);
        if (!vivo.current) return;
        setT((x) => (x ? { ...x, ...r } : x));
        if (r.importacion.estado === 'lista') { showToast(`Listo: ${num(r.total)} negocios en el territorio`); break; }
        if (r.importacion.error) {
          if (++fallos >= REINTENTOS) break;
          await new Promise((res) => setTimeout(res, 3000 * fallos));
        } else fallos = 0;
      }
    } catch (e: any) {
      showToast(e.message || 'Se detuvo la importación', 'error');
    } finally {
      if (vivo.current) { setImportando(false); cargarPuntos(); }
    }
  };
  useEffect(() => {
    if (!t || params.get('importar') !== '1') return;
    setParams({}, { replace: true });
    if (t.importacion.estado !== 'lista') importar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t?.id]);

  useEffect(() => {
    setLead(null);
    if (sel == null || !ids[sel]) return;
    api.leadTerritorio(id, ids[sel]).then((l) => { if (vivo.current) setLead(l); }).catch(() => {});
  }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps

  const contornosMapa = useMemo(() => (t?.municipios ?? []).filter((m) => contornos[m.cvegeo]).map((m) => ({ id: m.cvegeo, anillos: contornos[m.cvegeo] })), [t?.municipios, contornos]);
  const restringidas = useMemo(() => zonas.filter((z) => z.vendedorIds.some((v) => t?.vendedorIds.includes(v))).map((z) => z.puntos), [zonas, t?.vendedorIds]);

  if (error) return <div className="screen"><Aviso tono="error">{error} <Link to="/territorios">Volver a territorios</Link></Aviso></div>;
  if (!t) return <div className="screen" style={{ color: '#8a978f', fontSize: 13 }}>Cargando territorio…</div>;

  const s = estadoImportacion(t);
  const imp = t.importacion;
  const pct = t.total ? Math.round((t.visitados / t.total) * 100) : 0;
  const producto = productos.find((p) => p.id === t.productoId)?.nombre ?? '—';
  const asignados = t.vendedorIds.map((vid) => vendedores.find((v) => v.id === vid)).filter((v): v is Vendedor => !!v);
  const descartados = imp.calidad + imp.yaTrabajados + imp.enOtroTerritorio + imp.fueraDelRecorte;

  const cambiarActivo = async () => {
    try {
      const r = await api.editarTerritorio(id, { activo: !t.activo });
      setT({ ...t, ...r });
      showToast(r.activo ? 'Territorio activo: sus negocios vuelven a salirles a los vendedores' : 'Territorio en pausa: sus negocios ya no les salen a los vendedores');
    } catch (e: any) { showToast(e.message || 'No se pudo cambiar', 'error'); }
  };

  return (
    <div className="screen">
      <PageHeader
        icon={ICONO_TERRITORIO} title={t.nombre}
        subtitle={`${t.municipios.map((m) => m.nombre).join(', ')}${t.recorte ? ' (recortado)' : ''}`}
        right={
          <div style={{ display: 'flex', gap: 8 }}>
            <button style={boton.secundario} onClick={() => navigate('/territorios')}>← Territorios</button>
            {!t.eliminando && <>
              <button style={{ ...boton.secundario, opacity: importando ? 0.55 : 1 }} disabled={importando} title={importando ? 'Espera a que termine la importación' : undefined}
                onClick={() => navigate(`/territorios/${id}/editar`)}>Editar</button>
              <button style={t.activo ? boton.suave : boton.primario} onClick={cambiarActivo}>{t.activo ? 'Pausar' : 'Activar'}</button>
              <button style={{ ...boton.peligro, opacity: importando ? 0.55 : 1 }} disabled={importando} title={importando ? 'Espera a que termine la importación' : undefined}
                onClick={() => setEliminar(true)}>Eliminar</button>
            </>}
          </div>
        }
      />

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 14, fontSize: 12.5, color: '#5a665f' }}>
        <span style={prodBadgeStyle(producto)}>{producto}</span>
        <span style={{ fontSize: 12, fontWeight: 600, padding: '3px 10px', borderRadius: 20, color: s.color, background: s.fondo }}>{s.texto}</span>
        <span>· {t.giros.join(', ')}</span>
        <span>· {t.estratos.map((e) => ESTRATOS[e]).join(', ')} personas</span>
      </div>

      {t.eliminando && (
        <div style={{ marginBottom: 14 }}>
          <Aviso tono="error" accion={<button style={boton.primario} onClick={() => setEliminar(true)}>Terminar de eliminar</button>}>
            <div style={{ fontWeight: 600 }}>La eliminación de este territorio quedó a medias.</div>
            <div style={{ fontSize: 12.5 }}>Ya no les sale a los vendedores. Termina de eliminarlo para borrar los negocios que le quedan.</div>
          </Aviso>
        </div>
      )}

      {imp.estado !== 'lista' && !t.eliminando && (
        <div style={{ marginBottom: 14 }}>
          <Aviso
            tono={imp.error && !importando ? 'error' : 'info'}
            accion={!importando && (
              <button style={boton.primario} onClick={importar}>{imp.estado === 'pendiente' ? (imp.depurados != null ? 'Actualizar negocios' : 'Importar negocios') : imp.error ? 'Reintentar' : 'Continuar importación'}</button>
            )}
          >
            <div style={{ fontWeight: 600 }}>
              {importando
                ? (imp.depurar ? 'Quitando los negocios sin visitar que ya no entran… no cierres esta página.' : 'Importando negocios del DENUE… no cierres esta página.')
                : imp.depurados != null && imp.estado === 'pendiente' ? 'Cambiaste el territorio: falta actualizar sus negocios.'
                  : imp.estado === 'pendiente' ? 'Aún no se traen sus negocios.' : imp.error ? 'La importación se detuvo.' : 'La importación quedó a medias.'}
            </div>
            {imp.error && !importando && <div style={{ fontSize: 12.5 }}>{imp.error}. Lo avanzado se guardó: al reintentar sigue donde se quedó.</div>}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8 }}>
              <span style={{ flex: 1, maxWidth: 420, height: 8, borderRadius: 4, background: 'rgba(255,255,255,.7)', overflow: 'hidden' }}>
                <span style={{ display: 'block', height: '100%', width: `${s.pct ?? 0}%`, background: '#2a6fdb', transition: 'width .4s' }} />
              </span>
              <span style={{ fontSize: 12.5, fontVariantNumeric: 'tabular-nums' }}>{s.pct ?? 0}% · {num(imp.creados)} negocios agregados{imp.depurados ? ` · ${num(imp.depurados)} quitados por el cambio` : ''}</span>
            </div>
          </Aviso>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12, marginBottom: 14 }}>
        <StatTile label="Negocios en el territorio" value={num(t.total)}
          sub={imp.recibidos ? `${num(descartados)} quitados de ${num(imp.recibidos)} del DENUE` : undefined}
          ayuda={`Se quitan al importar:\n• ${num(imp.calidad)} cadenas, franquicias, giros que no aplican o sin ubicación\n• ${num(imp.yaTrabajados)} que ya trabaja algún vendedor\n• ${num(imp.enOtroTerritorio)} que ya están en otro territorio${t.recorte ? `\n• ${num(imp.fueraDelRecorte)} fuera del recorte` : ''}`} />
        <StatTile label="Visitados" value={num(t.visitados)} sub={`${pct}% del territorio`} tono={pct > 0 ? 'bien' : 'neutro'} />
        <StatTile label="Por visitar" value={num(Math.max(0, t.total - t.visitados))} sub={t.activo ? 'Les salen a sus vendedores por cercanía' : 'En pausa: no les salen'} tono={t.activo ? 'neutro' : 'mal'} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 340px', gap: 14, alignItems: 'start' }}>
        <div style={{ position: 'relative' }}>
          <MapaTerritorio
            contornos={contornosMapa} recorte={t.recorte} puntos={puntos} colores={COLORES_LEAD} onPunto={setSel} seleccion={sel}
            restringidas={restringidas} encuadrarToken={encuadrar} alto={560}
          />
          <div style={{ position: 'absolute', left: 12, bottom: 12, background: '#fff', borderRadius: 9, padding: '8px 12px', boxShadow: '0 2px 8px rgba(0,0,0,.12)', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: '#3a4a41' }}>
            <Leyenda color={COLORES_LEAD[0]} texto="Por visitar" />
            <Leyenda color={COLORES_LEAD[1]} texto="Visitado" />
            {t.recorte && <Leyenda color={NARANJA_RECORTE} texto="Recorte" cuadro />}
            {restringidas.length > 0 && <Leyenda color="#c62828" texto="Donde no pueden ir" cuadro />}
            <span style={{ color: '#8a978f' }}>{cargandoPuntos ? `Cargando… ${num(puntos.length)}` : 'Los números son grupos: clic para acercar'}</span>
          </div>
          {lead && sel != null && (
            <div style={{ position: 'absolute', right: 12, top: 12, width: 300, background: '#fff', borderRadius: 12, boxShadow: '0 6px 20px rgba(0,0,0,.18)', padding: '14px 16px', fontSize: 13 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <b style={{ color: '#263238' }}>{lead.nombre}</b>
                <button onClick={() => setSel(null)} aria-label="Cerrar" style={{ background: 'none', border: 'none', fontSize: 18, lineHeight: 1, color: '#8a978f', cursor: 'pointer' }}>×</button>
              </div>
              <div style={{ color: '#5a665f', marginTop: 4, lineHeight: 1.45 }}>{lead.direccion}</div>
              <div style={{ color: '#8a978f', fontSize: 12, marginTop: 6 }}>{lead.claseActividad || lead.giro} · {lead.estrato}</div>
              {lead.telefono && <div style={{ marginTop: 6 }}>Tel. {lead.telefono}</div>}
              <div style={{ marginTop: 8, fontWeight: 600, color: lead.estado === 'visitado' ? '#5a665f' : '#1c7a4f' }}>
                {lead.estado === 'visitado'
                  ? `Visitado${lead.vendedorNombre ? ` por ${lead.vendedorNombre}` : ''}${lead.visitadoEn ? ` el ${new Date(lead.visitadoEn).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })}` : ''}`
                  : 'Por visitar'}
              </div>
            </div>
          )}
        </div>

        <Card titulo="Vendedores" subtitulo="Comparten la lista; el que visita un negocio se lo queda." padding="16px 16px 8px"
          accion={<button style={{ ...boton.suave, padding: '6px 10px' }} onClick={() => setEditando(true)}>Cambiar</button>}>
          {asignados.length === 0 && <Aviso tono="alerta">Nadie trabaja este territorio todavía.</Aviso>}
          {asignados.map((v) => {
            const visitados = t.porVendedor.find((p) => p.vendedorId === v.id)?.visitados ?? 0;
            return (
              <div key={v.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderBottom: '1px solid #f2f5f2', fontSize: 13 }}>
                <Avatar color={v.color} iniciales={v.iniciales} size={30} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, color: '#263238', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{v.nombre}</div>
                  <div style={{ fontSize: 11.5, color: '#8a978f' }}>
                    {v.metas ? `Meta: ${v.metas.prospectos} prospectos + ${v.metas.externos} nuevos al día` : <Link to="/territorios">Sin metas: fíjalas</Link>}
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{num(visitados)}</div>
                  <div style={{ fontSize: 11, color: '#9aa39c' }}>visitados</div>
                </div>
              </div>
            );
          })}
        </Card>
      </div>

      {eliminar && <EliminarTerritorio t={t} onClose={() => setEliminar(false)} onEliminado={() => { showToast('Territorio eliminado'); navigate('/territorios'); }} />}
      {editando && <EditarTerritorio t={t} onClose={() => setEditando(false)} onGuardado={(r) => { setT({ ...t, ...r }); setEditando(false); cargar(); }} />}
    </div>
  );
}

function EditarTerritorio({ t, onClose, onGuardado }: { t: TerritorioDetalle; onClose: () => void; onGuardado: (r: Partial<TerritorioDetalle>) => void }) {
  const { vendedores } = useFilters();
  const { showToast } = useToast();
  const [nombre, setNombre] = useState(t.nombre);
  const [vendedorIds, setVendedorIds] = useState(t.vendedorIds);
  const [guardando, setGuardando] = useState(false);
  const opciones = vendedores.filter((v) => (v.estado !== 'Baja' && v.productoId === t.productoId) || t.vendedorIds.includes(v.id));
  const guardar = async () => {
    if (!nombre.trim()) return showToast('Ponle nombre al territorio.', 'error');
    setGuardando(true);
    try {
      onGuardado(await api.editarTerritorio(t.id, { nombre: nombre.trim(), vendedorIds }));
      showToast('Territorio guardado');
    } catch (e: any) {
      showToast(e.message || 'No se pudo guardar', 'error');
      setGuardando(false);
    }
  };
  const quitados = t.vendedorIds.filter((x) => !vendedorIds.includes(x)).length;
  return (
    <Modal
      titulo="Vendedores y nombre" subtitulo="Para cambiar municipios, giros o recorte usa Editar, arriba." onClose={onClose}
      pie={<>
        <button style={boton.secundario} onClick={onClose}>Cancelar</button>
        <button style={{ ...boton.primario, opacity: guardando ? 0.6 : 1 }} disabled={guardando} onClick={guardar}>{guardando ? 'Guardando…' : 'Guardar'}</button>
      </>}
    >
      <label style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: '#3a4a41', marginBottom: 6 }}>Nombre</label>
      <input value={nombre} onChange={(e) => setNombre(e.target.value)} maxLength={80} style={{ width: '100%', boxSizing: 'border-box', border: '1px solid #d6e0d9', borderRadius: 8, padding: '8px 11px', fontSize: 13.5 }} />
      <label style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: '#3a4a41', margin: '14px 0 6px' }}>Vendedores</label>
      <MultiSelectDropdown label="Vendedores" placeholder="Elige vendedores" options={opciones.map((v) => ({ value: v.id, label: v.nombre }))} selected={vendedorIds} onChange={setVendedorIds} />
      {quitados > 0 && <div style={{ fontSize: 12.5, color: '#94500f', marginTop: 8 }}>A quien quites ya no le saldrán estos negocios. Lo que ya visitó sigue siendo suyo.</div>}
    </Modal>
  );
}

// Eliminar: pide confirmación y luego borra por pasos (un territorio puede
// tener decenas de miles de negocios). Si se interrumpe, el territorio queda
// marcado y desde su página se termina.
function EliminarTerritorio({ t, onClose, onEliminado }: { t: TerritorioDetalle; onClose: () => void; onEliminado: () => void }) {
  const { showToast } = useToast();
  const [corriendo, setCorriendo] = useState(false);
  const [quedan, setQuedan] = useState<number | null>(null);
  const abierto = useRef(true);
  useEffect(() => {
    abierto.current = true;
    return () => { abierto.current = false; };
  }, []);
  const vendedoresCon = t.vendedorIds.length;

  const eliminar = async () => {
    setCorriendo(true);
    let fallos = 0;
    while (abierto.current) {
      try {
        const r = await api.eliminarTerritorio(t.id);
        if (r.eliminado) { onEliminado(); return; }
        setQuedan(r.quedan);
        fallos = 0;
      } catch (e: any) {
        if (++fallos >= REINTENTOS) {
          showToast(`${e.message || 'No se pudo eliminar'}. Lo avanzado se guardó: vuelve a intentarlo.`, 'error');
          if (abierto.current) setCorriendo(false);
          return;
        }
        await new Promise((res) => setTimeout(res, 2000 * fallos));
      }
    }
  };

  return (
    <Modal
      titulo={`¿Eliminar «${t.nombre}»?`} onClose={corriendo ? () => {} : onClose}
      pie={corriendo ? undefined : <>
        <button style={boton.secundario} onClick={onClose}>Cancelar</button>
        <button style={{ ...boton.primario, background: '#a8322a' }} onClick={eliminar}>{t.eliminando ? 'Terminar de eliminar' : 'Eliminar territorio'}</button>
      </>}
    >
      {corriendo ? (
        <div style={{ fontSize: 13.5, color: '#3a4a41', lineHeight: 1.6 }}>
          <div style={{ fontWeight: 600 }}>Eliminando… no cierres esta página.</div>
          <div style={{ color: '#6f7d75' }}>{quedan == null ? 'Quitando sus negocios.' : `Quedan ${num(quedan)} negocios por borrar.`}</div>
        </div>
      ) : (
        <div style={{ fontSize: 13.5, color: '#3a4a41', lineHeight: 1.6 }}>
          <div>No se puede deshacer:</div>
          <div>• Se borran sus {num(t.total)} negocios; los {num(Math.max(0, t.total - t.visitados))} sin visitar ya no les saldrán a nadie.</div>
          {vendedoresCon > 0 && <div>• {vendedoresCon === 1 ? 'Su vendedor deja de tenerlo; si no tiene otro territorio, se queda sin negocios cerca.' : `Sus ${vendedoresCon} vendedores dejan de tenerlo; quien no tenga otro territorio se queda sin negocios cerca.`}</div>}
          <div style={{ color: '#6f7d75' }}>• Se conservan las visitas y los {num(t.visitados)} negocios ya visitados: siguen en la lista de quien los visitó.</div>
          <div style={{ color: '#6f7d75', marginTop: 6 }}>Si solo quieres que deje de salirles por un tiempo, mejor usa <b>Pausar</b>.</div>
        </div>
      )}
    </Modal>
  );
}

function Leyenda({ color, texto, cuadro }: { color: string; texto: string; cuadro?: boolean }) {
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
      <span style={{ width: 10, height: 10, borderRadius: cuadro ? 2 : '50%', background: color, border: '1px solid #fff' }} />{texto}
    </span>
  );
}
