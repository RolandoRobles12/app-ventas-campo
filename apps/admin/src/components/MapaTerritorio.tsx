import { useEffect, useRef, useState } from 'react';
import { crearCapaPuntos, loadGoogleMaps, type CapaPuntos, type PuntoCapa } from '@aviva/ui';
import type { ContornoGeo, ZonaPunto } from '../api';

// Mapa de un territorio: contornos de sus municipios, el recorte opcional
// (un contorno dibujado con clics que deja solo lo de adentro), las zonas
// donde no se puede ir y sus negocios — miles — en una capa de canvas que
// los agrupa cuando están amontonados (ver crearCapaPuntos en @aviva/ui).
//
// Con `seleccionables` pinta además los municipios de alrededor (de cualquier
// estado) con una línea tenue: al pasar el mouse se ve su nombre y con un clic
// se agrega o se quita (sirve para los chicos, que en la lista cuesta ubicar).
// `onVista` avisa qué se está viendo, para pedir los de esa parte.

export interface ContornoMapa { id: string; anillos: ContornoGeo }
export interface MunicipioMapa extends ContornoMapa { nombre: string; detalle?: string }
export interface VistaMapa { oeste: number; sur: number; este: number; norte: number; zoom: number }

const DEFAULT_CENTER = { lat: 20.6597, lng: -103.3496 };
export const VERDE_TERRITORIO = '#0f5132';
export const NARANJA_RECORTE = '#e07a26';
// Por visitar, visitado.
export const COLORES_LEAD = ['#1d8f5a', '#9aa39c'];

