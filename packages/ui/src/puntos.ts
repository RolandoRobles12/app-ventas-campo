// Capa de puntos para mapas con miles de negocios (territorios de varios
// municipios). Un marcador de Google por negocio se vuelve lento arriba de
// unos cientos, así que aquí todo se pinta en un solo <canvas>:
//
// - Con pocos puntos a la vista se dibuja cada uno.
// - Con muchos, se agrupan: cada grupo es una burbuja con el número (más
//   grande entre más negocios tiene) y un anillo con la parte de cada tipo
//   (p. ej. cuántos ya se visitaron). Tocarla acerca el mapa a ese grupo.
// - Los grupos se calculan una vez por nivel de zoom, en coordenadas del
//   mundo y no de la pantalla: al arrastrar el mapa no cambian ni brincan, y
//   ninguna burbuja se encima con otra.
// - El canvas es más grande que el mapa (un margen por lado) y se mueve solo
//   con el mapa: al arrastrar no se vuelve a pintar hasta acercarse a su
//   orilla, y no se ve dónde termina.
//
// El canvas no recibe el mouse (pointer-events: none): el clic y el cursor
// salen de los eventos del mapa, así arrastrar el mapa sigue igual.

export interface PuntoCapa {
  lat: number;
  lng: number;
  // Índice en `colores` (p. ej. 0 = por visitar, 1 = visitado).
  tipo?: number;
  // Cuántos negocios representa (un resumen por zona): se dibuja como
  // burbuja con ese número y tocarlo acerca el mapa. Por omisión, 1.
  peso?: number;
}

