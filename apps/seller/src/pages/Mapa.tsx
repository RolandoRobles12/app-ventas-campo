import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { crearCapaPuntos, loadGoogleMaps, type CapaPuntos } from '@aviva/ui';
import { useSession } from '../session';
import { useUbicacion } from '../ubicacion';
import { prospectosConCache, rutaEnCache, useCambiosDeRuta, leadsVisitadosLocal } from '../offline';
import { agruparCerca, conDistancia, textoDistancia, type Parada } from '../ruta';
import { leadAProspecto, leadsEnCopia } from '../cerca';
import { api, type Prospecto } from '../api';
import { IconNavegar, IconPin, IconX } from '../icons';
import { evaluarZona, useZonasRestringidas } from '../zonas';
import { AvisoZona } from '../components/AvisoZona';

// Mapa para ubicarse en la calle: sus negocios pendientes y los de su
// territorio. Un territorio puede tener miles, así que no se bajan todos:
// - Alejado, se ve el territorio completo con un resumen por zonas de ~1 km
//   (burbujas con cuántos hay; tocar una acerca el mapa).
// - Cerca, al dejar de mover el mapa se piden los negocios de un área un poco
//   más grande que la vista y se van juntando con los que ya se bajaron: al
//   arrastrar no desaparecen ni se ve el borde de lo cargado. Lo que ya se
//   cubrió hace poco no se vuelve a pedir.
// Todo se pinta en una sola capa de canvas que los agrupa cuando están
// amontonados.
// Se carga solo al abrir esta pestaña: Google Maps es lo más pesado de la
// app para una tablet de gama baja. El mapa y lo ya bajado se conservan al
// cambiar de pestaña: al volver se ve al instante donde se dejó, sin crear
// otro mapa (cada mapa nuevo también cuenta como una carga para Google).

const RADIO_MAX_M = 8000;
// Con la vista más grande que esto (radio del centro a la esquina) se usa el
// resumen por zonas en vez de cada negocio.
const RADIO_DETALLE_M = 3500;
// Se pide un poco más que lo que se ve, para poder arrastrar sin ver el borde.
const HOLGURA_AREA = 1.6;
// Un área ya bajada se vuelve a pedir pasado esto (otro vendedor pudo visitar).
const VIGENCIA_AREA_MS = 5 * 60 * 1000;
const MAX_EN_MEMORIA = 30000;

interface AreaCubierta { lat: number; lng: number; radio: number; en: number }
// Colores: suyos (pendientes), del territorio, agendados para otro día.
const COLORES = ['#e07a26', '#1d8f5a', '#9aa39c'];
const SUYO = 0;
const TERRITORIO = 1;
const OTRO_DIA = 2;

interface PuntoMapa { lat: number; lng: number; tipo: number; peso?: number; prospecto?: Prospecto; leadId?: string }
type Resumen = { celdas: [number, number, number][]; total: number; en: number };

// Lo que sobrevive entre visitas a la pestaña (del mismo vendedor).
interface Guardado {
  vendedorId: string;
  div: HTMLDivElement | null;
  mapa: google.maps.Map | null;
  capa: CapaPuntos | null;
  // Negocios del territorio ya bajados (id → [lat, lng]) y las áreas que cubren.
  delTerritorio: Map<string, [number, number]>;
  cubiertas: AreaCubierta[];
  resumen: Resumen | null;
}
let guardado: Guardado | null = null;
// El toque en un punto va al Mapa montado ahora (la capa vive más que él).
let alTocarPunto: ((i: number) => void) | null = null;

function guardadoDe(vendedorId: string): Guardado {
  if (guardado?.vendedorId !== vendedorId) {
    guardado?.capa?.quitar();
    guardado = { vendedorId, div: null, mapa: null, capa: null, delTerritorio: new Map(), cubiertas: [], resumen: null };
  }
  return guardado;
}

