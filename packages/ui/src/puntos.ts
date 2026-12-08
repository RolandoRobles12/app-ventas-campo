// Capa de puntos para mapas con miles de negocios (territorios de varios
// municipios). Un marcador de Google por negocio se vuelve lento arriba de
// unos cientos, así que aquí todo se pinta en un solo <canvas>:
//
// - Con pocos puntos a la vista se dibuja cada uno.
// - Con muchos, se agrupan en una cuadrícula de pantalla: cada celda con
//   más de uno es una burbuja con el número; tocarla acerca el mapa a ese
//   grupo. Así una región grande se ve completa y se entiende dónde hay
//   negocios, en vez de una mancha.
// - El canvas mide lo que mide el mapa y se vuelve a pintar al mover o
//   acercar (cuesta ~1 ms por cada 20 mil puntos).
//
// El canvas no recibe el mouse (pointer-events: none): el clic y el cursor
// salen de los eventos del mapa, así arrastrar el mapa sigue igual.

export interface PuntoCapa {
  lat: number;
  lng: number;
  // Índice en `colores` (p. ej. 0 = por visitar, 1 = visitado).
  tipo?: number;
}

export interface OpcionesCapa {
  // Color de cada tipo de punto.
  colores: string[];
  // Radio de un punto suelto, en px de pantalla.
  radio?: number;
  // A partir de cuántos puntos a la vista se agrupan.
  agruparDesde?: number;
  // Al tocar un punto suelto (índice en el arreglo de setPuntos).
  onClic?: (indice: number) => void;
}

export interface CapaPuntos {
  setPuntos(puntos: PuntoCapa[]): void;
  // Punto resaltado con un anillo (o null).
  setSeleccion(indice: number | null): void;
  quitar(): void;
}

const CELDA = 46;
const TOPE_LAT = 85.05112878;

