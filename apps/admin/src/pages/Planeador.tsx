import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, type DescartesRuta, type EstadoRuta, type ItemRuta, type Prospecto, type RutaConfig, type RutaGenerada, type Vendedor, type ZonaRestringida } from '../api';
import { useFilters } from '../filters';
import { useToast } from '../toast';
import { PlaceAutocompleteInput } from '../components/PlaceAutocompleteInput';
import { DIA_COLORES, NARANJA_DIA, PlannerMap, ROJO_PROHIBIDA, ZONA_COLORES, type LatLng } from '../components/PlannerMap';
import { ZonasProhibidas, type ZonaEnEdicion } from '../components/ZonasProhibidas';
import { centroDeParadas, centroide, conCentro, dentroDeAlguna, distanciaKm, insertarBarato, kmRecorrido } from '../lib/zonas';
import { Aviso, Avatar, Modal, boton } from '../components/ui';
import { prodBadgeStyle } from '../badges';
import { diaSemana, etiquetaDia, siguienteDiaDeTrabajo, sumarDias, toISODate } from '../lib/dateRanges';

// Planeador de la ruta de un vendedor: tres decisiones (zona, giros, ritmo)
// y un botón. El servidor busca los negocios en el DENUE, los ordena en un
// recorrido corto y los reparte por día; aquí solo se revisa y se publica.
// La zona puede juntar varias zonas vecinas, y aparte se marcan las zonas
// donde el vendedor no puede ir.

const DIAS_SEMANA = [
  { v: 1, l: 'L' }, { v: 2, l: 'M' }, { v: 3, l: 'M' }, { v: 4, l: 'J' }, { v: 5, l: 'V' }, { v: 6, l: 'S' }, { v: 0, l: 'D' },
];
const NOMBRE_DIA = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const DURACIONES = [{ v: 1, l: '1 semana' }, { v: 2, l: '2 semanas' }, { v: 3, l: '3 semanas' }, { v: 4, l: '1 mes' }];

function fechasDeTrabajo(inicio: string, semanas: number, dias: number[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < semanas * 7; i++) {
    const f = sumarDias(inicio, i);
    if (dias.includes(diaSemana(f))) out.push(f);
  }
  return out;
}