export function Mapa() {
  const { vendedor } = useSession();
  const { posicion } = useUbicacion();
  const navigate = useNavigate();
  const cambios = useCambiosDeRuta();
  const [lista, setLista] = useState<Prospecto[]>(() => (vendedor ? rutaEnCache(vendedor.id) ?? [] : []));
  const g = guardadoDe(vendedor?.id ?? '');
  const [versionArea, setVersionArea] = useState(() => (g.delTerritorio.size ? 1 : 0));
  const [sinTerritorio, setSinTerritorio] = useState(false);
  const [resumen, setResumenEstado] = useState<Resumen | null>(g.resumen);
  const setResumen = (r: Resumen) => { g.resumen = r; setResumenEstado(r); };
  const [alejado, setAlejado] = useState(() => (g.mapa ? radioDeVista(g.mapa) > RADIO_DETALLE_M : false));
  const [cargandoArea, setCargandoArea] = useState(false);
  const [seleccion, setSeleccion] = useState<Parada | null>(null);
  const [error, setError] = useState('');

  const contenedor = useRef<HTMLDivElement>(null);
  const mapa = useRef<google.maps.Map | null>(null);
  const capa = useRef<CapaPuntos | null>(null);
  const zonasDibujadas = useRef<google.maps.Polygon[]>([]);
  const zonas = useZonasRestringidas(vendedor?.id);
  const enZona = evaluarZona(posicion, zonas);
  const yo = useRef<google.maps.Marker | null>(null);
  const centrado = useRef(false);
  const [listo, setListo] = useState(false);

  useEffect(() => {
    if (vendedor) prospectosConCache(vendedor.id).then(setLista).catch(() => {});
  }, [vendedor, cambios]);

  // Lo suyo con ubicación, y los del territorio del área a la vista (o, sin
  // señal, los de la última lista "Cerca de ti").
  const puntos = useMemo<PuntoMapa[]>(() => {
    if (!vendedor) return [];
    const r = agruparCerca(lista, [], null);
    const suyos: PuntoMapa[] = [...r.citasHoy, ...r.cerca].filter((p) => p.lat != null && p.lng != null)
      .map((p) => ({ lat: p.lat!, lng: p.lng!, tipo: SUYO, prospecto: p }));
    const despues: PuntoMapa[] = r.agendados.filter((p) => p.lat != null && p.lng != null)
      .map((p) => ({ lat: p.lat!, lng: p.lng!, tipo: OTRO_DIA, prospecto: p }));
    const visitados = leadsVisitadosLocal(vendedor.id);
    const territorio: PuntoMapa[] = alejado && resumen
      ? resumen.celdas.map(([lat, lng, n]) => ({ lat, lng, tipo: TERRITORIO, peso: n }))
      : versionArea > 0
      ? [...g.delTerritorio].filter(([id]) => !visitados.has(`lead:${id}`)).map(([id, [lat, lng]]) => ({ lat, lng, tipo: TERRITORIO, leadId: id }))
      : leadsEnCopia(vendedor.id).map((p) => ({ lat: p.lat!, lng: p.lng!, tipo: TERRITORIO, prospecto: p }));
    // Los suyos encima (se dibujan al final).
    return [...despues, ...territorio, ...suyos];
  }, [vendedor, lista, versionArea, resumen, alejado, cambios]); // eslint-disable-line react-hooks/exhaustive-deps
  const puntosRef = useRef(puntos);
  puntosRef.current = puntos;

  // Tocar un punto: lo suyo abre al instante; uno del territorio se pide
  // (es un toque, no hace falta tener los miles con todo su detalle).
  const tocar = async (i: number) => {
    const p = puntosRef.current[i];
    if (!p || !vendedor || (p.peso ?? 1) !== 1) return;
    capa.current?.setSeleccion(i);
    if (p.prospecto) { setSeleccion(conDistancia(p.prospecto, posicion)); return; }
    try {
      const l = await api.lead(vendedor.id, p.leadId!);
      if (l.estado !== 'disponible') { setError('Otro vendedor ya visitó ese negocio.'); return; }
      setSeleccion(conDistancia(leadAProspecto(l, vendedor.id), posicion));
    } catch {
      setError('Sin señal: no se pudo abrir ese negocio. Usa la lista "Cerca de ti".');
    }
  };
  const tocarRef = useRef(tocar);
  tocarRef.current = tocar;

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(''), 5000);
    return () => clearTimeout(t);
  }, [error]);

  useEffect(() => {
    let cancelado = false;
    let escucha: google.maps.MapsEventListener | null = null;
    alTocarPunto = (i) => tocarRef.current(i);
    const montar = () => {
      if (cancelado || !contenedor.current || !g.mapa || !g.div) return;
      contenedor.current.appendChild(g.div);
      mapa.current = g.mapa;
      capa.current = g.capa;
      const m = g.mapa;
      // El resumen o el detalle se elige en cuanto cambia el zoom (no al
      // terminar): si no, al acercar se veía un instante la cuadrícula de
      // zonas y al alejar los negocios sueltos de lo ya bajado.
      const alZoom = m.addListener('zoom_changed', () => setAlejado(radioDeVista(m) > RADIO_DETALLE_M));
      const alParar = m.addListener('idle', () => alMoverRef.current());
      escucha = { remove: () => { alZoom.remove(); alParar.remove(); } };
      setListo(true);
    };
    if (g.mapa) {
      // Ya existía: se vuelve a poner donde estaba y se revisa si hay algo vencido.
      centrado.current = true;
      montar();
      requestAnimationFrame(() => alMoverRef.current());
    } else {
      loadGoogleMaps()
        .then((gm) => {
          if (cancelado || g.mapa) { montar(); return; }
          const div = document.createElement('div');
          div.style.cssText = 'position:absolute;inset:0';
          contenedor.current?.appendChild(div);
          const m = new gm.maps.Map(div, {
            center: posicion ?? { lat: 20.6597, lng: -103.3496 }, zoom: 15, disableDefaultUI: true, zoomControl: true,
            clickableIcons: false, gestureHandling: 'greedy', tilt: 0,
          });
          g.div = div;
          g.mapa = m;
          g.capa = crearCapaPuntos(m, { colores: COLORES, radio: 8, agruparDesde: 400, onClic: (i) => alTocarPunto?.(i) });
          centrado.current = !!posicion;
          montar();
        })
        .catch(() => !cancelado && setError('No se pudo cargar el mapa. Revisa tu señal; mientras tanto usa la lista "Cerca de ti".'));
    }
    return () => {
      cancelado = true;
      escucha?.remove();
      alTocarPunto = null;
      // El mapa no se destruye: se guarda para la próxima vez. Lo que es de
      // esta visita (su marcador, las zonas) sí se quita.
      g.capa?.setSeleccion(null);
      g.div?.remove();
      yo.current?.setMap(null);
      yo.current = null;
      zonasDibujadas.current.forEach((z) => z.setMap(null));
      zonasDibujadas.current = [];
      mapa.current = null;
      capa.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Al dejar de mover el mapa: alejado, el resumen por zonas (si no se pidió
  // hace poco); cerca, los negocios alrededor de lo que se ve.
  const pidiendoResumen = useRef(false);
  const alMover = () => {
    const b = mapa.current?.getBounds();
    if (!b || !vendedor) return;
    const centro = b.getCenter().toJSON();
    const radioVista = distanciaAprox(centro, b.getNorthEast().toJSON());
    const lejos = radioDeVista(mapa.current!) > RADIO_DETALLE_M;
    setAlejado(lejos);
    if (!lejos) cargarArea(centro, radioVista);
    // El resumen también da el total del territorio (leyenda): se pide aunque esté cerca.
    if (pidiendoResumen.current || (resumenRef.current && Date.now() - resumenRef.current.en < VIGENCIA_AREA_MS)) return;
    pidiendoResumen.current = true;
    api.leadsResumen(vendedor.id)
      .then((r) => { setSinTerritorio(r.sinTerritorio); setResumen({ celdas: r.celdas, total: r.total, en: Date.now() }); })
      .catch(() => {})
      .finally(() => { pidiendoResumen.current = false; });
  };
  const resumenRef = useRef(resumen);
  resumenRef.current = resumen;
  const alMoverRef = useRef(alMover);
  alMoverRef.current = alMover;

  // Los negocios del territorio alrededor de lo que se ve, si esa área no se
  // bajó hace poco.
  const pedidoArea = useRef(0);
  const cargarArea = (centro: { lat: number; lng: number }, radioVista: number) => {
    if (!vendedor) return;
    const ahora = Date.now();
    g.cubiertas = g.cubiertas.filter((c) => ahora - c.en < VIGENCIA_AREA_MS);
    if (g.cubiertas.some((c) => distanciaAprox(c, centro) + Math.min(radioVista, RADIO_MAX_M) <= c.radio)) return;
    const radio = Math.min(RADIO_MAX_M, Math.max(1000, radioVista * HOLGURA_AREA));
    const n = ++pedidoArea.current;
    setCargandoArea(true);
    api.leadsArea(vendedor.id, centro, radio)
      .then((r) => {
        setSinTerritorio(!!r.sinTerritorio);
        const cubierto = r.radioM ?? (r.recortado ? 0 : radio);
        const cache = g.delTerritorio;
        if (cache.size + r.ids.length > MAX_EN_MEMORIA) { cache.clear(); g.cubiertas = []; }
        // Lo que estaba dentro del área y ya no vino: otro lo visitó o salió del territorio.
        const llegaron = new Set(r.ids);
        for (const [id, [lat, lng]] of cache) {
          if (!llegaron.has(id) && distanciaAprox(centro, { lat, lng }) <= cubierto) cache.delete(id);
        }
        r.ids.forEach((id, i) => cache.set(id, r.puntos[i]));
        if (cubierto > 0) g.cubiertas = [...g.cubiertas.slice(-30), { ...centro, radio: cubierto, en: Date.now() }];
        setVersionArea((v) => v + 1);
      })
      .catch(() => {})
      .finally(() => { if (n === pedidoArea.current) setCargandoArea(false); });
  };

  // (Los índices cambian con los puntos: el resaltado se quita.)
  useEffect(() => { if (listo) { capa.current?.setPuntos(puntos); capa.current?.setSeleccion(null); } }, [puntos, listo]);
  useEffect(() => { if (!seleccion) capa.current?.setSeleccion(null); }, [seleccion]);

  // Su posición: se mueve el marcador, no se vuelven a pintar los negocios.
  useEffect(() => {
    const m = mapa.current;
    if (!m || !listo || !posicion) return;
    if (!yo.current) {
      yo.current = new google.maps.Marker({
        map: m, zIndex: 200, title: 'Tú estás aquí', clickable: false,
        icon: { path: google.maps.SymbolPath.CIRCLE, scale: 9, fillColor: '#2a6fdb', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 3 },
      });
    }
    yo.current.setPosition(posicion);
    // Abrió el mapa antes de tener GPS: se centra en él la primera vez.
    if (!centrado.current) { m.setCenter(posicion); m.setZoom(15); centrado.current = true; }
  }, [posicion, listo]);

  // Zonas donde no puede visitar: en rojo, sin tapar los negocios.
  useEffect(() => {
    const m = mapa.current;
    if (!m || !listo) return;
    zonasDibujadas.current.forEach((z) => z.setMap(null));
    zonasDibujadas.current = zonas.filter((z) => z.puntos.length >= 3).map((z) => new google.maps.Polygon({
      map: m, paths: z.puntos, clickable: false, zIndex: 0,
      fillColor: '#c62828', fillOpacity: 0.2, strokeColor: '#c62828', strokeOpacity: 0.9, strokeWeight: 2,
    }));
  }, [zonas, listo]);

  const centrarEnMi = () => {
    if (mapa.current && posicion) { mapa.current.panTo(posicion); mapa.current.setZoom(16); }
  };

  const enTerritorio = resumen?.total ?? 0;

  return (
    <div style={{ position: 'relative', height: '100%', minHeight: 400 }}>
      {/* rr-block: el mapa no se graba en las sesiones (pesa mucho y no aporta). */}
      <div ref={contenedor} className="rr-block" style={{ position: 'absolute', inset: 0, background: '#e7ece4' }} />

      <div style={{ position: 'absolute', top: 14, left: 14, right: 14, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', pointerEvents: 'none' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, background: '#fff', borderRadius: 14, padding: '8px 12px', boxShadow: '0 2px 6px rgba(0,0,0,.12)', fontSize: 14, fontWeight: 700, color: '#3a4a41' }}>
          <Leyenda color={COLORES[SUYO]} texto="Tuyos" />
          <Leyenda color={COLORES[TERRITORIO]} texto={cargandoArea ? 'Territorio…' : `Territorio${enTerritorio ? ` · ${enTerritorio}` : ''}`} />
        </span>
        <span style={{ flex: 1 }} />
        {posicion && (
          <button className="chip tap" onClick={centrarEnMi} style={{ boxShadow: '0 2px 6px rgba(0,0,0,.12)', color: '#2a6fdb', pointerEvents: 'auto' }}>
            <IconPin size={18} /> Dónde estoy
          </button>
        )}
      </div>

      {!error && !sinTerritorio && cargandoArea && !alejado && (
        <div style={{ position: 'absolute', top: 70, left: 14, right: 14, display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
          <span className="aparecer" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, background: '#fff', color: '#163d2a', borderRadius: 12, padding: '9px 14px', fontSize: 14, fontWeight: 700, boxShadow: '0 4px 12px rgba(0,0,0,.18)' }}>
            <span className="girando" style={{ width: 14, height: 14, borderRadius: '50%', border: '2.5px solid #cfe3d6', borderTopColor: '#1d8f5a' }} />
            Cargando negocios de esta zona…
          </span>
        </div>
      )}

      {(error || sinTerritorio) && (
        <div style={{ position: 'absolute', top: 70, left: 14, right: 14, display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
          <span style={{ background: '#163d2a', color: '#fff', borderRadius: 12, padding: '9px 14px', fontSize: 14, fontWeight: 700, boxShadow: '0 4px 12px rgba(0,0,0,.2)' }}>
            {error || 'No tienes un territorio activo: aquí solo salen tus negocios. Avísale a tu líder.'}
          </span>
        </div>
      )}

      {(enZona || zonas.length > 0) && !seleccion && (
        <div style={{ position: 'absolute', left: 12, right: 12, bottom: 12, maxWidth: 560, margin: '0 auto' }}>
          {enZona ? <AvisoZona estado={enZona.estado} mensaje={enZona.zona.mensaje} /> : (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, background: '#fff', borderRadius: 12, padding: '8px 12px', fontSize: 14, fontWeight: 700, color: '#7a2a22', boxShadow: '0 2px 6px rgba(0,0,0,.12)' }}>
              <span style={{ width: 14, height: 14, borderRadius: 3, background: 'rgba(198,40,40,.25)', border: '2px solid #c62828' }} /> Zonas donde no puedes visitar
            </div>
          )}
        </div>
      )}

      {seleccion && (
        <div className="aparecer" style={{ position: 'absolute', left: 12, right: 12, bottom: 12, maxWidth: 560, margin: '0 auto' }}>
          <div className="card" style={{ padding: 18, boxShadow: '0 8px 24px rgba(0,0,0,.18)' }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 20, fontWeight: 800, color: 'var(--ink-900)' }}>{seleccion.nombre}</div>
                <div style={{ fontSize: 15, color: '#6f7d75', fontWeight: 500, marginTop: 4, lineHeight: 1.4 }}>
                  {[textoDistancia(seleccion.distanciaM) && `a ${textoDistancia(seleccion.distanciaM)}`, seleccion.giro, seleccion.direccion].filter(Boolean).join(' · ')}
                </div>
              </div>
              <button onClick={() => setSeleccion(null)} aria-label="Cerrar" className="tap" style={{ width: 44, height: 44, borderRadius: 12, background: '#eef5f0', display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
                <IconX size={20} />
              </button>
            </div>
            <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
              <button className="btn btn-ghost tap" style={{ flex: 1 }} onClick={() => navigate(`/llegar/${seleccion.id}`, { state: { prospecto: seleccion } })}>
                <IconNavegar size={20} stroke={2.4} /> Cómo llegar
              </button>
              <button className="btn btn-primary tap" style={{ flex: 1.3 }} onClick={() => navigate(`/visita/${seleccion.id}`, { state: { prospecto: seleccion } })}>
                Registrar visita
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Leyenda({ color, texto }: { color: string; texto: string }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <span style={{ width: 12, height: 12, borderRadius: '50%', background: color, border: '2px solid #fff', boxShadow: '0 0 0 1px rgba(0,0,0,.12)' }} />{texto}
    </span>
  );
}

// Del centro a la esquina de lo que se ve, en metros, según el zoom (sirve
// también a media animación, cuando los límites aún no se actualizan).
function radioDeVista(m: google.maps.Map): number {
  const div = m.getDiv();
  const lat = m.getCenter()?.lat() ?? 19;
  const mPorPx = (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** (m.getZoom() ?? 15);
  return (Math.hypot(div.clientWidth, div.clientHeight) / 2) * mPorPx;
}

// Distancia aproximada en metros (basta para el radio de la consulta).
function distanciaAprox(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const x = (b.lng - a.lng) * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180) * 111320;
  const y = (b.lat - a.lat) * 110540;
  return Math.hypot(x, y);
}