export function MapaTerritorio({
  contornos, recorte = null, dibujando = false, onRecorte, puntos = [], colores = COLORES_LEAD, onPunto, seleccion = null,
  restringidas = [], encuadrarToken = 0, encuadre = null, alto = 520, seleccionables = [], elegidos = [], onElegir, onVista, aviso,
}: {
  contornos: ContornoMapa[];
  recorte?: ZonaPunto[] | null;
  // Mientras se dibuja, cada clic agrega una esquina al recorte.
  dibujando?: boolean;
  onRecorte?: (pts: ZonaPunto[]) => void;
  puntos?: PuntoCapa[];
  colores?: string[];
  onPunto?: (i: number) => void;
  seleccion?: number | null;
  restringidas?: ZonaPunto[][];
  // Cambiarlo vuelve a encuadrar el mapa en los contornos (o los puntos).
  encuadrarToken?: number;
  // Si viene, el encuadre va a este recuadro [oeste, sur, este, norte].
  encuadre?: [number, number, number, number] | null;
  alto?: number | string;
  seleccionables?: MunicipioMapa[];
  elegidos?: string[];
  onElegir?: (m: MunicipioMapa) => void;
  onVista?: (v: VistaMapa) => void;
  // Un aviso sobre el mapa (p. ej. «Acércate para elegir municipios»).
  aviso?: string;
}) {
  const contenedor = useRef<HTMLDivElement>(null);
  const mapa = useRef<google.maps.Map | null>(null);
  const capa = useRef<CapaPuntos | null>(null);
  const [listo, setListo] = useState(false);
  const [error, setError] = useState('');

  const [encima, setEncima] = useState<MunicipioMapa | null>(null);

  const props = useRef({ dibujando, recorte, onRecorte, onPunto, onElegir, onVista });
  props.current = { dibujando, recorte, onRecorte, onPunto, onElegir, onVista };

  useEffect(() => {
    let cancelado = false;
    loadGoogleMaps().then((g) => {
      if (cancelado || !contenedor.current || mapa.current) return;
      const m = new g.maps.Map(contenedor.current, {
        center: DEFAULT_CENTER, zoom: 10, streetViewControl: false, mapTypeControl: false, fullscreenControl: true,
        clickableIcons: false, tilt: 0, rotateControl: false,
      });
      m.addListener('click', (e: google.maps.MapMouseEvent) => {
        const p = props.current;
        if (p.dibujando && e.latLng) p.onRecorte?.([...(p.recorte ?? []), { lat: e.latLng.lat(), lng: e.latLng.lng() }]);
      });
      m.addListener('idle', () => {
        const b = m.getBounds();
        if (!b) return;
        const ne = b.getNorthEast(), sw = b.getSouthWest();
        props.current.onVista?.({ oeste: sw.lng(), sur: sw.lat(), este: ne.lng(), norte: ne.lat(), zoom: m.getZoom() ?? 0 });
      });
      mapa.current = m;
      capa.current = crearCapaPuntos(m, { colores, onClic: (i) => { if (!props.current.dibujando) props.current.onPunto?.(i); } });
      setListo(true);
    }).catch((err) => setError(err.message || 'No se pudo cargar el mapa'));
    return () => { cancelado = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => () => { capa.current?.quitar(); }, []);

  // Contornos de los municipios.
  const poligonos = useRef<google.maps.Polygon[]>([]);
  useEffect(() => {
    if (!listo || !mapa.current) return;
    poligonos.current.forEach((p) => p.setMap(null));
    poligonos.current = contornos.map((c) => new google.maps.Polygon({
      map: mapa.current!, paths: c.anillos.map((a) => a.map(([lng, lat]) => ({ lat, lng }))),
      strokeColor: VERDE_TERRITORIO, strokeOpacity: 0.85, strokeWeight: 2, fillColor: VERDE_TERRITORIO, fillOpacity: 0.05, clickable: false, zIndex: 1,
    }));
  }, [contornos, listo]);

  // Los municipios de alrededor, para elegirlos con un clic. Llegan por partes
  // (según lo que se ve): solo se dibujan los nuevos.
  const todos = useRef(new Map<string, { m: MunicipioMapa; poly: google.maps.Polygon }>());
  useEffect(() => {
    if (!listo || !mapa.current) return;
    const ids = new Set(seleccionables.map((m) => m.id));
    for (const [id, x] of todos.current) if (!ids.has(id)) { x.poly.setMap(null); todos.current.delete(id); }
    for (const m of seleccionables) {
      if (todos.current.has(m.id)) continue;
      const poly = new google.maps.Polygon({
        map: mapa.current, paths: m.anillos.map((a) => a.map(([lng, lat]) => ({ lat, lng }))), clickable: !props.current.dibujando,
        strokeColor: '#5f6f66', strokeOpacity: 0.45, strokeWeight: 1, fillColor: VERDE_TERRITORIO, fillOpacity: 0, zIndex: 0,
      });
      poly.addListener('mouseover', () => { if (!props.current.dibujando) { poly.setOptions({ fillOpacity: 0.16, strokeOpacity: 0.9 }); setEncima(m); } });
      poly.addListener('mouseout', () => { poly.setOptions({ fillOpacity: 0, strokeOpacity: 0.45 }); setEncima((x) => (x === m ? null : x)); });
      poly.addListener('click', () => { if (!props.current.dibujando) props.current.onElegir?.(m); });
      todos.current.set(m.id, { m, poly });
    }
  }, [seleccionables, listo]);
  useEffect(() => () => { todos.current.forEach((x) => x.poly.setMap(null)); }, []);
  // Mientras se dibuja el recorte, los clics son para las esquinas.
  useEffect(() => {
    todos.current.forEach((x) => x.poly.setOptions({ clickable: !dibujando }));
    if (dibujando) setEncima(null);
  }, [dibujando, listo]);

  // Zonas donde no se puede ir.
  const rojas = useRef<google.maps.Polygon[]>([]);
  useEffect(() => {
    if (!listo || !mapa.current) return;
    rojas.current.forEach((p) => p.setMap(null));
    rojas.current = restringidas.filter((r) => r.length >= 3).map((r) => new google.maps.Polygon({
      map: mapa.current!, paths: r, strokeColor: '#c62828', strokeWeight: 1.5, fillColor: '#c62828', fillOpacity: 0.12, clickable: false, zIndex: 2,
    }));
  }, [restringidas, listo]);

  // Recorte: contorno naranja; se edita arrastrando sus esquinas.
  const recortePoly = useRef<google.maps.Polygon | null>(null);
  const aplicando = useRef(false);
  useEffect(() => {
    if (!listo || !mapa.current) return;
    if (!recorte?.length) { recortePoly.current?.setMap(null); recortePoly.current = null; return; }
    if (!recortePoly.current) {
      const poly = new google.maps.Polygon({
        map: mapa.current, strokeColor: NARANJA_RECORTE, strokeWeight: 2.5, fillColor: NARANJA_RECORTE, fillOpacity: 0.08, zIndex: 3,
      });
      const path = poly.getPath();
      const leer = () => Array.from({ length: path.getLength() }, (_, i) => ({ lat: path.getAt(i).lat(), lng: path.getAt(i).lng() }));
      const cambio = () => { if (!aplicando.current) props.current.onRecorte?.(leer()); };
      path.addListener('set_at', cambio);
      path.addListener('insert_at', cambio);
      path.addListener('remove_at', cambio);
      poly.addListener('click', (e: google.maps.PolyMouseEvent) => {
        const p = props.current;
        if (p.dibujando && e.vertex == null && e.edge == null && e.latLng) p.onRecorte?.([...(p.recorte ?? []), { lat: e.latLng.lat(), lng: e.latLng.lng() }]);
      });
      recortePoly.current = poly;
    }
    const poly = recortePoly.current;
    poly.setOptions({ editable: dibujando, clickable: dibujando });
    const path = poly.getPath();
    const actual = Array.from({ length: path.getLength() }, (_, i) => ({ lat: path.getAt(i).lat(), lng: path.getAt(i).lng() }));
    if (JSON.stringify(actual) !== JSON.stringify(recorte)) {
      aplicando.current = true;
      path.clear();
      recorte.forEach((p) => path.push(new google.maps.LatLng(p.lat, p.lng)));
      aplicando.current = false;
    }
  }, [recorte, dibujando, listo]);

  useEffect(() => {
    if (!listo || !mapa.current) return;
    mapa.current.setOptions({ draggableCursor: dibujando ? 'crosshair' : null });
  }, [dibujando, listo]);

  useEffect(() => { if (listo) capa.current?.setPuntos(puntos); }, [puntos, listo]);
  useEffect(() => { if (listo) capa.current?.setSeleccion(seleccion); }, [seleccion, listo]);

  // Encuadre: el recuadro pedido; si no, los contornos; sin contornos, los puntos.
  useEffect(() => {
    if (!listo || !mapa.current) return;
    if (encuadre) {
      mapa.current.fitBounds({ west: encuadre[0], south: encuadre[1], east: encuadre[2], north: encuadre[3] }, 30);
      return;
    }
    const b = new google.maps.LatLngBounds();
    let hay = false;
    for (const c of contornos) for (const a of c.anillos) for (const [lng, lat] of a) { b.extend({ lat, lng }); hay = true; }
    if (!hay) for (const p of puntos) { b.extend(p); hay = true; }
    if (hay) mapa.current.fitBounds(b, 30);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [encuadrarToken, listo]);

  return (
    <div style={{ position: 'relative', height: alto, borderRadius: 12, overflow: 'hidden', border: '1px solid #e3eae5', background: '#e7ece4' }}>
      <div ref={contenedor} style={{ position: 'absolute', inset: 0 }} />
      {encima && (
        <div style={{ position: 'absolute', top: 10, left: 10, background: '#fff', borderRadius: 8, boxShadow: '0 1px 4px rgba(0,0,0,.18)', padding: '6px 10px', fontSize: 12.5, color: '#263238', pointerEvents: 'none' }}>
          <b>{encima.nombre}</b>{encima.detalle && <span style={{ color: '#6f7d75' }}>, {encima.detalle}</span>}
          <span style={{ color: '#6f7d75' }}> · clic para {elegidos.includes(encima.id) ? 'quitarlo' : 'agregarlo'}</span>
        </div>
      )}
      {aviso && (
        <div style={{ position: 'absolute', bottom: 24, left: '50%', transform: 'translateX(-50%)', background: 'rgba(31,42,36,.86)', color: '#fff', borderRadius: 999, padding: '7px 14px', fontSize: 12.5, fontWeight: 600, pointerEvents: 'none', whiteSpace: 'nowrap' }}>
          {aviso}
        </div>
      )}
      {error && <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#a8322a', fontSize: 13 }}>{error}</div>}
    </div>
  );
}