// Coordenadas "de mundo" de Web Mercator en [0, 1): con dos puntos de
// referencia del mapa, pasar a pixeles es lineal.
const mundoX = (lng: number) => (lng + 180) / 360;
const mundoY = (lat: number) => {
  const s = Math.sin((Math.max(-TOPE_LAT, Math.min(TOPE_LAT, lat)) * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};

interface Dibujado { x: number; y: number; r: number; indices: number[] }

export function crearCapaPuntos(map: google.maps.Map, opciones: OpcionesCapa): CapaPuntos {
  const radio = opciones.radio ?? 5;
  const agruparDesde = opciones.agruparDesde ?? 700;

  let wx = new Float64Array(0);
  let wy = new Float64Array(0);
  let tipos = new Uint8Array(0);
  let seleccion: number | null = null;
  let dibujados: Dibujado[] = [];
  let pendiente = 0;
  let manita = false;

  const canvas = document.createElement('canvas');
  canvas.style.position = 'absolute';
  canvas.style.pointerEvents = 'none';

  class Capa extends google.maps.OverlayView {
    onAdd() { this.getPanes()?.overlayLayer.appendChild(canvas); }
    onRemove() { canvas.remove(); }
    draw() { pintar(); }
  }
  const capa = new Capa();
  capa.setMap(map);

  function pintar() {
    const proj = capa.getProjection();
    const div = map.getDiv();
    const bounds = map.getBounds();
    if (!proj || !bounds) return;
    const ancho = div.clientWidth;
    const alto = div.clientHeight;
    const ne = bounds.getNorthEast();
    const sw = bounds.getSouthWest();
    const pNE = proj.fromLatLngToDivPixel(ne);
    const pSW = proj.fromLatLngToDivPixel(sw);
    if (!pNE || !pSW) return;
    // Pixeles por unidad de mundo y origen (esquina superior izquierda).
    const x0 = mundoX(sw.lng());
    let x1 = mundoX(ne.lng());
    if (x1 <= x0) x1 += 1;
    const escala = (pNE.x - pSW.x) / (x1 - x0);
    const origenX = x0;
    const origenY = mundoY(ne.lat());
    // El canvas cubre lo que se ve, con su esquina en la del mapa.
    const dpr = window.devicePixelRatio || 1;
    canvas.style.left = `${pSW.x}px`;
    canvas.style.top = `${pNE.y}px`;
    canvas.style.width = `${ancho}px`;
    canvas.style.height = `${alto}px`;
    if (canvas.width !== Math.round(ancho * dpr) || canvas.height !== Math.round(alto * dpr)) {
      canvas.width = Math.round(ancho * dpr);
      canvas.height = Math.round(alto * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, ancho, alto);

    // Puntos a la vista (con un margen para que no se corten en el borde).
    const m = radio * 2;
    const visibles: number[] = [];
    const xs = new Float32Array(wx.length);
    const ys = new Float32Array(wx.length);
    for (let i = 0; i < wx.length; i++) {
      let dx = wx[i] - origenX;
      if (dx < -0.5) dx += 1;
      const x = dx * escala;
      const y = (wy[i] - origenY) * escala;
      if (x < -m || y < -m || x > ancho + m || y > alto + m) continue;
      xs[i] = x; ys[i] = y;
      visibles.push(i);
    }

    dibujados = [];
    if (visibles.length > agruparDesde) {
      const celdas = new Map<number, number[]>();
      for (const i of visibles) {
        const k = Math.floor(ys[i] / CELDA) * 100000 + Math.floor(xs[i] / CELDA);
        const l = celdas.get(k);
        if (l) l.push(i); else celdas.set(k, [i]);
      }
      for (const indices of celdas.values()) {
        if (indices.length === 1) {
          const i = indices[0];
          dibujados.push({ x: xs[i], y: ys[i], r: radio, indices });
          continue;
        }
        let sx = 0; let sy = 0;
        for (const i of indices) { sx += xs[i]; sy += ys[i]; }
        const r = Math.min(CELDA / 2 - 2, 11 + Math.log10(indices.length) * 6);
        dibujados.push({ x: sx / indices.length, y: sy / indices.length, r, indices });
      }
    } else {
      for (const i of visibles) dibujados.push({ x: xs[i], y: ys[i], r: radio, indices: [i] });
    }

    ctx.lineWidth = 1.5;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const d of dibujados) {
      if (d.indices.length === 1) {
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
        ctx.fillStyle = opciones.colores[tipos[d.indices[0]]] ?? opciones.colores[0];
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.stroke();
        continue;
      }
      // Burbuja: color del tipo que más hay; borde del segundo si lo hay.
      const cuenta = new Array<number>(opciones.colores.length).fill(0);
      for (const i of d.indices) cuenta[tipos[i]]++;
      const orden = cuenta.map((n, t) => [n, t]).sort((a, b) => b[0] - a[0]);
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = opciones.colores[orden[0][1]];
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = 3;
      ctx.strokeStyle = orden[1] && orden[1][0] > 0 ? opciones.colores[orden[1][1]] : '#fff';
      ctx.stroke();
      ctx.lineWidth = 1.5;
      ctx.fillStyle = '#fff';
      ctx.font = `700 ${d.indices.length >= 1000 ? 10 : 11}px system-ui, sans-serif`;
      const n = d.indices.length;
      ctx.fillText(n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n), d.x, d.y + 0.5);
    }

    if (seleccion != null && seleccion < wx.length) {
      const d = dibujados.find((x) => x.indices.length === 1 && x.indices[0] === seleccion);
      if (d) {
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r + 5, 0, Math.PI * 2);
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#161a17';
        ctx.stroke();
      }
    }
  }

  function programar() {
    if (pendiente) return;
    pendiente = requestAnimationFrame(() => { pendiente = 0; pintar(); });
  }

  // Lo que está bajo el puntero, en px relativos al mapa.
  function tocado(ev: google.maps.MapMouseEvent): Dibujado | null {
    const dom = ev.domEvent as MouseEvent | TouchEvent | undefined;
    const p = dom && 'clientX' in dom ? { x: dom.clientX, y: dom.clientY }
      : dom && 'changedTouches' in dom && dom.changedTouches[0] ? { x: dom.changedTouches[0].clientX, y: dom.changedTouches[0].clientY } : null;
    if (!p) return null;
    const caja = map.getDiv().getBoundingClientRect();
    const x = p.x - caja.left;
    const y = p.y - caja.top;
    let mejor: Dibujado | null = null;
    let dMin = Infinity;
    for (const d of dibujados) {
      const dist = Math.hypot(d.x - x, d.y - y);
      // Un poco de holgura alrededor de los puntos chicos (dedos).
      if (dist <= Math.max(d.r + 4, 12) && dist < dMin) { dMin = dist; mejor = d; }
    }
    return mejor;
  }

  const escuchas = [
    map.addListener('bounds_changed', programar),
    map.addListener('click', (ev: google.maps.MapMouseEvent) => {
      const d = tocado(ev);
      if (!d) return;
      if (d.indices.length === 1) { opciones.onClic?.(d.indices[0]); return; }
      // Grupo: acercar a sus puntos.
      const b = new google.maps.LatLngBounds();
      for (const i of d.indices) b.extend(latLngDe(i));
      const zoom = map.getZoom() ?? 10;
      if (b.getNorthEast().equals(b.getSouthWest())) { map.setCenter(b.getCenter()); map.setZoom(Math.min(zoom + 3, 19)); }
      else map.fitBounds(b, 40);
    }),
    map.addListener('mousemove', (ev: google.maps.MapMouseEvent) => {
      const encima = !!tocado(ev);
      if (encima !== manita) { manita = encima; map.setOptions({ draggableCursor: encima ? 'pointer' : null }); }
    }),
  ];

  // De mundo a lat/lng (inversa de Mercator) para acercar a un grupo.
  function latLngDe(i: number): google.maps.LatLngLiteral {
    const lng = wx[i] * 360 - 180;
    const n = Math.PI - 2 * Math.PI * wy[i];
    const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
    return { lat, lng };
  }

  return {
    setPuntos(puntos) {
      wx = new Float64Array(puntos.length);
      wy = new Float64Array(puntos.length);
      tipos = new Uint8Array(puntos.length);
      puntos.forEach((p, i) => { wx[i] = mundoX(p.lng); wy[i] = mundoY(p.lat); tipos[i] = p.tipo ?? 0; });
      if (seleccion != null && seleccion >= puntos.length) seleccion = null;
      programar();
    },
    setSeleccion(i) { seleccion = i; programar(); },
    quitar() {
      if (pendiente) cancelAnimationFrame(pendiente);
      escuchas.forEach((e) => e.remove());
      map.setOptions({ draggableCursor: null });
      capa.setMap(null);
    },
  };
}