const textoRadio = (m: number) => (m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1)} km`);
const MAX_ZONAS = 4;
// Un día cuyo recorrido (en línea recta) pasa de esto se marca como largo.
const DIA_LARGO_KM = 8;
const textoKm = (km: number) => (km < 10 ? km.toFixed(1) : String(Math.round(km)));

// La vista previa, día por día y en orden de visita.
function agrupar(items: ItemRuta[]): Map<string, ItemRuta[]> {
  const m = new Map<string, ItemRuta[]>();
  for (const i of items) m.set(i.fechaPlan, [...(m.get(i.fechaPlan) ?? []), i]);
  m.forEach((l) => l.sort((a, b) => a.orden - b.orden));
  return m;
}
// De vuelta a una lista, con cada parada numerada según su lugar en el día.
const aplanar = (m: Map<string, ItemRuta[]>): ItemRuta[] =>
  [...m.entries()].flatMap(([fecha, l]) => l.map((i, j) => ({ ...i, fechaPlan: fecha, orden: j + 1 })));

// Qué tanto pesa cada motivo de descarte, en palabras y con la sugerencia
// que de verdad ayuda (ampliar el radio no sirve si la zona ya es de otro).
function explicarDescartes(d: DescartesRuta, producto: string): { partes: string[]; sugerencia: string } {
  const partes = [
    d.otroPromotor ? `${d.otroPromotor} ya los trae otro promotor de ${producto}` : '',
    d.yaEnSuRuta ? `${d.yaEnSuRuta} ya están en su ruta` : '',
    d.visitadoReciente ? `${d.visitadoReciente} se visitaron en los últimos 90 días` : '',
    d.zonaProhibida ? `${d.zonaProhibida} caen donde no puede ir` : '',
    d.quitadoEnVistaPrevia ? `${d.quitadoEnVistaPrevia} los quitaste de la vista previa` : '',
  ].filter(Boolean);
  const mayor = Math.max(d.otroPromotor, d.yaEnSuRuta, d.visitadoReciente, d.zonaProhibida);
  const sugerencia = !mayor ? 'El DENUE ya no tiene más negocios de esos giros en la zona: amplía el radio, junta otra zona vecina, agrega giros o baja las visitas por día.'
    : mayor === d.otroPromotor ? 'La zona ya la están trabajando otros promotores: ampliar el radio ayuda poco; mejor junta una zona vecina o cambia de zona.'
      : mayor === d.yaEnSuRuta ? 'Mucho de la zona ya está en su ruta: elige "empezar de cero" en el paso 4 o junta otra zona vecina.'
        : mayor === d.visitadoReciente ? 'La zona se trabajó en los últimos 3 meses: junta una zona vecina, cambia de zona o agrega giros.'
          : 'Buena parte cae en zonas donde no puede ir: mueve la zona o revisa esas zonas.';
  return { partes, sugerencia };
}

// Una zona de la ruta: círculo (buscador o clic + radio) o contorno dibujado
// (poligono != null, aunque esté vacío mientras se marcan las esquinas).
interface Area {
  etiqueta: string;
  centro: LatLng | null;
  radio: number;
  poligono: LatLng[] | null;
}
const areaVacia = (dibujada = false, radio = 2000): Area => ({ etiqueta: '', centro: null, radio, poligono: dibujada ? [] : null });
const areaLista = (a: Area) => (a.poligono ? a.poligono.length >= 3 : !!a.centro || !!a.etiqueta.trim());

interface Config {
  zonas: Area[];
  giros: string[];
  visitasPorDia: number;
  propiosPorDia: number;
  dias: number[];
  semanas: number;
  inicio: string;
  reemplazar: boolean;
}

function configInicial(v: Vendedor, girosProducto: string[], estado: EstadoRuta | undefined): Config {
  const rc = v.rutaConfig;
  const dias = rc?.dias ?? [1, 2, 3, 4, 5, 6];
  const hoy = toISODate(new Date());
  const inicio = siguienteDiaDeTrabajo(estado?.hasta && estado.hasta >= hoy ? sumarDias(estado.hasta, 1) : hoy, dias);
  const girosPrevios = (rc?.giros ?? v.giros).filter(Boolean);
  const anteriores = v.rutaAnterior?.poligonos?.filter((p) => p.length >= 3) ?? [];
  const zonas: Area[] = rc?.zonas.length
    ? rc.zonas.map((z) => ({ etiqueta: z.etiqueta, centro: z.lat != null && z.lng != null ? { lat: z.lat, lng: z.lng } : null, radio: z.radioMetros, poligono: z.poligono }))
    : anteriores.length
      ? anteriores.map((p, i) => ({ ...areaVacia(true), etiqueta: i === 0 ? v.rutaAnterior?.etiqueta ?? '' : '', poligono: p }))
      : [{ ...areaVacia(), etiqueta: v.rutaAnterior?.etiqueta ?? '' }];
  return {
    zonas,
    giros: girosPrevios.length ? girosPrevios : girosProducto,
    visitasPorDia: rc?.visitasPorDia ?? 10,
    propiosPorDia: rc?.propiosPorDia ?? 0,
    dias,
    semanas: rc?.semanas ?? 1,
    inicio,
    reemplazar: false,
  };
}

function aRutaConfig(c: Config): RutaConfig {
  return {
    zonas: c.zonas.filter(areaLista).map((a) => ({
      etiqueta: a.etiqueta.trim(), lat: a.poligono ? null : a.centro?.lat ?? null, lng: a.poligono ? null : a.centro?.lng ?? null,
      radioMetros: a.radio, poligono: a.poligono,
    })),
    giros: c.giros, visitasPorDia: c.visitasPorDia, propiosPorDia: c.propiosPorDia, dias: c.dias, semanas: c.semanas,
  };
}

export function Planeador() {
  const { vendedorId } = useParams();
  const navigate = useNavigate();
  const { productos, vendedores, reload } = useFilters();
  const { showToast } = useToast();

  const [vendedor, setVendedor] = useState<Vendedor | null>(null);
  const [estado, setEstado] = useState<EstadoRuta | undefined>();
  const [pendientes, setPendientes] = useState<Prospecto[]>([]);
  const [girosDisponibles, setGirosDisponibles] = useState<string[]>([]);
  const [status, setStatus] = useState<{ denue: boolean; googleMaps: boolean } | null>(null);
  const [c, setC] = useState<Config | null>(null);
  const [areaActiva, setAreaActiva] = useState(0);
  const [verMasGiros, setVerMasGiros] = useState(false);
  const [zonasR, setZonasR] = useState<ZonaRestringida[]>([]);
  const [editandoR, setEditandoR] = useState<ZonaEnEdicion | null>(null);
  const [eligiendoR, setEligiendoR] = useState(false);

  const [generando, setGenerando] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<(RutaGenerada & { configUsada: string }) | null>(null);
  const [items, setItems] = useState<ItemRuta[]>([]);
  const [diaSel, setDiaSel] = useState<string | null>(null);
  const [encuadrar, setEncuadrar] = useState(0);
  const [publicando, setPublicando] = useState(false);
  const [manual, setManual] = useState<{ nombre: string; direccion: string; fecha: string; lugar: LatLng | null }>({ nombre: '', direccion: '', fecha: '', lugar: null });
  const refPreview = useRef<HTMLElement>(null);
  // Ediciones a mano de la vista previa: para deshacer, y para que volver a
  // generar no traiga de vuelta lo que se quitó.
  const [historial, setHistorial] = useState<ItemRuta[][]>([]);
  const [quitados, setQuitados] = useState<string[]>([]);
  // Con vista previa, la zona queda fija en el mapa hasta que se pida editarla.
  const [zonaDesbloqueada, setZonaDesbloqueada] = useState(false);
  const [avisoBloqueo, setAvisoBloqueo] = useState(0);
  const [confirmar, setConfirmar] = useState<'publicar' | 'regenerar' | null>(null);
  const [rellenando, setRellenando] = useState(false);
  const busqueda = useRef<AbortController | null>(null);
  const [segundos, setSegundos] = useState(0);

  useEffect(() => {
    if (!generando) return;
    setSegundos(0);
    const t = setInterval(() => setSegundos((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [generando]);
  useEffect(() => {
    if (!avisoBloqueo) return;
    const t = setTimeout(() => setAvisoBloqueo(0), 2500);
    return () => clearTimeout(t);
  }, [avisoBloqueo]);
  useEffect(() => () => busqueda.current?.abort(), []);

  useEffect(() => {
    if (!vendedorId) return;
    Promise.all([
      api.vendedor(vendedorId),
      api.rutasEstado({ vendedorIds: [vendedorId] }).then((r) => r.items[0]).catch(() => undefined),
      api.prospectos(vendedorId).then((l) => l.filter((p) => p.estado === 'por_visitar')).catch(() => [] as Prospecto[]),
    ]).then(([v, e, p]) => {
      setVendedor(v);
      setEstado(e);
      setPendientes(p);
    }).catch((err) => setError(err.message || 'No se pudo cargar el vendedor'));
    api.equipo().then((e) => setGirosDisponibles(e.girosDisponibles)).catch(() => {});
    api.rutasStatus().then(setStatus).catch(() => {});
    recargarZonasR();
  }, [vendedorId]); // eslint-disable-line react-hooks/exhaustive-deps

  const recargarZonasR = () => api.zonasRestringidas().then(setZonasR).catch(() => {});
  const suyasR = useMemo(() => zonasR.filter((z) => vendedorId && z.vendedorIds.includes(vendedorId)), [zonasR, vendedorId]);
  // Una zona restringida nueva quita (en el servidor) los pendientes que
  // quedaron dentro; aquí se quitan también de la vista previa y del mapa.
  const alCambiarZonasR = () => {
    if (!vendedorId) return;
    api.prospectos(vendedorId).then((l) => setPendientes(l.filter((p) => p.estado === 'por_visitar'))).catch(() => {});
    api.zonasRestringidas().then((todas) => {
      const fuera = todas.filter((z) => z.vendedorIds.includes(vendedorId)).map((z) => z.puntos);
      setItems((prev) => {
        const quedan = prev.filter((i) => !dentroDeAlguna(i, fuera));
        if (quedan.length === prev.length) return prev;
        // Se renumeran las paradas de cada día.
        const porDia = new Map<string, number>();
        return quedan.sort((a, b) => a.fechaPlan.localeCompare(b.fechaPlan) || a.orden - b.orden)
          .map((i) => { const n = (porDia.get(i.fechaPlan) ?? 0) + 1; porDia.set(i.fechaPlan, n); return { ...i, orden: n }; });
      });
    }).catch(() => {});
  };

  const producto = productos.find((p) => p.id === vendedor?.productoId);
  const girosProducto = producto?.giros ?? [];

  useEffect(() => {
    if (vendedor && !c) {
      setC(configInicial(vendedor, girosProducto, estado));
      setEncuadrar((n) => n + 1);
    }
  }, [vendedor, estado]); // eslint-disable-line react-hooks/exhaustive-deps

  // Si el catálogo de productos llegó después que el vendedor, se preseleccionan
  // los giros de su producto.
  useEffect(() => {
    if (c && !c.giros.length && girosProducto.length) setC({ ...c, giros: girosProducto });
  }, [girosProducto.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const fechas = useMemo(() => (c ? fechasDeTrabajo(c.inicio, c.semanas, c.dias) : []), [c]);
  const configActual = c ? JSON.stringify({ ...aRutaConfig(c), inicio: c.inicio, reemplazar: c.reemplazar }) : '';
  const desactualizada = !!preview && preview.configUsada !== configActual;

  const existentes = useMemo(() => (c?.reemplazar ? [] : pendientes)
    .filter((p) => p.lat != null && p.lng != null)
    .map((p) => ({ lat: p.lat!, lng: p.lng!, nombre: p.nombre })), [pendientes, c?.reemplazar]);
  // Cada día de la vista previa con su color (el mismo en la lista y en el mapa).
  const colorDia = useMemo(() => {
    const m = new Map<string, string>();
    (preview?.fechas ?? []).forEach((f, i) => m.set(f, DIA_COLORES[i % DIA_COLORES.length]));
    return m;
  }, [preview]);
  const puntosPreview = useMemo(() => items.filter((i) => i.lat != null && i.lng != null)
    .map((i) => ({
      lat: i.lat!, lng: i.lng!, nombre: i.nombre, fechaPlan: i.fechaPlan, orden: i.orden,
      color: colorDia.get(i.fechaPlan) ?? DIA_COLORES[0], titulo: `${etiquetaDia(i.fechaPlan, false)} · parada ${i.orden} · ${i.nombre}`,
    })), [items, colorDia]);
  const porDia = useMemo(() => {
    const m = new Map<string, ItemRuta[]>();
    for (const f of preview?.fechas ?? []) m.set(f, []);
    agrupar(items).forEach((l, f) => m.set(f, l));
    return [...m.entries()].map(([f, l]) => ({ fecha: f, lista: l, km: kmRecorrido(l) }));
  }, [items, preview]);

  if (error && !vendedor) return <Aviso tono="error">{error}</Aviso>;
  if (!vendedor || !c) return <div style={{ padding: 30, color: '#8a978f' }}>Cargando planeador…</div>;

  const set = (patch: Partial<Config>) => setC((prev) => (prev ? { ...prev, ...patch } : prev));
  const setArea = (i: number, cambio: Partial<Area>) => setC((prev) => (prev ? { ...prev, zonas: prev.zonas.map((a, j) => (j === i ? { ...a, ...cambio } : a)) } : prev));
  const agregarArea = (dibujada: boolean) => {
    set({ zonas: [...c.zonas, areaVacia(dibujada, c.zonas[c.zonas.length - 1]?.radio)] });
    setAreaActiva(c.zonas.length);
  };
  const quitarArea = (i: number) => {
    set({ zonas: c.zonas.filter((_, j) => j !== i) });
    setAreaActiva((a) => Math.max(0, a > i ? a - 1 : Math.min(a, c.zonas.length - 2)));
  };
  const zonaLista = c.zonas.some(areaLista);
  const zonasIncompletas = c.zonas.some((a) => a.poligono && a.poligono.length > 0 && a.poligono.length < 3);
  const listo = zonaLista && !zonasIncompletas && c.giros.length > 0 && fechas.length > 0 && !editandoR;
  const deRuta = c.visitasPorDia - c.propiosPorDia;
  // Por qué todavía no se puede generar, dicho en palabras (un botón apagado
  // sin explicación solo confunde).
  const porQueNoListo = editandoR ? 'Guarda o cancela la zona donde no puede ir para generar la ruta.'
    : zonasIncompletas ? 'Marca al menos 3 esquinas en cada zona dibujada.'
      : !zonaLista ? 'Elige la zona en el paso 1.'
        : !c.giros.length ? 'Elige al menos un giro.'
          : !fechas.length ? 'Elige al menos un día de trabajo.' : '';
  const primerCentro = c.zonas.map((a) => a.poligono?.length ? centroide(a.poligono) : a.centro).find(Boolean) ?? null;
  const todosLosGiros = [...new Set([...girosProducto, ...girosDisponibles, ...c.giros])];
  const girosVisibles = verMasGiros ? todosLosGiros : [...new Set([...girosProducto, ...c.giros])];

  // Negocios por día que debe traer la vista previa (con el ritmo con que se generó).
  const metaDia = preview?.fechas.length ? Math.round(preview.necesarios / preview.fechas.length) : deRuta;
  const manuales = items.filter((i) => i.manual);
  const editada = historial.length > 0;

  const generar = async () => {
    setConfirmar(null);
    busqueda.current?.abort();
    const control = new AbortController();
    busqueda.current = control;
    setGenerando(true);
    setError('');
    try {
      const r = await api.generarRuta(vendedor.id, { config: aRutaConfig(c), inicio: c.inicio, reemplazarPendientes: c.reemplazar, excluir: quitados }, control.signal);
      // Lo agregado a mano se conserva: en su mismo día si sigue en el periodo,
      // si no en el primero.
      const dias = agrupar(r.items);
      for (const f of r.fechas) if (!dias.has(f)) dias.set(f, []);
      for (const m of manuales) {
        const f = dias.has(m.fechaPlan) ? m.fechaPlan : r.fechas[0];
        if (f) dias.set(f, insertarBarato(dias.get(f)!, [{ ...m, fechaPlan: f }]));
      }
      const nuevos = aplanar(dias);
      setPreview({ ...r, configUsada: configActual });
      setItems(nuevos);
      setHistorial([]);
      setZonaDesbloqueada(false);
      setDiaSel(r.fechas[0] ?? null);
      setManual((m) => ({ ...m, fecha: r.fechas[0] ?? '' }));
      setEncuadrar((n) => n + 1);
      setTimeout(() => refPreview.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
      if (!nuevos.length) setError('El DENUE no encontró negocios nuevos con esos giros en esa zona. Prueba con un radio más grande, otra zona vecina u otros giros.');
    } catch (err: any) {
      if (err?.name === 'AbortError') showToast('Búsqueda cancelada');
      else setError(err.message || 'No se pudo generar la ruta');
    } finally {
      if (busqueda.current === control) {
        busqueda.current = null;
        setGenerando(false);
      }
    }
  };
  const cancelarBusqueda = () => busqueda.current?.abort();
  // Volver a generar descarta los cambios de día y de orden: se avisa antes.
  const pedirGenerar = () => (preview && editada ? setConfirmar('regenerar') : generar());

  const publicar = async () => {
    if (!preview) return;
    setConfirmar(null);
    setPublicando(true);
    try {
      const r = await api.publicarRuta(vendedor.id, {
        config: aRutaConfig(c), inicio: c.inicio, items, reemplazarPendientes: c.reemplazar, centros: preview.centros,
      });
      reload();
      showToast(`Ruta de ${vendedor.nombre} publicada · ${r.creados} negocios${r.desde ? ` del ${etiquetaDia(r.desde, false)} al ${etiquetaDia(r.hasta!, false)}` : ''}${r.eliminados ? ` · se quitaron ${r.eliminados} pendientes anteriores` : ''}`);
      navigate('/rutas');
    } catch (err: any) {
      showToast(err.message || 'No se pudo publicar la ruta', 'error');
    } finally {
      setPublicando(false);
    }
  };

  // Toda edición de la vista previa pasa por aquí (para poder deshacerla).
  const editar = (cambio: (dias: Map<string, ItemRuta[]>) => void) => {
    setHistorial((h) => [...h.slice(-49), items]);
    const dias = agrupar(items);
    cambio(dias);
    setItems(aplanar(dias));
  };
  const deshacer = () => {
    const anterior = historial[historial.length - 1];
    if (!anterior) return;
    setHistorial((h) => h.slice(0, -1));
    setItems(anterior);
  };

  const quitarItem = (it: ItemRuta) => {
    if (it.negocioId && !it.manual) setQuitados((q) => [...new Set([...q, it.negocioId!])]);
    editar((dias) => dias.set(it.fechaPlan, dias.get(it.fechaPlan)!.filter((x) => x !== it)));
  };
  const moverEnDia = (it: ItemRuta, paso: -1 | 1) => editar((dias) => {
    const l = dias.get(it.fechaPlan)!;
    const i = l.indexOf(it);
    const j = i + paso;
    if (j < 0 || j >= l.length) return;
    [l[i], l[j]] = [l[j], l[i]];
  });
  // A otro día: entra donde menos le alarga el recorrido de ese día.
  const moverADia = (it: ItemRuta, fecha: string) => {
    if (fecha === it.fechaPlan) return;
    editar((dias) => {
      dias.set(it.fechaPlan, dias.get(it.fechaPlan)!.filter((x) => x !== it));
      dias.set(fecha, insertarBarato(dias.get(fecha) ?? [], [{ ...it, fechaPlan: fecha }]));
    });
    showToast(`${it.nombre} pasó al ${etiquetaDia(fecha, false)}`);
  };

  const agregarManual = () => {
    if (!manual.nombre.trim() || !manual.fecha) return;
    const nuevo: ItemRuta = {
      nombre: manual.nombre.trim(), direccion: manual.direccion.trim(), giro: 'Manual', fechaPlan: manual.fecha, orden: 0, manual: true,
      lat: manual.lugar?.lat ?? null, lng: manual.lugar?.lng ?? null,
    };
    editar((dias) => dias.set(manual.fecha, insertarBarato(dias.get(manual.fecha) ?? [], [nuevo])));
    setManual((m) => ({ ...m, nombre: '', direccion: '', lugar: null }));
    setDiaSel(manual.fecha);
  };

  const diasCortos = porDia.filter((d) => d.lista.length < metaDia);
  const faltanEnDias = diasCortos.reduce((s, d) => s + metaDia - d.lista.length, 0);

  // Pide al servidor más negocios de sus zonas (fuera de los que ya están o
  // se quitaron) y a cada día corto le pone los que le quedan más cerca.
  const rellenar = async () => {
    if (!preview || !faltanEnDias) return;
    setRellenando(true);
    try {
      const r = await api.candidatosRuta(vendedor.id, {
        config: aRutaConfig(c), reemplazarPendientes: c.reemplazar,
        excluir: [...new Set([...items.map((i) => i.negocioId).filter((x): x is string => !!x), ...quitados])],
        cantidad: Math.min(600, faltanEnDias * 3 + 10),
      });
      const pool = [...r.items];
      let puestos = 0;
      editar((dias) => {
        for (const { fecha } of diasCortos) {
          const lista = dias.get(fecha) ?? [];
          const elegidos: ItemRuta[] = [];
          let ref = centroDeParadas(lista);
          for (let k = lista.length; k < metaDia && pool.length; k++) {
            let mejor = 0;
            if (ref) {
              let mejorD = Infinity;
              pool.forEach((p, i) => {
                const d = p.lat != null && p.lng != null ? distanciaKm(ref!, { lat: p.lat, lng: p.lng }) : Infinity;
                if (d < mejorD) { mejorD = d; mejor = i; }
              });
            }
            const [elegido] = pool.splice(mejor, 1);
            elegidos.push({ ...elegido, fechaPlan: fecha, orden: 0 });
            ref = ref ?? centroDeParadas(elegidos);
          }
          puestos += elegidos.length;
          dias.set(fecha, insertarBarato(lista, elegidos));
        }
      });
      if (puestos < faltanEnDias) {
        const { sugerencia } = explicarDescartes(r.descartes, vendedor.producto);
        showToast(`Se agregaron ${puestos} de ${faltanEnDias} negocios que faltaban. ${sugerencia}`, puestos ? undefined : 'error');
      } else showToast(`Se agregaron ${puestos} negocios a los días que estaban cortos`);
    } catch (err: any) {
      showToast(err.message || 'No se pudieron buscar más negocios', 'error');
    } finally {
      setRellenando(false);
    }
  };

  const faltantes = preview ? Math.max(0, preview.necesarios - preview.encontrados) : 0;
  const descartes = preview && faltantes > 0 ? explicarDescartes(preview.descartes, vendedor.producto) : null;
  const zonasBloqueadas = !!preview && !desactualizada && !zonaDesbloqueada;
  const kmTotal = porDia.reduce((s, d) => s + d.km, 0);

  return (
    <div className="screen" style={{ display: 'grid', gridTemplateColumns: '440px minmax(0, 1fr)', gap: 16, height: 'calc(100vh - 112px)', minHeight: 560 }}>
      <aside style={{ display: 'flex', flexDirection: 'column', minHeight: 0, background: '#fff', border: '1px solid #e3eae5', borderRadius: 12 }}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid #eef2ee', display: 'flex', alignItems: 'center', gap: 12 }}>
          <Link to="/rutas" title="Volver a rutas" style={{ width: 32, height: 32, borderRadius: 8, background: '#f2f5f2', display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#3a4a41" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
          </Link>
          <Avatar color={vendedor.color} iniciales={vendedor.iniciales} size={38} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 16, fontWeight: 600, color: '#263238' }}>{vendedor.nombre}</div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 2 }}>
              <span style={prodBadgeStyle(vendedor.producto)}>{vendedor.producto}</span>
              <span style={{ fontSize: 12, color: '#8a978f' }}>
                {estado?.pendientes ? `${estado.pendientes} pendientes${estado.hasta ? ` · hasta ${etiquetaDia(estado.hasta)}` : ''}` : 'sin ruta'}
              </span>
            </div>
          </div>
        </div>

        <div className="adm-scroll" style={{ flex: 1, overflowY: 'auto', padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 20 }}>
          {status && !status.denue && <Aviso tono="error">El DENUE no está configurado en el servidor (falta DENUE_TOKEN): no se pueden generar rutas.</Aviso>}

          <Paso n={1} titulo={c.zonas.length > 1 ? 'Zonas' : 'Zona'} ok={zonaLista && !zonasIncompletas}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {c.zonas.map((a, i) => {
                const activa = i === areaActiva;
                const color = ZONA_COLORES[i % ZONA_COLORES.length];
                const resumen = a.poligono
                  ? `Zona dibujada · ${a.poligono.length} ${a.poligono.length === 1 ? 'esquina' : 'esquinas'}`
                  : `${a.etiqueta.trim() || (a.centro ? 'Punto en el mapa' : 'Sin elegir')}${a.centro || a.etiqueta.trim() ? ` · ${textoRadio(a.radio)}` : ''}`;
                return (
                  <div
                    key={i} onClick={() => { if (!activa) setAreaActiva(i); }}
                    style={{
                      // Con una sola zona se ve como siempre (sin tarjeta).
                      border: c.zonas.length > 1 || !activa ? `1.5px solid ${activa ? color : '#e3eae5'}` : 'none',
                      borderRadius: 10, padding: c.zonas.length > 1 || !activa ? '9px 11px' : 0, cursor: activa ? 'default' : 'pointer', background: '#fff',
                    }}
                  >
                    {(c.zonas.length > 1 || !activa) && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: activa ? 9 : 0 }}>
                        <span style={{ width: 10, height: 10, borderRadius: '50%', background: color, flex: 'none' }} />
                        <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: 600, color: '#263238', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {activa ? `Zona ${i + 1}` : resumen}
                        </span>
                        {c.zonas.length > 1 && (
                          <button onClick={(e) => { e.stopPropagation(); quitarArea(i); }} title="Quitar esta zona" style={{ width: 22, height: 22, border: 'none', background: '#f4f6f2', borderRadius: 6, cursor: 'pointer', color: '#c0392b', flex: 'none' }}>×</button>
                        )}
                      </div>
                    )}
                    {activa && (a.poligono ? (
                      <div>
                        <div style={{ fontSize: 12.5, color: '#3a4a41', lineHeight: 1.5 }}>
                          Haz clic en el mapa para marcar las esquinas de la zona ({a.poligono.length} {a.poligono.length === 1 ? 'marcada' : 'marcadas'}, mínimo 3). Arrastra un punto para ajustarlo.
                        </div>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                          <button style={boton.suave} disabled={!a.poligono.length} onClick={() => setArea(i, { poligono: a.poligono!.slice(0, -1) })}>Deshacer punto</button>
                          <button style={boton.suave} onClick={() => setArea(i, { poligono: [] })} disabled={!a.poligono.length}>Borrar esquinas</button>
                          <button style={{ ...boton.suave, marginLeft: 'auto' }} onClick={() => setArea(i, { poligono: null })}>Mejor usar el buscador</button>
                        </div>
                      </div>
                    ) : (
                      <div>
                        <PlaceAutocompleteInput
                          value={a.etiqueta}
                          onChange={(t) => setArea(i, { etiqueta: t, centro: null })}
                          onPlaceSelected={(p) => { setArea(i, { etiqueta: p.description, centro: { lat: p.lat, lng: p.lng } }); setEncuadrar((n) => n + 1); }}
                          placeholder={i === 0 ? 'Colonia, C.P., municipio o dirección del kiosco' : 'Busca la zona: colonia, C.P., municipio o lugar'}
                          types={['geocode']}
                        />
                        <div style={{ fontSize: 12, color: '#8a978f', marginTop: 6 }}>
                          Elige una sugerencia de la lista, o haz clic en el mapa para poner el centro.
                          {status && !status.googleMaps && !a.centro && ' (Sin GOOGLE_MAPS_API_KEY en el servidor, el texto solo no basta: usa una sugerencia o el mapa.)'}
                        </div>
                        <div style={{ marginTop: 12 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, color: '#3a4a41', fontWeight: 600 }}>
                            <span>Radio de búsqueda</span><span>{textoRadio(a.radio)}</span>
                          </div>
                          <input type="range" min={500} max={5000} step={250} value={a.radio} onChange={(e) => setArea(i, { radio: Number(e.target.value) })} style={{ width: '100%', accentColor: '#157347' }} />
                        </div>
                        <button onClick={() => setArea(i, { poligono: [] })} style={{ background: 'none', border: 'none', color: '#157347', fontSize: 12.5, fontWeight: 600, cursor: 'pointer', padding: 0 }}>
                          ¿Quieres una zona exacta? Dibújala en el mapa
                        </button>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
            {c.zonas.length < MAX_ZONAS && !editandoR && (
              <button style={{ ...boton.suave, marginTop: 8 }} onClick={() => agregarArea(false)} title="Junta otra zona vecina a su ruta: el recorrido termina una zona y pasa a la siguiente, así cada día queda en una sola zona">
                + Agregar zona
              </button>
            )}
            <ZonasProhibidas
              vendedor={vendedor} vendedores={vendedores} zonas={zonasR} recargar={recargarZonasR}
              editando={editandoR} setEditando={(z) => { setEditandoR(z); if (z) setEligiendoR(false); }}
              eligiendo={eligiendoR} setEligiendo={setEligiendoR} referencia={primerCentro} onCambio={alCambiarZonasR}
            />
          </Paso>

          <Paso n={2} titulo="Giros a visitar" ok={c.giros.length > 0}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
              {girosVisibles.map((g) => {
                const on = c.giros.includes(g);
                return (
                  <button
                    key={g}
                    onClick={() => set({ giros: on ? c.giros.filter((x) => x !== g) : [...c.giros, g] })}
                    style={{ border: `1.5px solid ${on ? '#0f5132' : '#d9e1db'}`, background: on ? '#0f5132' : '#f8faf8', color: on ? '#fff' : '#3a4a41', borderRadius: 18, padding: '6px 12px', fontSize: 12.5, fontWeight: 500, cursor: 'pointer' }}
                  >
                    {on ? '✓ ' : ''}{g}
                  </button>
                );
              })}
            </div>
            {todosLosGiros.length > girosVisibles.length || verMasGiros ? (
              <button onClick={() => setVerMasGiros((x) => !x)} style={{ marginTop: 8, background: 'none', border: 'none', color: '#157347', fontSize: 12.5, fontWeight: 600, cursor: 'pointer', padding: 0 }}>
                {verMasGiros ? 'Ver solo los de su producto' : 'Ver más giros'}
              </button>
            ) : null}
          </Paso>

          <Paso n={3} titulo="Ritmo" ok={fechas.length > 0}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <Etiqueta>Meta de visitas por día</Etiqueta>
                <div style={{ display: 'flex', alignItems: 'center', border: '1px solid #d9e1db', borderRadius: 8, overflow: 'hidden', width: 'fit-content' }}>
                  <button style={stepper} onClick={() => { const v = Math.max(1, c.visitasPorDia - 1); set({ visitasPorDia: v, propiosPorDia: Math.min(c.propiosPorDia, v - 1) }); }}>−</button>
                  <input type="number" min={1} max={40} value={c.visitasPorDia} onChange={(e) => { const v = Math.max(1, Math.min(40, parseInt(e.target.value, 10) || 1)); set({ visitasPorDia: v, propiosPorDia: Math.min(c.propiosPorDia, v - 1) }); }} style={{ width: 52, border: 'none', textAlign: 'center', fontSize: 15, fontWeight: 600, padding: '8px 0' }} />
                  <button style={stepper} onClick={() => set({ visitasPorDia: Math.min(40, c.visitasPorDia + 1) })}>+</button>
                </div>
              </div>
              <div>
                <Etiqueta>Empieza</Etiqueta>
                <input type="date" value={c.inicio} onChange={(e) => e.target.value && set({ inicio: e.target.value })} style={{ border: '1px solid #d9e1db', borderRadius: 8, padding: '8px 10px', fontSize: 13.5, width: '100%' }} />
              </div>
            </div>
            <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ flex: 1, fontSize: 12.5, color: '#3a4a41', lineHeight: 1.4 }}>
                <b>De ellas, negocios nuevos que encuentre él</b>
                <div style={{ fontSize: 12, color: '#8a978f' }}>{c.propiosPorDia ? `La ruta trae ${deRuta} por día; los otros ${c.propiosPorDia} los registra él en la calle.` : 'Todo lo trae la ruta.'}</div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', border: '1px solid #d9e1db', borderRadius: 8, overflow: 'hidden', flex: 'none' }}>
                <button style={stepper} onClick={() => set({ propiosPorDia: Math.max(0, c.propiosPorDia - 1) })}>−</button>
                <span style={{ width: 40, textAlign: 'center', fontSize: 15, fontWeight: 600 }}>{c.propiosPorDia}</span>
                <button style={stepper} onClick={() => set({ propiosPorDia: Math.min(c.visitasPorDia - 1, c.propiosPorDia + 1) })}>+</button>
              </div>
            </div>
            <Etiqueta style={{ marginTop: 12 }}>Días de trabajo</Etiqueta>
            <div style={{ display: 'flex', gap: 6 }}>
              {DIAS_SEMANA.map((d) => {
                const on = c.dias.includes(d.v);
                return (
                  <button
                    key={d.v} title={NOMBRE_DIA[d.v]}
                    onClick={() => set({ dias: on ? c.dias.filter((x) => x !== d.v) : [...c.dias, d.v] })}
                    style={{ width: 36, height: 36, borderRadius: '50%', border: `1.5px solid ${on ? '#0f5132' : '#d9e1db'}`, background: on ? '#0f5132' : '#fff', color: on ? '#fff' : '#5a665f', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}
                  >{d.l}</button>
                );
              })}
            </div>
            <Etiqueta style={{ marginTop: 12 }}>Duración</Etiqueta>
            <div style={{ display: 'flex', background: '#f2f5f2', borderRadius: 9, padding: 3 }}>
              {DURACIONES.map((d) => (
                <button
                  key={d.v} onClick={() => set({ semanas: d.v })}
                  style={{ flex: 1, border: 'none', borderRadius: 7, padding: '7px 4px', fontSize: 12.5, fontWeight: 600, cursor: 'pointer', background: c.semanas === d.v ? '#fff' : 'transparent', color: c.semanas === d.v ? '#0f5132' : '#6f7d75', boxShadow: c.semanas === d.v ? '0 1px 3px rgba(0,0,0,.1)' : 'none' }}
                >{d.l}</button>
              ))}
            </div>
            {fechas.length > 0 && (
              <div style={{ marginTop: 12, background: '#f2f8f4', borderRadius: 9, padding: '10px 12px', fontSize: 13, color: '#2f5f45', lineHeight: 1.5 }}>
                <b>{fechas.length} días de trabajo</b>, del {etiquetaDia(fechas[0], false)} al {etiquetaDia(fechas[fechas.length - 1], false)}: se buscarán <b>{fechas.length * deRuta} negocios</b>
                {c.propiosPorDia ? <>, y él encontrará <b>{fechas.length * c.propiosPorDia} nuevos</b></> : null}.
              </div>
            )}
          </Paso>

          {(estado?.pendientes ?? 0) > 0 && (
            <Paso n={4} titulo={`Sus ${estado!.pendientes} pendientes actuales`} ok>
              <div role="radiogroup" aria-label="Qué hacer con sus pendientes actuales" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {[
                  { v: false, t: 'Sumar la ruta nueva a lo que ya tiene', d: 'Sus pendientes se quedan como están.' },
                  { v: true, t: 'Quitarlos y empezar de cero', d: 'Se borran al publicar (menos las citas que agendó por teléfono) y pueden volver a salir en la ruta nueva.' },
                ].map((o) => {
                  const on = c.reemplazar === o.v;
                  const peligro = o.v && on;
                  return (
                    <label key={String(o.v)} style={{ display: 'flex', gap: 9, alignItems: 'flex-start', border: `1.5px solid ${peligro ? '#e8a79f' : on ? '#157347' : '#e3eae5'}`, background: peligro ? '#fdf3f1' : '#fff', borderRadius: 9, padding: '9px 11px', fontSize: 13, color: '#3a4a41', cursor: 'pointer', lineHeight: 1.45 }}>
                      <input type="radio" name="reemplazar" checked={on} onChange={() => set({ reemplazar: o.v })} style={{ accentColor: o.v ? '#a8322a' : '#157347', width: 15, height: 15, marginTop: 2 }} />
                      <span>
                        <b style={{ color: peligro ? '#a8322a' : undefined }}>{o.t}</b>
                        <span style={{ display: 'block', color: '#8a978f', fontSize: 12 }}>{o.d}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </Paso>
          )}

          {error && <Aviso tono="error">{error}</Aviso>}

          {preview && (
            <section ref={refPreview}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: '#0f5132', flex: 1 }}>Vista previa · {items.length} negocios</h3>
                <button style={{ ...boton.suave, padding: '5px 10px', fontSize: 12, opacity: editada ? 1 : 0.5 }} onClick={deshacer} disabled={!editada || rellenando} title="Deshacer el último cambio a mano">
                  ↶ Deshacer
                </button>
              </div>
              <div style={{ fontSize: 12, color: '#8a978f', marginBottom: 8, lineHeight: 1.45 }}>
                ≈ {textoKm(kmTotal)} km en línea recta en total. El promotor ve cada día en este orden. Toca un día para verlo en el mapa.
              </div>
              {desactualizada && <div style={{ marginBottom: 8 }}><Aviso tono="alerta">Cambiaste la configuración: vuelve a generar para aplicarla.</Aviso></div>}
              {descartes && (
                <div style={{ marginBottom: 8 }}>
                  <Aviso tono="alerta">
                    El DENUE encontró {preview.encontrados} de {preview.necesarios} negocios.
                    {descartes.partes.length > 0 && <> No se propusieron: {descartes.partes.join('; ')}.</>}
                    <div style={{ marginTop: 4, fontWeight: 600 }}>{descartes.sugerencia}</div>
                  </Aviso>
                </div>
              )}
              {diasCortos.length > 0 && items.length > 0 && (
                <div style={{ marginBottom: 8, display: 'flex', alignItems: 'center', gap: 10, background: '#fff5ea', border: '1px solid #ffd9b5', borderRadius: 10, padding: '8px 12px', fontSize: 12.5, color: '#94500f' }}>
                  <span style={{ flex: 1 }}>{diasCortos.length === 1 ? '1 día tiene' : `${diasCortos.length} días tienen`} menos de {metaDia} negocios (faltan {faltanEnDias}).</span>
                  <button style={{ ...boton.secundario, padding: '6px 11px', fontSize: 12.5 }} onClick={rellenar} disabled={rellenando || desactualizada}>
                    {rellenando ? 'Buscando…' : 'Rellenar'}
                  </button>
                </div>
              )}
              <div style={{ border: '1px solid #e6ece7', borderRadius: 10, overflow: 'hidden' }}>
                {porDia.map(({ fecha, lista, km }) => {
                  const sel = fecha === diaSel;
                  const largo = km > DIA_LARGO_KM;
                  return (
                    <div key={fecha} style={{ borderBottom: '1px solid #f0f3f1' }}>
                      <button
                        onClick={() => setDiaSel(sel ? null : fecha)} aria-expanded={sel}
                        style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', border: 'none', background: sel ? '#fff6ee' : '#fff', cursor: 'pointer', textAlign: 'left' }}
                      >
                        <span style={{ width: 10, height: 10, borderRadius: '50%', background: sel ? NARANJA_DIA : colorDia.get(fecha), flex: 'none' }} />
                        <span style={{ flex: 1, fontSize: 13, fontWeight: 600, color: '#263238', textTransform: 'capitalize' }}>{etiquetaDia(fecha, false)}</span>
                        {lista.length > 1 && (
                          <span title={`Distancia en línea recta de parada a parada; en la calle es más.${largo ? ` Pasa de ${DIA_LARGO_KM} km: revisa si le da tiempo.` : ''}`} style={{ fontSize: 12, color: largo ? '#94500f' : '#8a978f', fontWeight: largo ? 700 : 400 }}>
                            {largo ? '⚠ ' : ''}≈ {textoKm(km)} km
                          </span>
                        )}
                        <span style={{ fontSize: 12.5, color: lista.length < metaDia ? '#a8322a' : '#6f7d75', fontWeight: lista.length < metaDia ? 700 : 400 }}>
                          {lista.length} {lista.length === 1 ? 'negocio' : 'negocios'}{lista.length < metaDia ? ` de ${metaDia}` : ''}
                        </span>
                      </button>
                      {sel && lista.map((it, j) => (
                        <div key={`${it.nombre}::${it.direccion}::${it.orden}`} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 10px 7px 14px', fontSize: 12.5, background: '#fffcf8' }}>
                          <span style={{ width: 20, fontWeight: 700, color: NARANJA_DIA, textAlign: 'right', flex: 'none' }}>{it.orden}</span>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontWeight: 600, color: '#263238', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{it.nombre}</div>
                            <div style={{ fontSize: 11.5, color: '#8a978f', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {it.manual ? (it.lat != null ? 'Agregado a mano · ' : 'Agregado a mano, sin ubicación · ') : ''}{it.giro} · {it.direccion}
                            </div>
                          </div>
                          <button style={btnFila} onClick={() => moverEnDia(it, -1)} disabled={j === 0 || rellenando} aria-label={`Subir ${it.nombre}`} title="Visitarlo antes">↑</button>
                          <button style={btnFila} onClick={() => moverEnDia(it, 1)} disabled={j === lista.length - 1 || rellenando} aria-label={`Bajar ${it.nombre}`} title="Visitarlo después">↓</button>
                          <select
                            value={fecha} onChange={(e) => moverADia(it, e.target.value)} disabled={rellenando}
                            aria-label={`Mover ${it.nombre} a otro día`} title="Mover a otro día"
                            style={{ ...inputPeq, width: 74, padding: '4px 4px', fontSize: 11.5 }}
                          >
                            {preview.fechas.map((f) => <option key={f} value={f}>{f === fecha ? 'Mover…' : etiquetaDia(f, false)}</option>)}
                          </select>
                          <button onClick={() => quitarItem(it)} disabled={rellenando} aria-label={`Quitar ${it.nombre} de la ruta`} title="Quitar de la ruta (no vuelve a salir al regenerar)" style={{ ...btnFila, color: '#c0392b' }}>×</button>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
              <div style={{ marginTop: 10, fontSize: 12.5, fontWeight: 600, color: '#3a4a41' }}>Agregar un negocio a mano</div>
              <div style={{ marginTop: 6, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <input value={manual.nombre} onChange={(e) => setManual({ ...manual, nombre: e.target.value })} placeholder="Nombre del negocio" aria-label="Nombre del negocio" style={inputPeq} />
                <select value={manual.fecha} onChange={(e) => setManual({ ...manual, fecha: e.target.value })} aria-label="Día" style={{ ...inputPeq }}>
                  {(preview.fechas).map((f) => <option key={f} value={f}>{etiquetaDia(f, false)}</option>)}
                </select>
                <div style={{ gridColumn: '1 / -1' }}>
                  <PlaceAutocompleteInput
                    value={manual.direccion}
                    onChange={(t) => setManual((m) => ({ ...m, direccion: t, lugar: null }))}
                    onPlaceSelected={(p) => setManual((m) => ({ ...m, direccion: p.description, lugar: { lat: p.lat, lng: p.lng } }))}
                    placeholder="Dirección: elige una sugerencia para ubicarlo en el mapa"
                  />
                </div>
                <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ flex: 1, fontSize: 11.5, color: manual.lugar ? '#1c7a4f' : '#8a978f' }}>
                    {manual.lugar ? '✓ Con ubicación: entra donde menos alarga el recorrido del día.' : manual.direccion.trim() ? 'Sin ubicación: no saldrá en el mapa y el promotor no verá a qué distancia está.' : ''}
                  </span>
                  <button style={{ ...boton.suave, opacity: manual.nombre.trim() ? 1 : 0.6 }} onClick={agregarManual} disabled={!manual.nombre.trim() || rellenando}>+ Agregar</button>
                </div>
              </div>
            </section>
          )}
        </div>

        {!listo && !generando && (
          <div style={{ padding: '10px 18px 0', fontSize: 12.5, color: '#94500f' }}>{porQueNoListo}</div>
        )}
        {generando && (
          <div role="status" style={{ padding: '10px 18px 0', fontSize: 12.5, color: '#3a4a41' }}>
            Consultando el DENUE: {c.giros.length} {c.giros.length === 1 ? 'giro' : 'giros'} en {c.zonas.filter(areaLista).length} {c.zonas.filter(areaLista).length === 1 ? 'zona' : 'zonas'} · {segundos} s
            {segundos >= 20 && <span style={{ color: '#8a978f' }}> (con muchos giros o un radio grande puede tardar hasta un minuto)</span>}
          </div>
        )}
        <div style={{ padding: '12px 18px', borderTop: '1px solid #eef2ee', display: 'flex', gap: 10 }}>
          {generando ? (
            <button style={{ ...boton.secundario, flex: 1 }} onClick={cancelarBusqueda}>Cancelar búsqueda</button>
          ) : (
            <button
              style={{ ...(preview ? boton.secundario : boton.primario), flex: 1, opacity: !listo ? 0.6 : 1 }}
              onClick={pedirGenerar} disabled={!listo || rellenando || (status ? !status.denue : false)}
            >
              {preview ? 'Volver a generar' : 'Generar ruta'}
            </button>
          )}
          {preview && (
            <button style={{ ...boton.primario, flex: 1.3, opacity: publicando || desactualizada || !items.length || generando ? 0.6 : 1 }} onClick={() => setConfirmar('publicar')} disabled={publicando || desactualizada || !items.length || generando || rellenando}>
              {publicando ? 'Publicando…' : `Publicar · ${items.length} negocios`}
            </button>
          )}
        </div>
      </aside>

      <div style={{ position: 'relative', borderRadius: 12, overflow: 'hidden', border: '1px solid #e3eae5', background: '#e7ece4', zIndex: 0 }}>
        <PlannerMap
          areas={c.zonas.map((z) => ({ centro: z.centro, radio: z.radio, poligono: z.poligono }))} areaActiva={areaActiva}
          onArea={(i, cambio) => setArea(i, cambio.centro ? { ...cambio, etiqueta: etiquetaAlMover(c.zonas[i].etiqueta) } : cambio)}
          zonasBloqueadas={zonasBloqueadas} onClicBloqueado={() => setAvisoBloqueo(Date.now())}
          restringidas={[
            ...suyasR.filter((z) => z.id !== editandoR?.id).map((z) => ({ id: z.id, nombre: z.nombre, puntos: z.puntos })),
            ...(eligiendoR ? zonasR.filter((z) => !suyasR.includes(z)).map((z) => ({ id: z.id, nombre: z.nombre, puntos: z.puntos, tenue: true })) : []),
          ]}
          editandoRestringida={editandoR?.puntos ?? null} onEditandoRestringida={(pts) => setEditandoR((z) => (z ? { ...z, puntos: pts } : z))}
          onClicRestringida={editandoR?.modo === 'buscar' ? (p) => setEditandoR((z) => (z ? conCentro(z, p) : z)) : undefined}
          restringidaEditable={editandoR?.modo === 'dibujar'}
          existentes={existentes} preview={puntosPreview} diaSeleccionado={diaSel} onElegirDia={setDiaSel}
          encuadrarToken={encuadrar} alto="100%"
        />
        <div style={{ position: 'absolute', left: 12, bottom: 12, background: '#fff', borderRadius: 9, padding: '9px 12px', boxShadow: '0 2px 8px rgba(0,0,0,.12)', display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: '#3a4a41' }}>
          {existentes.length > 0 && <Leyenda color="#8a978f" texto={`Ya en su ruta (${existentes.length})`} chico />}
          {preview && (
            <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <span style={{ display: 'flex' }}>{DIA_COLORES.slice(0, 4).map((col) => <span key={col} style={{ width: 8, height: 8, borderRadius: '50%', background: col, marginRight: -2, border: '1px solid #fff' }} />)}</span>
              Ruta nueva: cada color es un día
            </span>
          )}
          {preview && <Leyenda color={NARANJA_DIA} texto={diaSel ? `${etiquetaDia(diaSel, false)}, en orden de visita` : 'Clic en un punto o en un día para ver su recorrido'} />}
          {suyasR.length > 0 && <Leyenda color={ROJO_PROHIBIDA} texto="Donde no puede ir" chico />}
          {zonasBloqueadas && !editandoR && (
            <span style={{ display: 'flex', alignItems: 'center', gap: 8, color: avisoBloqueo ? '#94500f' : '#6f7d75', fontWeight: avisoBloqueo ? 700 : 400 }}>
              La zona está fija mientras revisas la vista previa
              <button onClick={() => setZonaDesbloqueada(true)} style={{ background: 'none', border: 'none', padding: 0, color: '#157347', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>Editar zona</button>
            </span>
          )}
          {(!zonasBloqueadas || editandoR) && (
            <span style={{ color: editandoR ? ROJO_PROHIBIDA : '#6f7d75', fontWeight: editandoR ? 600 : 400 }}>
              {editandoR ? (editandoR.modo === 'buscar' ? 'Clic: centro de la zona donde no puede ir' : 'Clic: esquina de la zona donde no puede ir')
                : c.zonas[areaActiva]?.poligono ? `Clic: esquina de la zona${c.zonas.length > 1 ? ` ${areaActiva + 1}` : ''}`
                  : `Clic: centro de la zona${c.zonas.length > 1 ? ` ${areaActiva + 1}` : ''}`}
            </span>
          )}
        </div>
      </div>

      {confirmar === 'publicar' && preview && (
        <Modal
          titulo={`Publicar la ruta de ${vendedor.nombre}`} onClose={() => setConfirmar(null)}
          pie={<>
            <button style={boton.secundario} onClick={() => setConfirmar(null)}>Cancelar</button>
            <button style={c.reemplazar ? { ...boton.primario, background: '#a8322a' } : boton.primario} onClick={publicar}>
              {c.reemplazar ? 'Borrar pendientes y publicar' : 'Publicar ruta'}
            </button>
          </>}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13.5, color: '#3a4a41', lineHeight: 1.5 }}>
            <div>
              <b>{items.length} negocios</b> en <b>{porDia.filter((d) => d.lista.length).length} días</b>
              {preview.fechas.length > 0 && <>, del {etiquetaDia(preview.fechas[0], false)} al {etiquetaDia(preview.fechas[preview.fechas.length - 1], false)}</>}.
              {' '}Le aparecen en la app desde hoy.
            </div>
            {diasCortos.length > 0 && <Aviso tono="alerta">{diasCortos.length === 1 ? '1 día queda' : `${diasCortos.length} días quedan`} con menos de {metaDia} negocios.</Aviso>}
            {manuales.some((m) => m.lat == null) && <Aviso tono="alerta">{manuales.filter((m) => m.lat == null).length} agregados a mano no tienen ubicación: el promotor no verá a qué distancia están.</Aviso>}
            {c.reemplazar && estado?.pendientes ? (
              <Aviso tono="error">Se borrarán sus <b>{estado.pendientes} pendientes actuales</b> (se conservan las citas que agendó por teléfono). Esto no se puede deshacer.</Aviso>
            ) : estado?.pendientes ? (
              <div style={{ color: '#6f7d75' }}>Se suman a sus {estado.pendientes} pendientes actuales.</div>
            ) : null}
          </div>
        </Modal>
      )}

      {confirmar === 'regenerar' && (
        <Modal
          titulo="¿Volver a generar la ruta?" onClose={() => setConfirmar(null)}
          pie={<>
            <button style={boton.secundario} onClick={() => setConfirmar(null)}>Seguir editando</button>
            <button style={boton.primario} onClick={generar}>Volver a generar</button>
          </>}
        >
          <div style={{ fontSize: 13.5, color: '#3a4a41', lineHeight: 1.55 }}>
            Hiciste cambios a mano en la vista previa.
            <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
              {quitados.length > 0 && <li>Se conserva: {quitados.length === 1 ? 'el negocio que quitaste no volverá' : <>los <b>{quitados.length}</b> negocios que quitaste no volverán</>} a salir.</li>}
              {manuales.length > 0 && <li>Se conserva: {manuales.length === 1 ? 'el negocio que agregaste a mano' : <>los <b>{manuales.length}</b> que agregaste a mano</>}.</li>}
              <li>Se pierden: los cambios de día y de orden, y lo que agregó "Rellenar".</li>
            </ul>
          </div>
        </Modal>
      )}
    </div>
  );
}

// Si el centro de una zona se mueve en el mapa, su nombre ya no es exacto.
function etiquetaAlMover(etiqueta: string): string {
  const t = etiqueta.trim();
  if (!t || t === 'Punto elegido en el mapa') return 'Punto elegido en el mapa';
  return t.startsWith('Cerca de ') ? t : `Cerca de ${t}`;
}

const btnFila: React.CSSProperties = { width: 24, height: 24, border: 'none', background: '#f4f6f2', borderRadius: 6, cursor: 'pointer', color: '#3a4a41', flex: 'none', padding: 0, fontSize: 13 };

const stepper: React.CSSProperties = { width: 34, height: 36, border: 'none', background: '#f2f5f2', fontSize: 18, fontWeight: 600, color: '#0f5132', cursor: 'pointer' };
const inputPeq: React.CSSProperties = { border: '1px solid #d9e1db', borderRadius: 7, padding: '8px 10px', fontSize: 12.5, background: '#fff', minWidth: 0 };

function Paso({ n, titulo, ok, children }: { n: number; titulo: string; ok: boolean; children: React.ReactNode }) {
  return (
    <section>
      <div style={{ display: 'flex', alignItems: 'center', gap: 9, marginBottom: 10 }}>
        <span style={{ width: 22, height: 22, borderRadius: '50%', background: ok ? '#157347' : '#cdd8d0', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700 }}>{ok ? '✓' : n}</span>
        <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: '#263238' }}>{titulo}</h3>
      </div>
      {children}
    </section>
  );
}

function Etiqueta({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return <div style={{ fontSize: 12.5, fontWeight: 600, color: '#3a4a41', marginBottom: 6, ...style }}>{children}</div>;
}

function Leyenda({ color, texto, chico = false }: { color: string; texto: string; chico?: boolean }) {
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
      <span style={{ width: chico ? 8 : 12, height: chico ? 8 : 12, borderRadius: '50%', background: color, border: '2px solid #fff', boxShadow: '0 0 0 1px #d9e1db' }} />
      {texto}
    </span>
  );
}
