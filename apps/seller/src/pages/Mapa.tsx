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
// territorio alrededor de lo que está viendo. Un territorio puede tener
// miles, así que no se bajan todos: al dejar de mover el mapa se piden los
// del área a la vista (hasta 8 km) y se pintan en una sola capa de canvas
// que los agrupa cuando están amontonados (tocar un grupo acerca el mapa).
// Se carga solo al abrir esta pestaña: Google Maps es lo más pesado de la
// app para una tablet de gama baja.

const RADIO_MAX_M = 8000;
// Colores: suyos (pendientes), del territorio, agendados para otro día.
const COLORES = ['#e07a26', '#1d8f5a', '#9aa39c'];
const SUYO = 0;
const TERRITORIO = 1;
const OTRO_DIA = 2;

interface PuntoMapa { lat: number; lng: number; tipo: number; prospecto?: Prospecto; leadId?: string }

export function Mapa() {
  const { vendedor } = useSession();
  const { posicion } = useUbicacion();
  const navigate = useNavigate();
  const cambios = useCambiosDeRuta();
  const [lista, setLista] = useState<Prospecto[]>(() => (vendedor ? rutaEnCache(vendedor.id) ?? [] : []));
  const [area, setArea] = useState<{ puntos: [number, number][]; ids: string[]; sinTerritorio?: boolean } | null>(null);
  const [lejos, setLejos] = useState(false);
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
    const territorio: PuntoMapa[] = area
      ? area.ids.map((id, i) => ({ lat: area.puntos[i][0], lng: area.puntos[i][1], tipo: TERRITORIO, leadId: id })).filter((p) => !visitados.has(`lead:${p.leadId}`))
      : leadsEnCopia(vendedor.id).map((p) => ({ lat: p.lat!, lng: p.lng!, tipo: TERRITORIO, prospecto: p }));
    // Los suyos encima (se dibujan al final).
    return [...despues, ...territorio, ...suyos];
  }, [vendedor, lista, area, cambios]); // eslint-disable-line react-hooks/exhaustive-deps
  const puntosRef = useRef(puntos);
  puntosRef.current = puntos;

  // Tocar un punto: lo suyo abre al instante; uno del territorio se pide
  // (es un toque, no hace falta tener los miles con todo su detalle).
  const tocar = async (i: number) => {
    const p = puntosRef.current[i];
    if (!p || !vendedor) return;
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
    loadGoogleMaps()
      .then((g) => {
        if (cancelado || !contenedor.current || mapa.current) return;
        const m = new g.maps.Map(contenedor.current, {
          center: posicion ?? { lat: 20.6597, lng: -103.3496 }, zoom: 15, disableDefaultUI: true, zoomControl: true,
          clickableIcons: false, gestureHandling: 'greedy', tilt: 0,
        });
        mapa.current = m;
        centrado.current = !!posicion;
        capa.current = crearCapaPuntos(m, { colores: COLORES, radio: 8, agruparDesde: 400, onClic: (i) => tocarRef.current(i) });
        m.addListener('idle', () => cargarArea());
        setListo(true);
      })
      .catch(() => !cancelado && setError('No se pudo cargar el mapa. Revisa tu señal; mientras tanto usa la lista "Cerca de ti".'));
    return () => { cancelado = true; capa.current?.quitar(); capa.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Al dejar de mover el mapa: los negocios del territorio del área a la vista.
  const pedidoArea = useRef(0);
  const cargarArea = () => {
    const m = mapa.current;
    const b = m?.getBounds();
    if (!m || !b || !vendedor) return;
    const centro = b.getCenter();
    const esquina = b.getNorthEast();
    const radio = distanciaAprox(centro.toJSON(), esquina.toJSON());
    setLejos(radio > RADIO_MAX_M);
    const n = ++pedidoArea.current;
    setCargandoArea(true);
    api.leadsArea(vendedor.id, centro.toJSON(), Math.min(radio, RADIO_MAX_M))
      .then((r) => { if (n === pedidoArea.current) setArea(r); })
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

  const enTerritorio = area?.ids.length ?? 0;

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

      {(lejos || error || area?.sinTerritorio) && (
        <div style={{ position: 'absolute', top: 70, left: 14, right: 14, display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
          <span style={{ background: '#163d2a', color: '#fff', borderRadius: 12, padding: '9px 14px', fontSize: 14, fontWeight: 700, boxShadow: '0 4px 12px rgba(0,0,0,.2)' }}>
            {error || (area?.sinTerritorio ? 'No tienes un territorio activo: aquí solo salen tus negocios. Avísale a tu líder.' : 'Acerca el mapa para ver todos los negocios del territorio de esta zona')}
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

// Distancia aproximada en metros (basta para el radio de la consulta).
function distanciaAprox(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const x = (b.lng - a.lng) * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180) * 111320;
  const y = (b.lat - a.lat) * 110540;
  return Math.hypot(x, y);
}
