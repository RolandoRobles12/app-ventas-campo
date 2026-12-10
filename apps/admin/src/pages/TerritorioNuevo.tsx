import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, type ConteoTerritorio, type ContornoGeo, type ContornoMunicipioGeo, type EstadoGeo, type MunicipioGeo, type MunicipioRef, type OpcionesTerritorio, type TerritorioDetalle, type ZonaPunto } from '../api';
import { useFilters } from '../filters';
import { useToast } from '../toast';
import { PageHeader } from '../components/FilterBar';
import { MultiSelectDropdown } from '../components/MultiSelectDropdown';
import { MapaTerritorio, NARANJA_RECORTE, VERDE_TERRITORIO, type MunicipioMapa, type VistaMapa } from '../components/MapaTerritorio';
import { Aviso, boton } from '../components/ui';
import { ICONO_TERRITORIO, nombreAutomatico } from './Territorios';

// Crear un territorio: municipios completos (catálogo de INEGI) y giros. Se
// busca el primer municipio por nombre, en todo el país, y los de alrededor se
// agregan con un clic en el mapa, aunque sean de otro estado. El tamaño no se
// elige: siempre micronegocios y pequeños (0 a 10 personas). Antes de crearlo
// se ve cuántos negocios tiene según el DENUE (Cuantificar), por municipio y
// por giro, para ajustar sin esperar.
// Al crearlo se van a su página, donde se importan por pasos.
//
// El mismo formulario edita uno que ya existe (menos el producto): si cambia
// la región o los giros, al guardar se quitan los
// negocios sin visitar que ya no entran y se traen los nuevos.

const MAX_MUNICIPIOS = 30;
// Desde qué zoom el mapa pide los municipios de lo que se ve (más lejos serían
// demasiados), y a lo más cuántos cuadros de 1° por vista.
const ZOOM_MUNICIPIOS = 9;
const MAX_CUADROS_VISTA = 12;
// Alrededor de cada municipio elegido se cargan sus vecinos (en grados).
const MARGEN_VECINOS = 0.15;
const num = (n: number) => n.toLocaleString('es-MX');
const sinAcentos = (t: string) => t.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').trim();

// Los cuadros de 1° (por su esquina suroeste) que toca un recuadro.
function cuadrosDe(oeste: number, sur: number, este: number, norte: number): string[] {
  const out: string[] = [];
  for (let x = Math.floor(oeste); x <= Math.floor(este); x++) for (let y = Math.floor(sur); y <= Math.floor(norte); y++) out.push(`${x},${y}`);
  return out;
}

export function TerritorioNuevo() {
  return <FormularioTerritorio />;
}

export function TerritorioEditar() {
  const { id = '' } = useParams();
  const [t, setT] = useState<TerritorioDetalle | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let vigente = true;
    api.territorio(id).then((x) => { if (vigente) setT(x); }).catch((e) => { if (vigente) setError(e.message || 'No se pudo leer el territorio'); });
    return () => { vigente = false; };
  }, [id]);
  if (error) return <div className="screen"><Aviso tono="error">{error} <Link to="/territorios">Volver a territorios</Link></Aviso></div>;
  if (!t) return <div className="screen" style={{ color: '#8a978f', fontSize: 13 }}>Cargando territorio…</div>;
  if (t.eliminando) return <div className="screen"><Aviso tono="error">Este territorio se está eliminando: ya no se puede editar. <Link to={`/territorios/${t.id}`}>Ver territorio</Link></Aviso></div>;
  return <FormularioTerritorio inicial={t} />;
}

const mismos = <T,>(a: T[], b: T[]) => a.length === b.length && a.every((x) => b.includes(x));

