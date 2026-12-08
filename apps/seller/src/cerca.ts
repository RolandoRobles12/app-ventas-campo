import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type LeadCercano, type Prospecto } from './api';
import { leadsVisitadosLocal, useCambiosDeRuta } from './offline';
import { distanciaMetros, type Posicion } from './ruta';

// "Cerca de ti": los prospectos de su territorio más cercanos a donde está.
// El territorio puede tener miles de negocios, así que nunca se baja
// completo: el servidor responde los N más cercanos a su ubicación. Se
// vuelve a pedir solo si se movió lo suficiente o pasó un rato, y la última
// respuesta queda en la tablet para cuando no hay señal (las distancias se
// recalculan con su ubicación actual).

const POR_PAGINA = 30;
const MAXIMO = 200;
// Se vuelve a pedir al moverse más de esto o después de este tiempo.
const MOVERSE_M = 250;
const VIGENCIA_MS = 10 * 60 * 1000;

interface Copia { lat: number; lng: number; en: number; limite: number; items: LeadCercano[]; hayMas: boolean; sinTerritorio: boolean }
const llave = (vendedorId: string) => `aviva.cerca.${vendedorId}`;

function leerCopia(vendedorId: string): Copia | null {
  try {
    const raw = localStorage.getItem(llave(vendedorId));
    return raw ? (JSON.parse(raw) as Copia) : null;
  } catch {
    return null;
  }
}

function guardarCopia(vendedorId: string, c: Copia) {
  try { localStorage.setItem(llave(vendedorId), JSON.stringify(c)); } catch { /* sin espacio: solo se pierde la copia */ }
}

// Un prospecto del territorio con la forma de los de su lista: así la fila,
// "Cómo llegar" y el registro de visita lo tratan igual.
export function leadAProspecto(l: Omit<LeadCercano, 'distanciaM'>, vendedorId: string): Prospecto {
  return {
    id: `lead:${l.id}`, leadId: l.id, vendedorId, negocioId: l.negocioId, nombre: l.nombre, direccion: l.direccion, giro: l.giro,
    telefono: l.telefono, lat: l.lat, lng: l.lng, origen: 'territorio', estado: 'por_visitar',
  };
}

// Los prospectos de la última copia, sin los que ya visitó en esta tablet.
export function leadsEnCopia(vendedorId: string): Prospecto[] {
  const visitados = leadsVisitadosLocal(vendedorId);
  return (leerCopia(vendedorId)?.items ?? []).map((l) => leadAProspecto(l, vendedorId)).filter((p) => !visitados.has(p.id));
}

// El prospecto del territorio de la última copia (al entrar por URL a su visita).
export function leadEnCopia(vendedorId: string, id: string): Prospecto | null {
  const l = leerCopia(vendedorId)?.items.find((x) => `lead:${x.id}` === id);
  return l ? leadAProspecto(l, vendedorId) : null;
}

export interface Cercanos {
  items: Prospecto[];
  hayMas: boolean;
  sinTerritorio: boolean;
  cargando: boolean;
  // Sin señal: es la última lista guardada.
  deCopia: boolean;
  verMas: () => void;
  recargar: () => void;
}

export function useCercanos(vendedorId: string | undefined, posicion: Posicion | null): Cercanos {
  const [copia, setCopia] = useState<Copia | null>(() => (vendedorId ? leerCopia(vendedorId) : null));
  const [cargando, setCargando] = useState(false);
  const [deCopia, setDeCopia] = useState(false);
  const [limite, setLimite] = useState(POR_PAGINA);
  const [forzar, setForzar] = useState(0);
  const cambios = useCambiosDeRuta();
  const enCurso = useRef(false);
  const ultimaForzada = useRef(0);
  const ultimoFallo = useRef(0);

  useEffect(() => {
    if (!vendedorId || !posicion || enCurso.current) return;
    const c = copia;
    const pedida = forzar !== ultimaForzada.current;
    const vieja = !c || Date.now() - c.en > VIGENCIA_MS;
    const masLarga = !!c && limite > c.limite && c.hayMas;
    const movido = c ? distanciaMetros(c, posicion) >= MOVERSE_M : true;
    if (!pedida && !vieja && !masLarga && !movido) return;
    // Si el último intento falló (sin señal), no se reintenta en cada lectura del GPS.
    if (!pedida && Date.now() - ultimoFallo.current < 60_000) return;
    ultimaForzada.current = forzar;
    enCurso.current = true;
    setCargando(true);
    const punto = { lat: posicion.lat, lng: posicion.lng };
    api.leadsCerca(vendedorId, punto, limite)
      .then((r) => {
        const nueva: Copia = { ...punto, en: Date.now(), limite, items: r.items, hayMas: r.hayMas, sinTerritorio: r.sinTerritorio };
        guardarCopia(vendedorId, nueva);
        setCopia(nueva);
        setDeCopia(false);
      })
      // Sin señal se queda la última lista; se reintenta al moverse o al
      // tocar "Actualizar".
      .catch(() => { ultimoFallo.current = Date.now(); setDeCopia(true); })
      .finally(() => { enCurso.current = false; setCargando(false); });
  }, [vendedorId, posicion, limite, forzar, copia]);

  const items = useMemo(() => {
    if (!vendedorId || !copia) return [];
    const visitados = leadsVisitadosLocal(vendedorId);
    return copia.items.map((l) => leadAProspecto(l, vendedorId)).filter((p) => !visitados.has(p.id));
    // `cambios`: una visita recién registrada lo quita de la lista.
  }, [vendedorId, copia, cambios]); // eslint-disable-line react-hooks/exhaustive-deps

  const verMas = useCallback(() => setLimite((n) => Math.min(MAXIMO, n + POR_PAGINA)), []);
  const recargar = useCallback(() => setForzar((n) => n + 1), []);

  return {
    items, hayMas: !!copia?.hayMas && limite < MAXIMO, sinTerritorio: !!copia?.sinTerritorio,
    cargando, deCopia: deCopia && !!copia, verMas, recargar,
  };
}