export interface OpcionesCapa {
  // Color de cada tipo de punto.
  colores: string[];
  // Radio de un punto suelto, en px de pantalla.
  radio?: number;
  // A partir de cuántos puntos a la vista se agrupan (también se agrupan si
  // están tan juntos que se enciman).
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

// Distancia (px) dentro de la que los puntos se juntan en un grupo.
const DISTANCIA_GRUPO = 72;
// Desde este zoom (calles) ya no se agrupa: se ve cada negocio.
const ZOOM_SIN_GRUPOS = 17;
// Margen del canvas alrededor del mapa, en fracción de su tamaño. El navegador
// compone el canvas completo en cada cuadro del arrastre: con medio mapa de
// margen y resolución 1.5 eran ~7 millones de px y el arrastre iba a ~8
// cuadros por segundo en una tablet lenta; así va a ~60. Al alejar con el
// botón (un nivel) se alcanza a ver la orilla un instante, hasta que termina.
const MARGEN = 0.3;
// Tope de resolución del canvas (se ve nítido y pesa 2.25 veces menos que a 2×).
const DPR_MAX = 1.25;
const TOPE_LAT = 85.05112878;

// Coordenadas "de mundo" de Web Mercator en [0, 1): con dos puntos de
// referencia del mapa, pasar a pixeles es lineal.
const mundoX = (lng: number) => (lng + 180) / 360;
const mundoY = (lat: number) => {
  const s = Math.sin((Math.max(-TOPE_LAT, Math.min(TOPE_LAT, lat)) * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};

// Un grupo, en px del mundo al zoom con que se calculó; `n` = negocios.
interface Grupo { x: number; y: number; r: number; n: number; indices: number[] }
// Lo pintado, en px del mapa (para saber qué se tocó).
interface Dibujado { x: number; y: number; r: number; n: number; indices: number[] }

const radioGrupo = (n: number) => Math.min(27, 13 + Math.log10(n) * 4.2);

export function crearCapaPuntos(map: google.maps.Map, opciones: OpcionesCapa): CapaPuntos {
  const radio = opciones.radio ?? 5;
  const agruparDesde = opciones.agruparDesde ?? 700;

  let wx = new Float64Array(0);
  let wy = new Float64Array(0);
  let tipos = new Uint8Array(0);
  let pesos = new Float64Array(0);
  let conPesos = false;
  let seleccion: number | null = null;
  let dibujados: Dibujado[] = [];
  let grupos: { escala: number; lista: Grupo[] } | null = null;
  let zoomPintado: number | undefined;
  // Dónde quedó la vista al pintar (px del mapa) y el margen pintado alrededor.
  let pintadoEn: { x: number; y: number; ancho: number; alto: number; mx: number; my: number } | null = null;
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

  // Agrupa todos los puntos a una escala: el primero sin grupo abre uno y se
  // lleva a los que están a menos de DISTANCIA_GRUPO; luego se juntan las
  // burbujas que aun así se tocarían. Con una rejilla, cuesta unos ms para
  // decenas de miles de puntos.
  function agrupar(escala: number): Grupo[] {
    const n = wx.length;
    const d = DISTANCIA_GRUPO;
    const px = new Float64Array(n);
    const py = new Float64Array(n);
    const celdas = new Map<string, number[]>();
    for (let i = 0; i < n; i++) {
      px[i] = wx[i] * escala;
      py[i] = wy[i] * escala;
      const k = `${Math.floor(px[i] / d)},${Math.floor(py[i] / d)}`;
      const l = celdas.get(k);
      if (l) l.push(i); else celdas.set(k, [i]);
    }
    const asignado = new Uint8Array(n);
    const lista: Grupo[] = [];
    for (let i = 0; i < n; i++) {
      if (asignado[i]) continue;
      const cx = Math.floor(px[i] / d);
      const cy = Math.floor(py[i] / d);
      const indices: number[] = [];
      let sx = 0; let sy = 0; let suma = 0;
      for (let a = -1; a <= 1; a++) {
        for (let b = -1; b <= 1; b++) {
          const l = celdas.get(`${cx + a},${cy + b}`);
          if (!l) continue;
          for (const j of l) {
            if (asignado[j]) continue;
            const dx = px[j] - px[i];
            const dy = py[j] - py[i];
            if (dx * dx + dy * dy > d * d) continue;
            asignado[j] = 1;
            indices.push(j);
            sx += px[j] * pesos[j]; sy += py[j] * pesos[j]; suma += pesos[j];
          }
        }
      }
      lista.push({ x: sx / suma, y: sy / suma, r: radioGrupo(suma), n: suma, indices });
    }

    // Los centros se mueven hacia sus puntos: junta los que quedaron encimados.
    lista.sort((a, b) => b.n - a.n);
    const vivos = Array.from({ length: lista.length }, () => true);
    const rejilla = new Map<string, number[]>();
    const llave = (g: Grupo) => `${Math.floor(g.x / d)},${Math.floor(g.y / d)}`;
    lista.forEach((g, i) => { const k = llave(g); const l = rejilla.get(k); if (l) l.push(i); else rejilla.set(k, [i]); });
    for (let i = 0; i < lista.length; i++) {
      if (!vivos[i]) continue;
      const g = lista[i];
      const cx = Math.floor(g.x / d);
      const cy = Math.floor(g.y / d);
      for (let a = -1; a <= 1; a++) {
        for (let b = -1; b <= 1; b++) {
          for (const j of rejilla.get(`${cx + a},${cy + b}`) ?? []) {
            if (j === i || !vivos[j]) continue;
            const h = lista[j];
            if (Math.hypot(h.x - g.x, h.y - g.y) >= g.r + h.r + 3) continue;
            // Se queda con la posición del más grande (está ordenado).
            vivos[j] = false;
            g.indices = g.indices.concat(h.indices);
            g.n += h.n;
            g.r = radioGrupo(g.n);
          }
        }
      }
    }
    return lista.filter((_, i) => vivos[i]);
  }

  function pintar() {
    const proj = capa.getProjection();
    const div = map.getDiv();
    const bounds = map.getBounds();
    if (!proj || !bounds) return;
    zoomPintado = map.getZoom();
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
    const origenX = x0 * escala;
    const origenY = mundoY(ne.lat()) * escala;

    // El canvas cubre el mapa y medio mapa más por cada lado.
    const mx = Math.round(ancho * MARGEN);
    const my = Math.round(alto * MARGEN);
    const cw = ancho + mx * 2;
    const ch = alto + my * 2;
    const dpr = Math.min(window.devicePixelRatio || 1, DPR_MAX);
    pintadoEn = { x: pSW.x, y: pNE.y, ancho, alto, mx, my };
    canvas.style.left = `${pSW.x - mx}px`;
    canvas.style.top = `${pNE.y - my}px`;
    canvas.style.width = `${cw}px`;
    canvas.style.height = `${ch}px`;
    if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
      canvas.width = Math.round(cw * dpr);
      canvas.height = Math.round(ch * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    // A partir de aquí se dibuja en px del mapa (0,0 = su esquina).
    ctx.translate(mx, my);

    const dentro = (x: number, y: number, r: number) => x >= -mx - r && y >= -my - r && x <= ancho + mx + r && y <= alto + my + r;
    const visible = (x: number, y: number) => x >= 0 && y >= 0 && x <= ancho && y <= alto;

    // ¿Cuántos se ven? Con pocos (o muy cerca) se dibuja cada uno; se agrupan
    // si son muchos o tantos para el espacio que se enciman, o si hay
    // resúmenes por zona.
    let aLaVista = 0;
    for (let i = 0; i < wx.length; i++) if (visible(wx[i] * escala - origenX, wy[i] * escala - origenY)) aLaVista++;
    const caben = (ancho * alto) / (DISTANCIA_GRUPO * DISTANCIA_GRUPO) * 1.5;
    const agrupados = (conPesos || aLaVista > Math.min(agruparDesde, caben)) && (map.getZoom() ?? 0) < ZOOM_SIN_GRUPOS;

    dibujados = [];
    if (agrupados) {
      if (!grupos || Math.abs(grupos.escala - escala) / escala > 1e-6) grupos = { escala, lista: agrupar(escala) };
      for (const g of grupos.lista) {
        const x = g.x - origenX;
        const y = g.y - origenY;
        if (!dentro(x, y, g.r + 6)) continue;
        dibujados.push({ x, y, r: g.n === 1 ? radio : g.r, n: g.n, indices: g.indices });
      }
    } else {
      for (let i = 0; i < wx.length; i++) {
        const x = wx[i] * escala - origenX;
        const y = wy[i] * escala - origenY;
        if (dentro(x, y, radio)) dibujados.push({ x, y, r: pesos[i] === 1 ? radio : radioGrupo(pesos[i]), n: pesos[i], indices: [i] });
      }
    }

    // Primero los puntos sueltos y luego las burbujas (encima).
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#fff';
    for (const d of dibujados) {
      if (d.n !== 1) continue;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      ctx.fillStyle = opciones.colores[tipos[d.indices[0]]] ?? opciones.colores[0];
      ctx.fill();
      ctx.stroke();
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const d of dibujados) {
      if (d.n === 1) continue;
      const cuenta = Array.from({ length: opciones.colores.length }, () => 0);
      for (const i of d.indices) cuenta[tipos[i]] = (cuenta[tipos[i]] ?? 0) + pesos[i];
      const principal = cuenta.indexOf(Math.max(...cuenta));
      const color = opciones.colores[principal] ?? opciones.colores[0];

      // Halo suave y anillo con la parte de cada tipo.
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r + 6, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,.55)';
      ctx.fill();
      let inicio = -Math.PI / 2;
      ctx.lineWidth = 4;
      cuenta.forEach((c, t) => {
        if (!c) return;
        const fin = inicio + (c / d.n) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r + 3.5, inicio, fin);
        ctx.strokeStyle = opciones.colores[t] ?? color;
        ctx.globalAlpha = 0.5;
        ctx.stroke();
        ctx.globalAlpha = 1;
        inicio = fin;
      });

      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#fff';
      ctx.stroke();

      const n = Math.round(d.n);
      const texto = n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1).replace('.0', '')}k` : String(n);
      ctx.fillStyle = '#fff';
      ctx.font = `700 ${texto.length >= 4 ? 11.5 : 12.5}px system-ui, -apple-system, "Segoe UI", sans-serif`;
      ctx.fillText(texto, d.x, d.y + 0.5);
    }

    if (seleccion != null && seleccion < wx.length) {
      const d = dibujados.find((x) => x.n === 1 && x.indices[0] === seleccion);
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
    // Lo pintado está en px del mapa de cuando se pintó; si se movió desde
    // entonces (no se repinta en cada cuadro), se corrige.
    const corr = corrimiento();
    const x = p.x - caja.left + corr.x;
    const y = p.y - caja.top + corr.y;
    let mejor: Dibujado | null = null;
    let dMin = Infinity;
    for (const d of dibujados) {
      const dist = Math.hypot(d.x - x, d.y - y);
      // Un poco de holgura alrededor de los puntos chicos (dedos).
      if (dist <= Math.max(d.r + 4, 12) && dist < dMin) { dMin = dist; mejor = d; }
    }
    return mejor;
  }

  // Cuánto se movió la vista desde que se pintó (px).
  function corrimiento(): { x: number; y: number } {
    const proj = capa.getProjection();
    const bounds = map.getBounds();
    if (!pintadoEn || !proj || !bounds || map.getZoom() !== zoomPintado) return { x: 0, y: 0 };
    const pNE = proj.fromLatLngToDivPixel(bounds.getNorthEast());
    const pSW = proj.fromLatLngToDivPixel(bounds.getSouthWest());
    if (!pNE || !pSW) return { x: 0, y: 0 };
    return { x: pSW.x - pintadoEn.x, y: pNE.y - pintadoEn.y };
  }

  // Al arrastrar, el canvas se mueve solo junto con el mapa: volver a pintarlo
  // en cada cuadro es lo que hacía lento el arrastre. Solo se pinta cuando la
  // vista se acerca al borde de lo pintado (o cambió de tamaño).
  function alMoverse() {
    // Durante la animación del zoom Google escala el canvas: se pinta al terminar.
    if (map.getZoom() !== zoomPintado || !pintadoEn) return;
    const div = map.getDiv();
    if (div.clientWidth !== pintadoEn.ancho || div.clientHeight !== pintadoEn.alto) { programar(); return; }
    const c = corrimiento();
    if (Math.abs(c.x) > pintadoEn.mx * 0.6 || Math.abs(c.y) > pintadoEn.my * 0.6) programar();
  }

  const escuchas = [
    map.addListener('bounds_changed', alMoverse),
    map.addListener('idle', programar),
    map.addListener('click', (ev: google.maps.MapMouseEvent) => {
      const d = tocado(ev);
      if (!d) return;
      if (d.n === 1) { opciones.onClic?.(d.indices[0]); return; }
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
      pesos = new Float64Array(puntos.length);
      conPesos = false;
      puntos.forEach((p, i) => {
        wx[i] = mundoX(p.lng); wy[i] = mundoY(p.lat); tipos[i] = p.tipo ?? 0;
        pesos[i] = p.peso && p.peso > 0 ? p.peso : 1;
        if (pesos[i] !== 1) conPesos = true;
      });
      if (seleccion != null && seleccion >= puntos.length) seleccion = null;
      grupos = null;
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