function FormularioTerritorio({ inicial }: { inicial?: TerritorioDetalle }) {
  const { productos, vendedores, fProductos } = useFilters();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const editando = !!inicial;

  const [opciones, setOpciones] = useState<OpcionesTerritorio | null>(null);
  const [estados, setEstados] = useState<EstadoGeo[]>([]);
  const [nombre, setNombre] = useState(inicial?.nombre ?? '');
  const [productoId, setProductoId] = useState(inicial?.productoId ?? '');
  const [catalogo, setCatalogo] = useState<MunicipioGeo[]>([]);
  const [cargandoMun, setCargandoMun] = useState(true);
  const [alrededor, setAlrededor] = useState<Record<string, ContornoMunicipioGeo>>({});
  const [cuadrosCargando, setCuadrosCargando] = useState(0);
  const [vista, setVista] = useState<VistaMapa | null>(null);
  const [buscarMun, setBuscarMun] = useState('');
  const [elegidos, setElegidos] = useState<MunicipioRef[]>(inicial?.municipios ?? []);
  const [contornos, setContornos] = useState<Record<string, ContornoGeo>>({});
  const [recorte, setRecorte] = useState<ZonaPunto[] | null>(inicial?.recorte ?? null);
  const [dibujando, setDibujando] = useState(false);
  const [giros, setGiros] = useState<string[]>(inicial?.giros ?? []);
  const [vendedorIds, setVendedorIds] = useState<string[]>(inicial?.vendedorIds ?? []);
  const [conteo, setConteo] = useState<ConteoTerritorio | null>(null);
  const [contando, setContando] = useState(false);
  const [errorConteo, setErrorConteo] = useState('');
  const [creando, setCreando] = useState(false);
  const [encuadrar, setEncuadrar] = useState(0);

  useEffect(() => {
    api.opcionesTerritorio().then(setOpciones).catch((e) => showToast(e.message || 'No se pudieron leer las opciones', 'error'));
    api.estadosGeo().then(setEstados).catch(() => showToast('No se pudo leer el catálogo de estados de INEGI', 'error'));
    api.municipiosPaisGeo().then(setCatalogo).catch(() => showToast('No se pudo leer el catálogo de municipios de INEGI', 'error')).finally(() => setCargandoMun(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // El tamaño no se elige: los que el servidor busca (0 a 5 y 6 a 10 personas).
  const estratos = useMemo(() => opciones?.estratos.map((e) => e.valor) ?? inicial?.estratos ?? [], [opciones, inicial]);
  const abrev = useMemo(() => Object.fromEntries(estados.map((e) => [e.cve, e.abrev])), [estados]);
  const estadoDe = (cvegeo: string) => abrev[cvegeo.slice(0, 2)] ?? '';

  // Producto inicial: el del filtro, si hay uno solo.
  useEffect(() => {
    if (!productoId && productos.length) setProductoId(fProductos.length === 1 ? fProductos[0] : productos[0].id);
  }, [productos, fProductos, productoId]);

  // Giros iniciales: los del producto que el DENUE sabe buscar.
  const producto = productos.find((p) => p.id === productoId);
  const girosDisponibles = useMemo(() => opciones?.giros.map((g) => g.giro) ?? [], [opciones]);
  useEffect(() => {
    if (!opciones || editando) return;
    const delProducto = (producto?.giros ?? []).filter((g) => girosDisponibles.includes(g));
    setGiros(delProducto.length ? delProducto : girosDisponibles);
    setVendedorIds([]);
  }, [productoId, opciones]); // eslint-disable-line react-hooks/exhaustive-deps

  // Contorno de cada municipio elegido (se piden una vez). El mapa se encuadra
  // cuando llega uno elegido de la lista (o al abrir para editar), no con los
  // que se eligen con clic en el mapa: ahí ya se está viendo.
  const pedidos = useRef(new Set<string>());
  const encuadrarAlLlegar = useRef(new Set<string>((inicial?.municipios ?? []).map((m) => m.cvegeo)));
  useEffect(() => {
    for (const m of elegidos) {
      if (pedidos.current.has(m.cvegeo)) continue;
      pedidos.current.add(m.cvegeo);
      api.contornoGeo(m.cvegeo).then((c) => {
        setContornos((x) => ({ ...x, [m.cvegeo]: c }));
        if (encuadrarAlLlegar.current.delete(m.cvegeo)) setEncuadrar((n) => n + 1);
      }).catch(() => {});
    }
  }, [elegidos]);

  // Los municipios de alrededor, para elegirlos con un clic (de cualquier
  // estado): los que tocan los elegidos y, de cerca, todo lo que se ve. Se
  // piden por cuadros de 1°, cada uno una sola vez.
  const cuadrosPedidos = useRef(new Set<string>());
  useEffect(() => {
    if (!elegidos.length) return;
    const quiero = new Set<string>();
    for (const m of elegidos) {
      const c = contornos[m.cvegeo];
      if (!c) continue;
      let [o, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const a of c) for (const [lng, lat] of a) { o = Math.min(o, lng); s = Math.min(s, lat); e = Math.max(e, lng); n = Math.max(n, lat); }
      cuadrosDe(o - MARGEN_VECINOS, s - MARGEN_VECINOS, e + MARGEN_VECINOS, n + MARGEN_VECINOS).forEach((k) => quiero.add(k));
    }
    if (vista && vista.zoom >= ZOOM_MUNICIPIOS) {
      const enVista = cuadrosDe(vista.oeste, vista.sur, vista.este, vista.norte);
      if (enVista.length <= MAX_CUADROS_VISTA) enVista.forEach((k) => quiero.add(k));
    }
    for (const k of quiero) {
      if (cuadrosPedidos.current.has(k)) continue;
      cuadrosPedidos.current.add(k);
      const [lng, lat] = k.split(',').map(Number);
      setCuadrosCargando((n) => n + 1);
      api.cuadroGeo(lng, lat)
        .then((lista) => setAlrededor((x) => {
          const y = { ...x };
          for (const m of lista) if (!y[m.cvegeo]) y[m.cvegeo] = m;
          return y;
        }))
        .catch(() => { cuadrosPedidos.current.delete(k); })
        .finally(() => setCuadrosCargando((n) => n - 1));
    }
  }, [elegidos, contornos, vista]);

  // Conteo del DENUE, solo cuando se deja de mover la selección.
  useEffect(() => {
    setConteo(null);
    setErrorConteo('');
    if (!elegidos.length || !giros.length || !estratos.length || opciones?.denue === false) return;
    const t = setTimeout(() => {
      setContando(true);
      api.contarTerritorio({ municipios: elegidos, giros, estratos })
        .then(setConteo).catch((e) => setErrorConteo(e.message || 'No se pudo contar'))
        .finally(() => setContando(false));
    }, 700);
    return () => clearTimeout(t);
  }, [elegidos, giros, estratos, opciones?.denue]);

  const toggleMunicipio = (m: MunicipioRef) => {
    setElegidos((l) => {
      if (l.some((x) => x.cvegeo === m.cvegeo)) return l.filter((x) => x.cvegeo !== m.cvegeo);
      if (l.length >= MAX_MUNICIPIOS) { showToast(`Un territorio puede tener hasta ${MAX_MUNICIPIOS} municipios.`, 'error'); return l; }
      return [...l, { cvegeo: m.cvegeo, nombre: m.nombre }];
    });
  };
  // Búsqueda en todo el país: primero los que empiezan con lo escrito y los
  // más poblados (hay muchos homónimos: «Juárez», «Guadalupe»…).
  const q = sinAcentos(buscarMun);
  const filtrados = useMemo(() => {
    if (q.length < 2) return [];
    return catalogo.map((m) => ({ m, n: sinAcentos(m.nombre) })).filter((x) => x.n.includes(q))
      .sort((a, b) => Number(b.n.startsWith(q)) - Number(a.n.startsWith(q)) || b.m.poblacion - a.m.poblacion)
      .slice(0, 40).map((x) => x.m);
  }, [catalogo, q]);
  const elegirDeLista = (m: MunicipioGeo) => {
    if (!elegidos.some((x) => x.cvegeo === m.cvegeo)) encuadrarAlLlegar.current.add(m.cvegeo);
    toggleMunicipio(m);
  };
  const delProducto = vendedores.filter((v) => (v.estado !== 'Baja' && v.productoId === productoId) || inicial?.vendedorIds.includes(v.id));

  // Qué cambia en la búsqueda al editar (para avisar antes de guardar).
  const recorteFinal = recorte && recorte.length >= 3 ? recorte : null;
  const cambios = useMemo(() => {
    if (!inicial) return null;
    const antes = inicial.municipios.map((m) => m.cvegeo);
    const ahora = elegidos.map((m) => m.cvegeo);
    const sinMunicipios = inicial.municipios.filter((m) => !ahora.includes(m.cvegeo)).map((m) => m.nombre);
    const sinGiros = inicial.giros.filter((g) => !giros.includes(g));
    const sinEstratos = inicial.estratos.filter((e) => !estratos.includes(e));
    const recorteCambia = JSON.stringify(inicial.recorte ?? null) !== JSON.stringify(recorteFinal);
    const reduce = sinMunicipios.length > 0 || sinGiros.length > 0 || sinEstratos.length > 0 || (recorteCambia && recorteFinal != null);
    const amplia = ahora.some((c) => !antes.includes(c)) || giros.some((g) => !inicial.giros.includes(g))
      || estratos.some((e) => !inicial.estratos.includes(e)) || (recorteCambia && inicial.recorte != null);
    return { sinMunicipios, sinGiros, sinEstratos, recorteCambia, reduce, amplia, busqueda: !mismos(antes, ahora) || !mismos(inicial.giros, giros) || !mismos(inicial.estratos, estratos) || recorteCambia };
  }, [inicial, elegidos, giros, estratos, recorteFinal]);

  const recorteIncompleto = !!recorte && recorte.length < 3;
  const faltan = [
    !productoId && 'el producto',
    !elegidos.length && 'al menos un municipio',
    !giros.length && 'al menos un giro',
    !nombre.trim() && 'el nombre del territorio',
    recorteIncompleto && 'terminar el recorte (3 esquinas o más) o quitarlo',
  ].filter(Boolean) as string[];

  const crear = async () => {
    if (faltan.length) return showToast(`Falta ${faltan.join(', ')}.`, 'error');
    if (inicial && cambios?.reduce && !confirm('Se quitarán los negocios sin visitar que ya no entren en el territorio (los visitados se quedan). ¿Guardar los cambios?')) return;
    setCreando(true);
    try {
      if (inicial) {
        const r = await api.editarTerritorio(inicial.id, {
          nombre: nombre.trim(), vendedorIds,
          ...(cambios?.busqueda ? { municipios: elegidos, recorte: recorteFinal, giros, estratos } : {}),
        });
        showToast(r.reimportar ? 'Cambios guardados: actualizando sus negocios…' : 'Cambios guardados');
        navigate(`/territorios/${inicial.id}${r.reimportar ? '?importar=1' : ''}`);
        return;
      }
      const t = await api.crearTerritorio({ nombre: nombre.trim(), productoId, municipios: elegidos, recorte: recorteFinal, giros, estratos, vendedorIds });
      navigate(`/territorios/${t.id}?importar=1`);
    } catch (e: any) {
      showToast(e.message || (inicial ? 'No se pudieron guardar los cambios' : 'No se pudo crear el territorio'), 'error');
      setCreando(false);
    }
  };

  const variosEstados = new Set(elegidos.map((m) => m.cvegeo.slice(0, 2))).size > 1;
  const seleccionables = useMemo<MunicipioMapa[]>(
    () => Object.values(alrededor).map((m) => ({ id: m.cvegeo, nombre: m.nombre, detalle: abrev[m.cvegeo.slice(0, 2)], anillos: m.anillos })),
    [alrededor, abrev],
  );
  const avisoMapa = !elegidos.length ? 'Busca un municipio a la izquierda para empezar'
    : cuadrosCargando > 0 ? 'Cargando municipios de alrededor…'
      : vista && vista.zoom < ZOOM_MUNICIPIOS ? 'Acércate para elegir más municipios con un clic' : undefined;
  const elegidosIds = useMemo(() => elegidos.map((m) => m.cvegeo), [elegidos]);
  const contornosMapa = useMemo(() => elegidos.filter((m) => contornos[m.cvegeo]).map((m) => ({ id: m.cvegeo, anillos: contornos[m.cvegeo] })), [elegidos, contornos]);

  return (
    <div className="screen">
      <PageHeader
        icon={ICONO_TERRITORIO} title={inicial ? `Editar: ${inicial.nombre}` : 'Nuevo territorio'}
        subtitle={inicial ? 'Cambia sus municipios, giros, recorte, vendedores o nombre' : 'Elige municipios completos y qué negocios traer del DENUE'}
        right={inicial && <button style={boton.secundario} onClick={() => navigate(`/territorios/${inicial.id}`)}>Cancelar</button>}
      />
      {opciones?.denue === false && <div style={{ marginBottom: 12 }}><Aviso tono="error">El DENUE no está configurado en el servidor (falta <code>DENUE_TOKEN</code>): no se pueden contar ni importar negocios.</Aviso></div>}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(340px, 410px) 1fr', gap: 16, alignItems: 'start' }}>
        <aside style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Seccion n={1} titulo="Región">
            <label style={etiqueta}>Nombre del territorio</label>
            <input value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="Ej. Tehuacán sur, Sierra Negra, Corredor 150" style={input} maxLength={80} />
            <div style={{ fontSize: 12, color: nombreAutomatico(nombre) ? '#94500f' : '#8a978f', marginTop: 4, marginBottom: 12 }}>
              {nombreAutomatico(nombre)
                ? 'Este nombre es el automático («municipio y N más»): ponle uno que el equipo reconozca.'
                : 'Un nombre que el equipo reconozca; los municipios ya se ven aparte.'}
            </div>
            <label style={etiqueta}>Municipios <span style={{ fontWeight: 400, color: '#8a978f' }}>({elegidos.length} de hasta {MAX_MUNICIPIOS})</span></label>
            <div style={{ fontSize: 12, color: '#8a978f', marginBottom: 8 }}>
              {elegidos.length
                ? 'Agrega los de alrededor con un clic en el mapa, aunque sean de otro estado; otro clic lo quita.'
                : 'Busca el primero por nombre; después los de alrededor se eligen con un clic en el mapa.'}
            </div>
            {elegidos.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                {elegidos.map((m) => {
                  const c = conteo?.porMunicipio.find((x) => x.cvegeo === m.cvegeo);
                  return (
                    <button key={m.cvegeo} onClick={() => setElegidos((l) => l.filter((x) => x.cvegeo !== m.cvegeo))} title="Quitar"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, border: '1px solid #bfe6cf', background: '#ecf8f0', color: '#14623b', borderRadius: 999, padding: '4px 10px', fontSize: 12.5, fontWeight: 600, cursor: 'pointer' }}>
                      {m.nombre}
                      {variosEstados && <span style={{ fontWeight: 400, color: '#3a7a57' }}>{estadoDe(m.cvegeo)}</span>}
                      {c ? <span style={{ fontWeight: 400, color: '#3a7a57' }}>{num(c.total)}</span> : null} ×
                    </button>
                  );
                })}
              </div>
            )}
            <input value={buscarMun} onChange={(e) => setBuscarMun(e.target.value)} placeholder={elegidos.length ? 'Buscar otro municipio' : 'Buscar municipio (ej. Tehuacán)'} style={input} />
            {q.length >= 2 && (
              <div style={{ maxHeight: 220, overflowY: 'auto', border: '1px solid #e3eae5', borderRadius: 8, marginTop: 6 }}>
                {cargandoMun && <div style={{ padding: 10, fontSize: 12.5, color: '#8a978f' }}>Cargando municipios…</div>}
                {!cargandoMun && filtrados.map((m) => {
                  const sel = elegidos.some((x) => x.cvegeo === m.cvegeo);
                  return (
                    <label key={m.cvegeo} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', fontSize: 13, cursor: 'pointer', background: sel ? '#f3faf6' : undefined, borderBottom: '1px solid #f2f5f2' }}>
                      <input type="checkbox" checked={sel} onChange={() => elegirDeLista(m)} style={{ accentColor: '#157347' }} />
                      <span style={{ flex: 1 }}>{m.nombre}<span style={{ color: '#8a978f' }}>, {estadoDe(m.cvegeo)}</span></span>
                      <span style={{ fontSize: 11.5, color: '#9aa39c' }}>{m.poblacion ? `${num(m.poblacion)} hab.` : ''}</span>
                    </label>
                  );
                })}
                {!cargandoMun && !filtrados.length && <div style={{ padding: 10, fontSize: 12.5, color: '#8a978f' }}>Ningún municipio con ese nombre.</div>}
              </div>
            )}
            {elegidos.length > 0 && (
              <div style={{ marginTop: 10, fontSize: 12.5, color: '#5a665f', lineHeight: 1.5 }}>
                {!recorte && !dibujando && (
                  <>¿Solo una parte? <button style={enlace} onClick={() => { setRecorte([]); setDibujando(true); }}>Recortar con un contorno</button> (opcional).</>
                )}
                {(recorte || dibujando) && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ width: 10, height: 10, borderRadius: 2, background: NARANJA_RECORTE }} />
                    {dibujando ? <span>Haz clic en el mapa para marcar las esquinas ({recorte?.length ?? 0}).</span> : <span>Recorte de {recorte?.length} esquinas: solo se traen los negocios de adentro.</span>}
                    {dibujando && (recorte?.length ?? 0) >= 3 && <button style={enlace} onClick={() => setDibujando(false)}>Listo</button>}
                    {!dibujando && <button style={enlace} onClick={() => setDibujando(true)}>Editar</button>}
                    {dibujando && (recorte?.length ?? 0) > 0 && <button style={enlace} onClick={() => setRecorte((r) => (r ? r.slice(0, -1) : r))}>Deshacer esquina</button>}
                    <button style={{ ...enlace, color: '#a8322a' }} onClick={() => { setRecorte(null); setDibujando(false); }}>Quitar recorte</button>
                  </div>
                )}
              </div>
            )}
          </Seccion>

          <Seccion n={2} titulo="Qué negocios">
            <label style={etiqueta}>Giros</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {opciones?.giros.map(({ giro }) => {
                const sel = giros.includes(giro);
                const c = conteo?.porGiro.find((x) => x.giro === giro);
                return (
                  <button key={giro} onClick={() => setGiros((l) => (sel ? l.filter((x) => x !== giro) : [...l, giro]))} style={chip(sel)}>
                    {giro}{sel && c ? <span style={{ fontWeight: 400, opacity: 0.8 }}> · {num(c.total)}</span> : null}
                  </button>
                );
              })}
            </div>
            <div style={{ fontSize: 12, color: '#8a978f', marginTop: 8 }}>
              Solo negocios de {opciones?.estratos.map((e) => e.etiqueta.replace(' personas', '')).join(' y ') || '0 a 10'} personas: los más grandes casi nunca son clientes.
            </div>
          </Seccion>

          <Seccion n={3} titulo="Quién lo trabaja">
            <label style={etiqueta}>Producto</label>
            <select className="fsel" value={productoId} onChange={(e) => setProductoId(e.target.value)} style={{ width: '100%' }} disabled={editando}
              title={editando ? 'El producto no se cambia: para otro producto crea otro territorio' : undefined}>
              {productos.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
            </select>
            <label style={{ ...etiqueta, marginTop: 12 }}>Vendedores</label>
            <MultiSelectDropdown
              label="Vendedores" placeholder={delProducto.length ? 'Elige vendedores' : 'Ese producto no tiene vendedores activos'}
              options={delProducto.map((v) => ({ value: v.id, label: v.nombre }))} selected={vendedorIds} onChange={setVendedorIds}
            />
            <div style={{ fontSize: 12, color: '#8a978f', marginTop: 6 }}>Comparten la lista: a cada uno le salen primero los más cercanos, y el que visita un negocio se lo queda. Puedes cambiarlos después.</div>
          </Seccion>

          <div style={{ background: '#fff', border: '1px solid #e3eae5', borderRadius: 12, padding: '14px 16px' }}>
            <div style={{ fontSize: 12.5, color: '#6f7d75' }}>Negocios en el DENUE</div>
            <div style={{ fontSize: 28, fontWeight: 600, color: '#1f2a24', fontVariantNumeric: 'tabular-nums' }}>
              {contando ? 'Contando…' : conteo ? num(conteo.total) : '—'}
            </div>
            {errorConteo && <div style={{ fontSize: 12.5, color: '#a8322a' }}>{errorConteo}</div>}
            {cambios?.busqueda && <CambiosBusqueda cambios={cambios} />}
            {inicial && !cambios?.busqueda && (
              <div style={{ fontSize: 12, color: '#8a978f', lineHeight: 1.5, marginTop: 4 }}>
                Hoy tiene {num(inicial.total)} negocios. Si solo cambias el nombre o los vendedores, sus negocios no cambian.
              </div>
            )}
            {!inicial && <div style={{ fontSize: 12, color: '#8a978f', lineHeight: 1.5, marginTop: 4 }}>
              Se traerán menos: al importar se quitan cadenas y franquicias, los que ya trabaja algún vendedor, los que ya están en otro territorio{recorte ? ', los que quedan fuera del recorte' : ''} y los que no tienen ubicación.
            </div>}
            <button style={{ ...boton.primario, width: '100%', marginTop: 12, opacity: faltan.length || creando ? 0.55 : 1 }} disabled={creando} onClick={crear}
              title={faltan.length ? `Falta ${faltan.join(', ')}` : undefined}>
              {creando ? (inicial ? 'Guardando…' : 'Creando…') : inicial ? (cambios?.busqueda ? 'Guardar y actualizar negocios' : 'Guardar cambios') : 'Crear territorio e importar negocios'}
            </button>
            {faltan.length > 0 && <div style={{ fontSize: 12, color: '#94500f', marginTop: 6 }}>Falta {faltan.join(', ')}.</div>}
          </div>
        </aside>

        <div style={{ position: 'sticky', top: 12 }}>
          <MapaTerritorio
            contornos={contornosMapa} recorte={recorte} dibujando={dibujando} onRecorte={setRecorte}
            encuadrarToken={encuadrar} alto="calc(100vh - 150px)"
            seleccionables={seleccionables} elegidos={elegidosIds} onElegir={(m) => toggleMunicipio({ cvegeo: m.id, nombre: m.nombre })}
            onVista={setVista} aviso={avisoMapa}
          />
          <div style={{ marginTop: 8, display: 'flex', gap: 16, fontSize: 12, color: '#5a665f' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span style={{ width: 12, height: 3, background: VERDE_TERRITORIO }} />Municipios elegidos</span>
            {seleccionables.length > 0 && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span style={{ width: 12, height: 1, background: '#5f6f66' }} />Municipios de alrededor (clic para agregar)</span>}
            {recorte && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span style={{ width: 12, height: 3, background: NARANJA_RECORTE }} />Recorte</span>}

          </div>
        </div>
      </div>
    </div>
  );
}

function CambiosBusqueda({ cambios }: { cambios: { sinMunicipios: string[]; sinGiros: string[]; sinEstratos: number[]; recorteCambia: boolean; reduce: boolean; amplia: boolean } }) {
  const quitar = [
    cambios.sinMunicipios.length > 0 && `de ${cambios.sinMunicipios.join(', ')}`,
    cambios.sinGiros.length > 0 && `de ${cambios.sinGiros.join(', ')}`,
    cambios.sinEstratos.length > 0 && 'de más de 10 personas',
    cambios.recorteCambia && 'que queden fuera del recorte',
  ].filter(Boolean) as string[];
  return (
    <div style={{ fontSize: 12.5, color: '#3a4a41', lineHeight: 1.5, marginTop: 8, background: '#f6f8f6', borderRadius: 8, padding: '8px 10px' }}>
      <div style={{ fontWeight: 600, marginBottom: 2 }}>Al guardar:</div>
      {cambios.reduce && quitar.length > 0 && <div>• Se quitan los negocios sin visitar {quitar.join(', ')}.</div>}
      {cambios.amplia && <div>• Se traen del DENUE los negocios que ahora entran (los que ya tiene no se repiten).</div>}
      <div style={{ color: '#6f7d75' }}>• Los ya visitados se quedan, con quien los visitó.</div>
    </div>
  );
}

function Seccion({ n, titulo, children }: { n: number; titulo: string; children: ReactNode }) {
  return (
    <section style={{ background: '#fff', border: '1px solid #e3eae5', borderRadius: 12, padding: '14px 16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <span style={{ width: 22, height: 22, borderRadius: '50%', background: '#157347', color: '#fff', fontSize: 12, fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>{n}</span>
        <span style={{ fontSize: 14.5, fontWeight: 600, color: '#263238' }}>{titulo}</span>
      </div>
      {children}
    </section>
  );
}

const etiqueta = { display: 'block', fontSize: 12.5, fontWeight: 600, color: '#3a4a41', marginBottom: 6 } as const;
const input = { width: '100%', boxSizing: 'border-box', border: '1px solid #d6e0d9', borderRadius: 8, padding: '8px 11px', fontSize: 13.5 } as const;
const enlace = { background: 'none', border: 'none', padding: 0, color: '#157347', fontWeight: 700, fontSize: 12.5, cursor: 'pointer' } as const;
const chip = (sel: boolean) => ({
  border: `1px solid ${sel ? '#157347' : '#d6e0d9'}`, background: sel ? '#157347' : '#fff', color: sel ? '#fff' : '#3a4a41',
  borderRadius: 999, padding: '5px 11px', fontSize: 12.5, fontWeight: 600, cursor: 'pointer',
});
