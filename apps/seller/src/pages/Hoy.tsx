import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { Progreso, Prospecto, VisitaReciente } from '../api';
import { useSession } from '../session';
import { useUbicacion } from '../ubicacion';
import {
  listarVisitasPendientes, progresoConCache, progresoEnCache, prospectosConCache, rutaEnCache, useCambiosDeRuta,
} from '../offline';
import { agruparCerca, horaCita, siguienteParada, textoDistanciaCaminando, textoHora, type Parada, type Posicion } from '../ruta';
import { GOOGLE_MAPS_API_KEY } from '@aviva/ui';
import { useCercanos } from '../cerca';
import { agruparLlamadas } from '../llamadas';
import { etiquetaDia, fechaLarga, fechaLocal } from '../fechas';
import { useRecorrido } from '../recorrido';
import { actualizarZonas, evaluarZona, useZonasRestringidas } from '../zonas';
import { AvisoZona } from '../components/AvisoZona';
import { useAvisos } from '../notificaciones';
import { SelectorSolicitud } from '../components/SelectorSolicitud';
import { api } from '../api';
import { resultadoUI } from '../resultados';
import { Pantalla } from '../components/AppShell';
import { ParadaFila } from '../components/ParadaFila';
import { EstadoConexion } from '../components/EstadoConexion';
import { HojaLlamada, VistaLlamadas } from '../components/Llamadas';
import { QueMideLaApp } from '../components/QueMide';
import { useOpinion } from '../opiniones';
import { TarjetaCalificacion } from '../components/Opiniones';
import { IconAbajo, IconCalendario, IconCamara, IconCheck, IconFuego, IconInfo, IconMapa, IconMas, IconNavegar, IconPin, IconRecargar, IconRuta, IconSalir, IconTelefono, IconTienda, IconAlerta } from '../icons';

const RECARGA_AL_VOLVER_MS = 2 * 60 * 1000;

export function Hoy() {
  const { vendedor, salir } = useSession();
  const { posicion, refrescar: refrescarUbicacion } = useUbicacion();
  const navigate = useNavigate();
  const cambios = useCambiosDeRuta();
  const recorrido = useRecorrido();
  const opinion = useOpinion();
  // La vista va en la URL: al volver de registrar una visita se queda donde estaba.
  const [params, setParams] = useSearchParams();
  const vista = params.get('vista') === 'llamar' ? 'llamar' : 'ruta';
  const pestanas = useRef<HTMLDivElement>(null);
  const cambiarVista = (v: 'ruta' | 'llamar') => {
    setParams(v === 'llamar' ? { vista: v } : {}, { replace: true });
    // En una sola columna (teléfono, tablet vertical) la lista queda abajo
    // de la siguiente parada: se sube para que se note el cambio.
    if (window.innerWidth < 900) pestanas.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const [hoja, setHoja] = useState<Parada | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  useEffect(() => {
    if (!aviso) return;
    const t = setTimeout(() => setAviso(null), 6000);
    return () => clearTimeout(t);
  }, [aviso]);

  const [lista, setLista] = useState<Prospecto[] | null>(() => (vendedor ? rutaEnCache(vendedor.id) : null));
  const [progreso, setProgreso] = useState<Progreso | null>(() => (vendedor ? progresoEnCache(vendedor.id) : null));
  const [pendientesHoy, setPendientesHoy] = useState(0);
  // De las que siguen en el teléfono, cuántas son negocios nuevos.
  const [pendientesNuevosHoy, setPendientesNuevosHoy] = useState(0);
  // A qué hora capturó las que siguen en el teléfono (para el ritmo del día).
  const [horasPendientesHoy, setHorasPendientesHoy] = useState<number[]>([]);
  const zonas = useZonasRestringidas(vendedor?.id);
  const avisos = useAvisos(vendedor?.id);
  // Visita "Hizo solicitud" que se está ligando con su solicitud de HubSpot.
  const [ligando, setLigando] = useState<{ visitaId: string; nombreNegocio: string } | null>(null);
  // Solicitud sin visita a la que se le está eligiendo su visita.
  const [eligiendoVisita, setEligiendoVisita] = useState<{ dealId: string; nombre: string; creado: number } | null>(null);
  const [cargando, setCargando] = useState(false);
  const [menu, setMenu] = useState(false);
  const [queMide, setQueMide] = useState(false);
  const ultimaCarga = useRef(0);

  const cargar = useCallback(() => {
    if (!vendedor) return;
    ultimaCarga.current = Date.now();
    setCargando(true);
    const hoy = fechaLocal();
    Promise.all([
      prospectosConCache(vendedor.id).then(setLista).catch(() => setLista((l) => l ?? [])),
      progresoConCache(vendedor.id).then((p) => p && setProgreso(p)),
      listarVisitasPendientes().then((ps) => {
        const deHoy = ps.filter((p) => fechaLocal(new Date(p.capturadoEn)) === hoy);
        setPendientesHoy(deHoy.length);
        setPendientesNuevosHoy(deHoy.filter((p) => p.campos.esNegocioNuevo === 'true').length);
        setHorasPendientesHoy(deHoy.map((p) => p.capturadoEn));
      }),
      actualizarZonas(vendedor.id),
    ]).finally(() => setCargando(false));
  }, [vendedor]);

  useEffect(cargar, [cargar, cambios]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - ultimaCarga.current > RECARGA_AL_VOLVER_MS) cargar();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [cargar]);

  // Lo suyo (reagendados, citas) y los prospectos de su territorio, del más
  // cercano al más lejano. Sin rutas por día.
  const cercanos = useCercanos(vendedor?.id, posicion);
  const ruta = useMemo(() => agruparCerca(lista ?? [], cercanos.items, posicion), [lista, cercanos.items, posicion]);
  const llamadas = useMemo(() => agruparLlamadas(lista ?? [], posicion), [lista, posicion]);
  const porLlamar = llamadas.grupos.reduce((n, g) => n + g.paradas.length, 0);

  // La calificación del mes se pide al abrir la app (ver opiniones.tsx): en
  // cuanto cargó su avance y no tiene nada abierto encima (ni la bienvenida
  // o las novedades).
  const algoAbierto = !!(hoja || ligando || eligiendoVisita || menu || queMide || recorrido.modalAbierto);
  useEffect(() => {
    if (!progreso || algoAbierto || !opinion.listo) return;
    const t = setTimeout(() => opinion.enMiRuta(), 1500);
    return () => clearTimeout(t);
  }, [!!progreso, algoAbierto, opinion.listo, opinion.etapa]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!vendedor) return null;

  const hoyIso = fechaLocal();
  const progresoHoy = progreso?.hoy === hoyIso ? progreso : null;
  const visitasHoy = (progresoHoy?.visitasHoy ?? 0) + pendientesHoy;
  // La meta del día son dos, y las fija su líder: prospectos (de su lista o
  // su territorio) y negocios nuevos que encuentra él. Lo de más en una no
  // cubre lo que falta en la otra. Sin respuesta de hoy, las de su perfil.
  const metas = vendedor.metas ?? null;
  const metaProspectos = progresoHoy?.metaProspectos ?? metas?.prospectos ?? 0;
  const metaNuevos = progresoHoy?.metaExternos ?? progresoHoy?.propiosPorDia ?? metas?.externos ?? 0;
  // Las que siguen en el teléfono cuentan de una vez (si alguna ya era de
  // alguien, se corrige al enviarse).
  const propiosHoy = (progresoHoy?.propiosHoy ?? 0) + pendientesNuevosHoy;
  const enZona = evaluarZona(posicion, zonas);
  const siguiente: Parada | undefined = siguienteParada(ruta);
  const citasHoy = ruta.citasHoy.filter((p) => p !== siguiente);
  const restoCerca = ruta.cerca.filter((p) => p !== siguiente);
  const primerNombre = vendedor.nombre.split(' ')[0];
  // Cuándo registró cada visita de hoy (las del servidor y las que siguen en la tablet).
  const horasHoy = [
    ...(progreso?.recientes ?? []).map((v) => new Date(v.createdAt).getTime()).filter((t) => fechaLocal(new Date(t)) === hoyIso),
    ...horasPendientesHoy,
  ];

  return (
    <Pantalla ancho={1060}>
      <header className="hoy-encabezado" style={{ display: 'flex', alignItems: 'center', marginBottom: 18 }}>
        <button
          onClick={() => setMenu(true)}
          aria-label="Mi cuenta"
          data-tour="cuenta"
          className="tap"
          style={{ width: 56, height: 56, borderRadius: '50%', background: vendedor.color, color: '#fff', fontWeight: 800, fontSize: 20, flex: 'none', position: 'relative' }}
        >
          {vendedor.iniciales}
          {/* Calificación del mes pendiente (a los 7 días de pedirla sin respuesta). */}
          {opinion.etapa >= 2 && <span aria-label="Tienes algo pendiente" style={{ position: 'absolute', top: 1, right: 1, width: 15, height: 15, borderRadius: '50%', background: '#e03a2e', border: '2.5px solid #eef5f0' }} />}
        </button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1 className="ellipsis" style={{ margin: 0, fontSize: 26, fontWeight: 800, color: 'var(--ink-900)', letterSpacing: '-.3px' }}>Hola, {primerNombre}</h1>
          <div className="ellipsis" style={{ fontSize: 15, fontWeight: 600, color: '#6f7d75', marginTop: 2 }}>
            {fechaLarga()}
            {vendedor.prueba && (
              <span title="Eres un vendedor de prueba: lo que registres no cuenta en los indicadores del equipo." style={{ marginLeft: 8, fontSize: 12.5, fontWeight: 800, color: '#7b1da3', background: '#f3e6f9', borderRadius: 10, padding: '2px 8px', verticalAlign: 'middle' }}>MODO PRUEBA</span>
            )}
          </div>
        </div>
        <EstadoConexion />
        {/* Siempre a la mano: reportar algo que falla o mandar una idea. */}
        <button
          onClick={() => opinion.abrirReporte()}
          aria-label="Ayuda: reportar un problema o mandar una idea"
          data-tour="ayuda"
          className="tap"
          style={{ height: 48, padding: '0 14px', borderRadius: 14, background: '#fff', border: '1px solid #dfe9e2', display: 'flex', alignItems: 'center', gap: 7, color: 'var(--aviva-green-700)', fontSize: 15, fontWeight: 800, flex: 'none' }}
        >
          <IconAlerta size={20} /><span className="texto-ancho">Ayuda</span>
        </button>
        <button
          onClick={() => { refrescarUbicacion(); cargar(); cercanos.recargar(); }}
          aria-label="Actualizar"
          className="tap"
          style={{ width: 48, height: 48, borderRadius: 14, background: '#fff', border: '1px solid #dfe9e2', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--aviva-green-700)', flex: 'none' }}
        >
          <span className={cargando ? 'girando' : undefined} style={{ display: 'flex' }}><IconRecargar size={22} /></span>
        </button>
      </header>

      <div className="hoy-grid">
        <div className="hoy-col-fija" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {enZona && <AvisoZona estado={enZona.estado} mensaje={enZona.zona.mensaje} />}
          {opinion.etapa >= 2 && <TarjetaCalificacion />}
          <Avance
            visitas={visitasHoy} racha={progreso?.racha ?? 0}
            ruta={{ hechas: (progresoHoy?.prospectosHoy ?? Math.max(0, (progresoHoy?.visitasHoy ?? 0) - (progresoHoy?.nuevosHoy ?? 0))) + (pendientesHoy - pendientesNuevosHoy), meta: metaProspectos }}
            nuevos={{ hechas: propiosHoy, meta: metaNuevos }}
            horas={horasHoy}
          />
          {avisos.mostrarInvitacion && <InvitacionAvisos onActivar={avisos.activar} onPosponer={avisos.posponer} />}
          {!!progreso?.solicitudesSinLigar?.length && <SinLigar items={progreso.solicitudesSinLigar} onLigar={setLigando} />}
          {!!progreso?.solicitudesSinVisita?.length && <SinVisita items={progreso.solicitudesSinVisita} onElegir={setEligiendoVisita} />}
          {siguiente ? <SiguienteParada parada={siguiente} /> : lista && (
            <SinRutaHoy sinTerritorio={cercanos.sinTerritorio} sinUbicacion={!posicion} hayAgendados={ruta.agendados.length > 0} />
          )}
          <button data-tour="nuevo" className="btn btn-secondary tap" onClick={() => navigate('/visita/nueva')} style={{ width: '100%' }}>
            <IconMas size={22} stroke={2.6} /> Registrar negocio nuevo
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
          <div ref={pestanas} data-tour="vistas" role="tablist" style={{ display: 'flex', gap: 6, background: '#dde9e1', borderRadius: 18, padding: 5 }}>
            <BotonVista activa={vista === 'ruta'} onClick={() => cambiarVista('ruta')}><IconPin size={20} /> Cerca de ti</BotonVista>
            <BotonVista activa={vista === 'llamar'} onClick={() => cambiarVista('llamar')}>
              <IconTelefono size={19} /> Llamar
              {porLlamar > 0 && <span style={{ fontSize: 13, fontWeight: 800, background: vista === 'llamar' ? 'var(--aviva-green-700)' : '#b9cfc1', color: '#fff', padding: '2px 8px', borderRadius: 10 }}>{porLlamar}</span>}
            </BotonVista>
          </div>

          {lista == null && <div style={{ padding: 20, textAlign: 'center', color: '#6f7d75', fontWeight: 600 }}>Cargando tus prospectos…</div>}

          {vista === 'llamar' && lista && (
            <VistaLlamadas grupos={llamadas.grupos} yaLlamaste={llamadas.yaLlamaste} onAbrir={setHoja} />
          )}

          {vista === 'ruta' && <>
          {siguiente && posicion && <MiniMapa posicion={posicion} siguiente={siguiente} otros={[...citasHoy, ...restoCerca].slice(0, 6)} />}
          {citasHoy.length > 0 && (
            <Seccion titulo={`Tus citas de hoy · ${citasHoy.length}`} nota="Por hora" tour="lista">
              {citasHoy.map((p) => <ParadaFila key={p.id} parada={p} />)}
            </Seccion>
          )}

          {restoCerca.length > 0 && (
            <Seccion
              titulo={siguiente === ruta.cerca[0] ? 'También cerca de ti' : 'Cerca de ti'} tour={citasHoy.length ? undefined : 'lista'}
              nota={!posicion ? 'Sin ubicación: no se pueden ordenar' : cercanos.deCopia ? (navigator.onLine ? 'No se pudo actualizar: lista guardada' : 'Sin señal: lista guardada') : 'Del más cercano al más lejano'}
            >
              {restoCerca.map((p) => <ParadaFila key={p.id} parada={p} />)}
              {cercanos.hayMas && (
                <button className="btn btn-ghost tap" onClick={cercanos.verMas} disabled={cercanos.cargando} style={{ width: '100%' }}>
                  {cercanos.cargando ? 'Buscando…' : 'Ver más negocios'}
                </button>
              )}
            </Seccion>
          )}

          {posicion == null && lista && (
            <div className="card" style={{ padding: '14px 16px', fontSize: 15, fontWeight: 600, color: '#5a665f', lineHeight: 1.45 }}>
              Activa tu ubicación para ver los negocios de tu territorio que te quedan más cerca.
            </div>
          )}

          {ruta.visitadasHoy.length > 0 && (
            <Plegable titulo={`Visitadas hoy · ${ruta.visitadasHoy.length}`}>
              {ruta.visitadasHoy.map((p) => <ParadaFila key={p.id} parada={{ ...p, distanciaM: null, atrasada: false }} hecha />)}
            </Plegable>
          )}

          {ruta.agendados.length > 0 && (
            <Plegable titulo={`Para otro día · ${ruta.agendados.length}`} discreto>
              {ruta.agendados.map((p) => <ParadaFila key={p.id} parada={p} />)}
            </Plegable>
          )}
          </>}
        </div>
      </div>

      {ligando && (
        <HojaLigar
          vendedorId={vendedor.id} visita={ligando}
          onCerrar={() => setLigando(null)}
          onLigada={(mensaje) => { setLigando(null); setAviso(mensaje); cargar(); opinion.terminoTarea(['ligar']); }}
        />
      )}

      {eligiendoVisita && (
        <HojaSinVisita
          vendedorId={vendedor.id} solicitud={eligiendoVisita} visitas={progreso?.recientes ?? []}
          onCerrar={() => setEligiendoVisita(null)}
          onListo={(mensaje) => { setEligiendoVisita(null); setAviso(mensaje); cargar(); }}
        />
      )}

      {hoja && (
        <HojaLlamada
          parada={hoja}
          vendedorId={vendedor.id}
          onCerrar={() => setHoja(null)}
          onGuardada={(mensaje) => { setHoja(null); setAviso(mensaje); opinion.terminoTarea(['llamada']); }}
        />
      )}

      {aviso && (
        <div role="status" className="aparecer" onClick={() => setAviso(null)} style={{ position: 'absolute', left: 16, right: 16, bottom: opinion.pregunta ? 290 : 86, zIndex: 80, display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
          <div style={{ maxWidth: 560, display: 'flex', alignItems: 'center', gap: 10, background: '#163d2a', color: '#fff', borderRadius: 16, padding: '14px 16px', fontSize: 15, fontWeight: 700, lineHeight: 1.4, boxShadow: '0 8px 24px rgba(0,0,0,.25)', pointerEvents: 'auto' }}>
            <span style={{ flex: 'none', color: '#8fe3b6', display: 'flex' }}><IconCheck size={22} stroke={3} /></span>
            {aviso}
          </div>
        </div>
      )}

      {queMide && <QueMideLaApp onCerrar={() => setQueMide(false)} />}
      {menu && (
        <div onClick={() => setMenu(false)} style={{ position: 'absolute', inset: 0, zIndex: 90, background: 'rgba(10,25,17,.45)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
          <div onClick={(e) => e.stopPropagation()} className="aparecer" style={{ width: '100%', maxWidth: 560, background: '#fff', borderRadius: '24px 24px 0 0', padding: '22px 20px 26px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <span style={{ width: 52, height: 52, borderRadius: '50%', background: vendedor.color, color: '#fff', fontWeight: 800, fontSize: 19, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{vendedor.iniciales}</span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 19, fontWeight: 800, color: 'var(--ink-900)' }}>{vendedor.nombre}</div>
                <div style={{ fontSize: 14, fontWeight: 600, color: '#6f7d75' }}>{[vendedor.producto, vendedor.rutaConfig?.zonas?.[0]?.etiqueta || vendedor.zona].filter(Boolean).join(' · ')}</div>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 18 }}>
              <button className="btn btn-ghost tap" style={{ justifyContent: 'flex-start' }} onClick={() => { setMenu(false); recorrido.verBienvenida(); }}>
                <IconInfo size={20} /> Ver la guía de la app
              </button>
              <button className="btn btn-ghost tap" style={{ justifyContent: 'flex-start' }} onClick={() => { setMenu(false); recorrido.verNovedades(); }}>
                <IconCheck size={20} /> Ver lo nuevo de la app
              </button>
              <button className="btn btn-ghost tap" style={{ justifyContent: 'flex-start' }} onClick={() => { setMenu(false); recorrido.iniciarRecorrido(); }}>
                <IconRuta size={20} /> Recorrido por mi pantalla
              </button>
              <button className="btn btn-ghost tap" style={{ justifyContent: 'flex-start' }} onClick={() => { setMenu(false); recorrido.practicar(); }}>
                <IconCamara size={20} /> Practicar una visita
              </button>
              <button className="btn btn-ghost tap" style={{ justifyContent: 'flex-start' }} onClick={() => { setMenu(false); setQueMide(true); }}>
                <IconInfo size={20} /> Qué registra la app
              </button>
              {opinion.etapa > 0 && (
                <button className="btn btn-ghost tap" style={{ justifyContent: 'flex-start', background: '#fff5dc', color: '#7a5600' }} onClick={() => { setMenu(false); opinion.abrirCalificacion(); }}>
                  <span style={{ fontSize: 19, lineHeight: 1 }}>⭐</span> Calificar la app
                  {opinion.etapa >= 2 && <span style={{ marginLeft: 'auto', width: 10, height: 10, borderRadius: '50%', background: '#e03a2e' }} />}
                </button>
              )}
              <button className="btn btn-ghost tap" style={{ justifyContent: 'flex-start', flexDirection: 'column', alignItems: 'flex-start', gap: 0, paddingTop: 10, paddingBottom: 10 }} onClick={() => { setMenu(false); opinion.abrirReporte(); }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}><IconAlerta size={20} /> Reportar un problema</span>
                <span style={{ fontSize: 13.5, fontWeight: 600, color: '#6f7d75', marginLeft: 30 }}>o mandarnos una idea</span>
              </button>
            </div>
            {avisos.estado === 'denied' && (
              <p style={{ margin: '16px 0 0', fontSize: 14, color: '#8a5a1e', background: '#fdf4e7', borderRadius: 12, padding: '10px 12px', lineHeight: 1.5, fontWeight: 600 }}>
                Los avisos de tus citas están bloqueados en esta tablet. Para recibirlos, toca el candado junto a la dirección (o Ajustes del sitio) y permite las notificaciones.
              </p>
            )}
            {avisos.estado === 'default' && (
              <button className="btn btn-ghost tap" style={{ justifyContent: 'flex-start', marginTop: 10, width: '100%' }} onClick={() => { setMenu(false); avisos.activar(); }}>
                <IconCalendario size={20} /> Activar avisos de mis citas
              </button>
            )}
            <p style={{ margin: '16px 0 0', fontSize: 14, color: '#6f7d75', lineHeight: 1.5 }}>
              Si cierras sesión tendrás que volver a entrar con tu cuenta de Google para registrar visitas.
            </p>
            <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
              <button className="btn btn-ghost tap" style={{ flex: 1 }} onClick={() => setMenu(false)}>Cancelar</button>
              <button className="btn tap" style={{ flex: 1, background: '#c0392b', color: '#fff' }} onClick={salir}><IconSalir size={20} /> Cerrar sesión</button>
            </div>
          </div>
        </div>
      )}
    </Pantalla>
  );
}

type Parte = { hechas: number; meta: number };

// Para lo que dice "hace X min": se vuelve a pintar cada minuto.
function useMinuto(): number {
  const [ahora, setAhora] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setAhora(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return ahora;
}

function haceCuanto(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'hace un momento';
  if (min < 60) return `hace ${min} min`;
  const h = Math.floor(min / 60);
  return `hace ${h} h${min % 60 ? ` ${min % 60} min` : ''}`;
}

const horaCorta = (t: number) => new Date(t).toLocaleTimeString('es-MX', { hour: 'numeric', minute: '2-digit' });

function Avance({ visitas, racha, ruta, nuevos, horas }: { visitas: number; racha: number; ruta: Parte; nuevos: Parte; horas: number[] }) {
  // Dos metas que fija su líder: prospectos (de su lista o su territorio) y
  // negocios nuevos que encuentra él. Lo de más en una no cubre la otra, así
  // que no se suman: el número grande es la principal (prospectos) y la otra
  // va abajo.
  const ahora = useMinuto();
  const conMetas = ruta.meta > 0 || nuevos.meta > 0;
  const principal = ruta.meta > 0 ? { parte: ruta, nombre: 'prospectos' } : nuevos.meta > 0 ? { parte: nuevos, nombre: nuevos.meta === 1 ? 'negocio nuevo' : 'negocios nuevos' } : null;
  const secundaria = ruta.meta > 0 && nuevos.meta > 0 ? nuevos : null;
  const faltanProspectos = Math.max(0, ruta.meta - ruta.hechas);
  const faltanNuevos = Math.max(0, nuevos.meta - nuevos.hechas);
  const faltan = faltanProspectos + faltanNuevos;
  const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;
  const mensaje = !conMetas
    ? (visitas > 0 ? '¡Buen trabajo! Sigue así.' : 'Registra tu primera visita del día.')
    : faltan === 0 ? '¡Cumpliste la meta de hoy!'
      : faltanProspectos && faltanNuevos ? `Te faltan ${plural(faltanProspectos, 'prospecto', 'prospectos')} y ${plural(faltanNuevos, 'negocio nuevo', 'negocios nuevos')}.`
        : faltanProspectos ? `Te ${faltanProspectos === 1 ? 'falta' : 'faltan'} ${plural(faltanProspectos, 'prospecto', 'prospectos')} por visitar.`
          : `Ya cumpliste tus prospectos: te ${faltanNuevos === 1 ? 'falta' : 'faltan'} ${plural(faltanNuevos, 'negocio nuevo', 'negocios nuevos')}.`;
  // El ritmo del día: hace cuánto fue la última y desde qué hora empezó.
  const ultima = horas.length ? Math.max(...horas) : null;
  const primera = horas.length ? Math.min(...horas) : null;
  const sinVisitarHaceMucho = ultima != null && ahora - ultima > 90 * 60_000 && faltan > 0;
  const hechas = principal ? principal.parte.hechas : visitas;
  return (
    <section data-tour="avance" className="card" style={{ padding: '18px 20px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span className="section-title" style={{ margin: 0 }}>{conMetas ? 'Tu meta de hoy' : 'Visitas de hoy'}</span>
        {racha > 0 && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, background: 'var(--aviva-orange-100)', color: 'var(--aviva-orange-700)', padding: '6px 11px', borderRadius: 20, fontSize: 14, fontWeight: 800 }}>
            <IconFuego size={16} color="var(--aviva-orange-500)" /> {racha} {racha === 1 ? 'día' : 'días'} seguidos
          </span>
        )}
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 52, fontWeight: 800, color: principal && hechas >= principal.parte.meta ? '#15703f' : 'var(--ink-900)', lineHeight: 1 }}>{hechas}</span>
        <span style={{ fontSize: 20, fontWeight: 700, color: '#8a978f' }}>
          {principal ? `de ${principal.parte.meta} ${principal.nombre}` : visitas === 1 ? 'visita' : 'visitas'}
        </span>
      </div>
      {principal && <Barra pct={Math.min(100, Math.round((principal.parte.hechas / principal.parte.meta) * 100))} completa={principal.parte.hechas >= principal.parte.meta} alto={12} />}
      {secundaria && <div style={{ marginTop: 14 }}><FilaMeta titulo="Negocios nuevos" parte={secundaria} /></div>}
      <div style={{ fontSize: 15, fontWeight: 700, color: faltan === 0 && conMetas ? '#15703f' : '#3a4a41', marginTop: 12 }}>{mensaje}</div>
      {ultima != null && primera != null && (
        <div style={{ fontSize: 14, fontWeight: 600, color: sinVisitarHaceMucho ? '#a4591a' : '#6f7d75', marginTop: 4 }}>
          Última visita {haceCuanto(ahora - ultima)} · empezaste a las {horaCorta(primera)}
        </div>
      )}
    </section>
  );
}

function FilaMeta({ titulo, parte }: { titulo: string; parte: Parte }) {
  const pct = parte.meta > 0 ? Math.min(100, Math.round((parte.hechas / parte.meta) * 100)) : 100;
  const completa = parte.hechas >= parte.meta;
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 32 }}>
        <span style={{ flex: 1, fontSize: 15, fontWeight: 700, color: '#3a4a41' }}>{titulo}</span>
        <span style={{ fontSize: 15, fontWeight: 800, color: completa ? '#15703f' : 'var(--ink-900)' }}>
          {completa && parte.meta > 0 ? '✓ ' : ''}{parte.hechas} de {parte.meta}
        </span>
      </div>
      <Barra pct={pct} completa={completa} alto={10} />
    </div>
  );
}

function Barra({ pct, completa, alto }: { pct: number; completa: boolean; alto: number }) {
  return (
    <div style={{ height: alto, borderRadius: 8, background: '#e6efe9', overflow: 'hidden', marginTop: 6 }}>
      <div style={{ height: '100%', width: `${pct}%`, borderRadius: 8, background: completa ? 'var(--aviva-green-500)' : 'var(--aviva-green-700)', transition: 'width .4s ease' }} />
    </div>
  );
}

// "Hizo solicitud" que quedaron sin su solicitud de HubSpot (no aparecía
// todavía o no había señal). Se ligan solas si aparecen, pero aquí puede
// hacerlo él.
function SinLigar({ items, onLigar }: { items: { visitaId: string; nombreNegocio: string; createdAt: string }[]; onLigar: (v: { visitaId: string; nombreNegocio: string }) => void }) {
  return (
    <section data-tour="sin-ligar" className="card aparecer" style={{ padding: '16px 18px', border: '2px solid #bcd3f0' }}>
      <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--ink-900)' }}>
        {items.length === 1 ? 'Tienes 1 solicitud sin ligar' : `Tienes ${items.length} solicitudes sin ligar`}
      </div>
      <div style={{ fontSize: 14.5, fontWeight: 600, color: '#5a665f', marginTop: 3, lineHeight: 1.45 }}>Elige cuál es su solicitud para que cuente como tuya, o corrige el resultado si no la hubo.</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 }}>
        {items.map((v) => (
          <div key={v.visitaId} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="ellipsis" style={{ fontSize: 15.5, fontWeight: 800, color: 'var(--ink-800)' }}>{v.nombreNegocio}</div>
              <div style={{ fontSize: 13.5, fontWeight: 600, color: '#8a978f' }}>{etiquetaDia(fechaLocal(new Date(v.createdAt)))} · {new Date(v.createdAt).toLocaleTimeString('es-MX', { hour: 'numeric', minute: '2-digit' })}</div>
            </div>
            <button className="btn btn-primary tap" onClick={() => onLigar(v)} style={{ minHeight: 46, fontSize: 15, padding: '0 16px', flex: 'none' }}>Ligar</button>
          </div>
        ))}
      </div>
    </section>
  );
}

// Resultados a los que se puede corregir un "Hizo solicitud" que no lo fue
// (los mismos que acepta el servidor, ver CORRECCIONES en solicitudes.ts).
const CORRECCIONES = ['Se dejó información', 'Cliente no interesado', 'No es un negocio válido o existente'];
const REAGENDA = 'Se reagenda visita';

function Hoja({ titulo, subtitulo, onCerrar, children }: { titulo: string; subtitulo: string; onCerrar: () => void; children: React.ReactNode }) {
  return (
    <div onClick={onCerrar} style={{ position: 'absolute', inset: 0, zIndex: 90, background: 'rgba(10,25,17,.45)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
      <div onClick={(e) => e.stopPropagation()} className="aparecer" style={{ width: '100%', maxWidth: 620, maxHeight: '88%', overflowY: 'auto', background: '#fff', borderRadius: '24px 24px 0 0', padding: '20px 18px 24px' }}>
        <div style={{ fontSize: 13, fontWeight: 800, letterSpacing: '1px', color: '#6f7d75' }}>{titulo}</div>
        <div style={{ fontSize: 21, fontWeight: 800, color: 'var(--ink-900)', marginTop: 2 }}>{subtitulo}</div>
        {children}
      </div>
    </div>
  );
}

function OpcionHoja({ activa, onClick, titulo, detalle }: { activa: boolean; onClick: () => void; titulo: string; detalle?: string }) {
  return (
    <button
      className="tap" onClick={onClick} aria-pressed={activa} data-track="Opción de la lista"
      style={{ display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left', width: '100%', borderRadius: 14, padding: '12px 14px', background: activa ? '#fff' : '#fbfdfb', border: `2px solid ${activa ? 'var(--aviva-green-700)' : '#d7e6dc'}` }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="ellipsis" style={{ fontSize: 16, fontWeight: 800, color: 'var(--ink-800)' }}>{titulo}</div>
        {detalle && <div style={{ fontSize: 13.5, fontWeight: 600, color: '#6f7d75', marginTop: 2 }}>{detalle}</div>}
      </div>
      {activa && <span style={{ color: 'var(--aviva-green-700)', flex: 'none' }}><IconCheck size={22} stroke={3} /></span>}
    </button>
  );
}

// "Hizo solicitud" sin ligar: elegir cuál es, o corregir el resultado si en
// realidad no hubo solicitud.
function HojaLigar({ vendedorId, visita, onCerrar, onLigada }: {
  vendedorId: string; visita: { visitaId: string; nombreNegocio: string }; onCerrar: () => void; onLigada: (mensaje: string) => void;
}) {
  const [dealId, setDealId] = useState<string | null>(null);
  const [corrigiendo, setCorrigiendo] = useState(false);
  const [resultado, setResultado] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const listo = corrigiendo ? !!resultado : !!dealId;
  const guardar = async () => {
    if (!listo) return;
    setGuardando(true);
    setError('');
    try {
      if (corrigiendo) {
        await api.corregirResultado(visita.visitaId, resultado!);
        onLigada(`Resultado corregido: ${resultadoUI(resultado!).etiqueta}`);
      } else {
        const r = await api.ligarSolicitud(visita.visitaId, dealId!);
        onLigada(`Solicitud ligada: ${r.nombre}`);
      }
    } catch (err: any) {
      setError(err.message || 'No se pudo guardar. Intenta de nuevo.');
    } finally {
      setGuardando(false);
    }
  };
  return (
    <Hoja titulo={corrigiendo ? 'CORREGIR RESULTADO' : 'LIGAR SOLICITUD'} subtitulo={visita.nombreNegocio} onCerrar={onCerrar}>
      {corrigiendo ? (
        <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: '#3a4a41' }}>¿Cómo te fue en realidad?</div>
          {CORRECCIONES.map((r) => <OpcionHoja key={r} activa={resultado === r} onClick={() => setResultado(r)} titulo={resultadoUI(r).etiqueta} />)}
          <button className="tap" onClick={() => { setCorrigiendo(false); setResultado(null); }} style={{ fontSize: 14.5, fontWeight: 800, color: 'var(--aviva-green-700)', padding: '8px 0', textAlign: 'left' }}>
            ← Sí hizo solicitud
          </button>
        </div>
      ) : (
        <>
          <SelectorSolicitud vendedorId={vendedorId} visitaId={visita.visitaId} valor={dealId} onChange={setDealId} />
          <button className="tap" onClick={() => { setCorrigiendo(true); setDealId(null); }} style={{ fontSize: 14.5, fontWeight: 800, color: '#a8322a', padding: '12px 0 0', textAlign: 'left' }}>
            No hizo solicitud: me equivoqué de resultado
          </button>
        </>
      )}
      {error && <div style={{ color: '#b23a2b', fontSize: 15, fontWeight: 700, marginTop: 12 }}>{error}</div>}
      <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
        <button className="btn btn-ghost tap" style={{ flex: 1 }} onClick={onCerrar}>Después</button>
        <button className="btn btn-primary tap" style={{ flex: 1.4, opacity: listo && !guardando ? 1 : 0.6 }} disabled={!listo || guardando} onClick={guardar}>
          {guardando ? 'Guardando…' : corrigiendo ? 'Corregir resultado' : 'Ligar solicitud'}
        </button>
      </div>
    </Hoja>
  );
}

// Solicitudes suyas que no están en ninguna visita: casi siempre porque
// marcó otro resultado. Se le pregunta de qué visita es.
function SinVisita({ items, onElegir }: { items: { dealId: string; nombre: string; creado: number }[]; onElegir: (s: { dealId: string; nombre: string; creado: number }) => void }) {
  return (
    <section data-tour="sin-visita" className="card aparecer" style={{ padding: '16px 18px', border: '2px solid #f3c99a' }}>
      <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--ink-900)' }}>
        {items.length === 1 ? 'Tienes 1 solicitud sin visita' : `Tienes ${items.length} solicitudes sin visita`}
      </div>
      <div style={{ fontSize: 14.5, fontWeight: 600, color: '#5a665f', marginTop: 3, lineHeight: 1.45 }}>
        ¿Marcaste otro resultado al registrar la visita? Dinos de cuál es para que cuente como tuya.
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 }}>
        {items.map((s) => (
          <div key={s.dealId} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="ellipsis" style={{ fontSize: 15.5, fontWeight: 800, color: 'var(--ink-800)' }}>{s.nombre}</div>
              <div style={{ fontSize: 13.5, fontWeight: 600, color: '#8a978f' }}>Creada {etiquetaDia(fechaLocal(new Date(s.creado))).toLowerCase()} · {new Date(s.creado).toLocaleTimeString('es-MX', { hour: 'numeric', minute: '2-digit' })}</div>
            </div>
            <button className="btn btn-primary tap" onClick={() => onElegir(s)} style={{ minHeight: 46, fontSize: 15, padding: '0 16px', flex: 'none' }}>Elegir visita</button>
          </div>
        ))}
      </div>
    </section>
  );
}

function HojaSinVisita({ vendedorId, solicitud, visitas, onCerrar, onListo }: {
  vendedorId: string; solicitud: { dealId: string; nombre: string; creado: number };
  visitas: VisitaReciente[]; onCerrar: () => void; onListo: (mensaje: string) => void;
}) {
  // Sus visitas de 12 h antes a 12 h después de la solicitud, la más cercana
  // primero; sin las que ya tienen solicitud ni las de "Volver otro día".
  const candidatas = visitas
    .filter((v) => !v.ligada && v.resultado !== REAGENDA && Math.abs(new Date(v.createdAt).getTime() - solicitud.creado) <= 12 * 3600_000)
    .sort((a, b) => Math.abs(new Date(a.createdAt).getTime() - solicitud.creado) - Math.abs(new Date(b.createdAt).getTime() - solicitud.creado));
  const [visitaId, setVisitaId] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const ejecutar = async (fn: () => Promise<string>) => {
    setGuardando(true);
    setError('');
    try { onListo(await fn()); } catch (err: any) { setError(err.message || 'No se pudo guardar. Intenta de nuevo.'); } finally { setGuardando(false); }
  };
  return (
    <Hoja titulo="¿DE QUÉ VISITA ES?" subtitulo={solicitud.nombre} onCerrar={onCerrar}>
      <div style={{ fontSize: 15, fontWeight: 600, color: '#5a665f', marginTop: 6, lineHeight: 1.45 }}>
        Elige la visita: su resultado cambiará a "Hizo solicitud".
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 }}>
        {candidatas.map((v) => (
          <OpcionHoja
            key={v.id} activa={visitaId === v.id} onClick={() => setVisitaId(v.id)} titulo={v.nombreNegocio}
            detalle={`${etiquetaDia(fechaLocal(new Date(v.createdAt)))} · ${new Date(v.createdAt).toLocaleTimeString('es-MX', { hour: 'numeric', minute: '2-digit' })} · marcaste "${resultadoUI(v.resultado).etiqueta}"`}
          />
        ))}
        {!candidatas.length && <div style={{ fontSize: 15, fontWeight: 600, color: '#5a665f' }}>No tienes visitas cerca de la hora de esta solicitud.</div>}
      </div>
      {error && <div style={{ color: '#b23a2b', fontSize: 15, fontWeight: 700, marginTop: 12 }}>{error}</div>}
      <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
        <button className="btn btn-ghost tap" style={{ flex: 1 }} disabled={guardando} onClick={() => ejecutar(async () => { await api.descartarSinVisita(vendedorId, solicitud.dealId); return 'Listo: no se volverá a preguntar por esa solicitud'; })}>
          No fue en una visita
        </button>
        <button
          className="btn btn-primary tap" style={{ flex: 1.4, opacity: visitaId && !guardando ? 1 : 0.6 }} disabled={!visitaId || guardando}
          onClick={() => ejecutar(async () => { const r = await api.ligarSolicitud(visitaId!, solicitud.dealId, true); return `Solicitud ligada: ${r.nombre}`; })}
        >
          {guardando ? 'Guardando…' : 'Ligar a esta visita'}
        </button>
      </div>
    </Hoja>
  );
}

// La primera vez: pedirle permiso para avisarle de sus citas. El permiso
// solo se puede pedir con un toque suyo (el navegador lo exige).
function InvitacionAvisos({ onActivar, onPosponer }: { onActivar: () => void; onPosponer: () => void }) {
  return (
    <section data-tour="avisos" className="card aparecer" style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        <span style={{ flex: 'none', width: 44, height: 44, borderRadius: 14, background: '#e2ecfb', color: '#1d5fae', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <IconCalendario size={22} />
        </span>
        <div>
          <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--ink-900)' }}>Que no se te pase ninguna cita</div>
          <div style={{ fontSize: 15, fontWeight: 600, color: '#5a665f', marginTop: 3, lineHeight: 1.45 }}>
            Te avisamos a las 9 am de las citas del día, y 1 hora y 30 minutos antes de cada una.
          </div>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 10 }}>
        <button className="btn btn-ghost tap" onClick={onPosponer} style={{ flex: 1, minHeight: 50, fontSize: 16 }}>Ahora no</button>
        <button className="btn btn-primary tap" onClick={onActivar} style={{ flex: 1.4, minHeight: 50, fontSize: 16 }}>Activar avisos</button>
      </div>
    </section>
  );
}

function SiguienteParada({ parada }: { parada: Parada }) {
  const navigate = useNavigate();
  const ahora = useMinuto();
  const distancia = textoDistanciaCaminando(parada.distanciaM);
  const hora = horaCita(parada);
  // Cuánto falta para la cita (si es hoy).
  const faltaMin = hora ? (() => {
    const [h, m] = hora.split(':').map(Number);
    const d = new Date(ahora);
    return h * 60 + m - (d.getHours() * 60 + d.getMinutes());
  })() : null;
  const cuando = faltaMin == null ? '' : faltaMin <= 0 ? ' · YA ES LA HORA' : faltaMin < 60 ? ` · EN ${faltaMin} MIN` : ` · EN ${Math.floor(faltaMin / 60)} H${faltaMin % 60 ? ` ${faltaMin % 60} MIN` : ''}`;
  return (
    <section data-tour="siguiente" data-zona="Siguiente parada" className="aparecer" style={{ background: 'var(--aviva-green-700)', borderRadius: 22, padding: '18px 20px 20px', color: '#fff' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <span style={{ fontSize: 13, fontWeight: 800, letterSpacing: '1px', color: '#9fd8b8' }}>
          {hora ? `CITA A LAS ${textoHora(hora).toUpperCase()}${cuando}` : parada.atrasada ? 'TE ESPERA DESDE ANTES · MÁS CERCANO' : 'EL MÁS CERCANO A TI'}
        </span>
        {distancia && <span style={{ fontSize: 15, fontWeight: 800, background: 'rgba(255,255,255,.16)', padding: '5px 11px', borderRadius: 12 }}>a {distancia}</span>}
      </div>
      <div style={{ fontSize: 24, fontWeight: 800, marginTop: 10, lineHeight: 1.2 }}>{parada.nombre}</div>
      <div style={{ fontSize: 15, fontWeight: 500, color: '#cfe9da', marginTop: 6, lineHeight: 1.4 }}>
        {[parada.giro, parada.direccion].filter(Boolean).join(' · ')}
      </div>
      <div style={{ display: 'flex', gap: 10, marginTop: 18, flexWrap: 'wrap' }}>
        <button
          onClick={() => navigate(`/llegar/${parada.id}`, { state: { prospecto: parada } })} className="btn tap"
          style={{ flex: 1, minWidth: 150, background: 'rgba(255,255,255,.14)', color: '#fff', border: '2px solid rgba(255,255,255,.35)' }}
        >
          <IconNavegar size={20} stroke={2.4} /> Cómo llegar
        </button>
        <button
          className="btn tap"
          onClick={() => navigate(`/visita/${parada.id}`, { state: { prospecto: parada } })}
          style={{ flex: 1.3, minWidth: 170, background: '#fff', color: 'var(--aviva-green-700)' }}
        >
          Registrar visita
        </button>
      </div>
    </section>
  );
}

function SinRutaHoy({ sinTerritorio, sinUbicacion, hayAgendados }: { sinTerritorio: boolean; sinUbicacion: boolean; hayAgendados: boolean }) {
  const [titulo, texto] = sinUbicacion
    ? ['Activa tu ubicación', 'Con tu ubicación te mostramos los negocios de tu territorio que te quedan más cerca.']
    : sinTerritorio
      ? ['Aún no tienes territorio', 'Tu coordinador todavía no te asigna territorio. Mientras tanto, registra los negocios que visites.']
      : ['No hay negocios pendientes cerca', hayAgendados ? 'Tienes negocios para otro día. También puedes registrar negocios nuevos.' : 'Ya visitaste los de esta zona: muévete a otra parte de tu territorio o registra negocios nuevos.'];
  return (
    <section className="card" style={{ padding: '24px 20px', textAlign: 'center' }}>
      <div style={{ width: 64, height: 64, borderRadius: '50%', background: 'var(--aviva-green-100)', color: '#15915c', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto' }}>
        <IconTienda size={30} />
      </div>
      <div style={{ fontSize: 19, fontWeight: 800, color: 'var(--ink-900)', marginTop: 14 }}>{titulo}</div>
      <p style={{ margin: '8px 0 0', fontSize: 15, color: '#6f7d75', lineHeight: 1.5 }}>{texto}</p>
    </section>
  );
}

function BotonVista({ activa, onClick, children }: { activa: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      role="tab" aria-selected={activa} onClick={onClick} className="tap"
      style={{
        flex: 1, minHeight: 50, borderRadius: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, fontSize: 16, fontWeight: 800,
        background: activa ? '#fff' : 'transparent', color: activa ? 'var(--aviva-green-700)' : '#4f6157',
        boxShadow: activa ? '0 1px 4px rgba(20,60,40,.12)' : 'none',
      }}
    >{children}</button>
  );
}

function Seccion({ titulo, nota, tour, children }: { titulo: string; nota?: React.ReactNode; tour?: string; children: React.ReactNode }) {
  return (
    <section data-tour={tour}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10, marginBottom: 10 }}>
        <h2 className="section-title" style={{ margin: 0 }}>{titulo}</h2>
        {nota && (typeof nota === 'string' ? <span style={{ fontSize: 13, fontWeight: 600, color: '#8a978f' }}>{nota}</span> : nota)}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>{children}</div>
    </section>
  );
}

function Plegable({ titulo, discreto = false, children }: { titulo: string; discreto?: boolean; children: React.ReactNode }) {
  const [abierto, setAbierto] = useState(false);
  return (
    <div>
      <button
        className="tap"
        onClick={() => setAbierto((a) => !a)}
        style={{
          width: '100%', minHeight: 54, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
          padding: '0 16px', borderRadius: 16, fontSize: 16, fontWeight: 800,
          background: discreto ? '#fff' : '#e3efe7', color: 'var(--ink-600)', border: discreto ? '1px solid #dfe9e2' : 'none',
        }}
      >
        {titulo}
        <span style={{ display: 'flex', transform: abierto ? 'rotate(180deg)' : 'none', transition: 'transform .15s' }}><IconAbajo size={22} /></span>
      </button>
      {abierto && <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10 }}>{children}</div>}
    </div>
  );
}

// Un mapa chico (una imagen de Google, no el mapa interactivo: pesa poco y
// no carga Google Maps) con él, la siguiente parada y los más cercanos. Para
// ubicarse de un vistazo; tocarlo abre el Mapa. Si la llave no tiene activada
// la API de mapas estáticos (o no hay señal), no se muestra.
const COLOR_SIGUIENTE = '0x15703f';
const COLOR_OTROS = '0xe07a26';
const COLOR_YO = '0x2a6fdb';

function MiniMapa({ posicion, siguiente, otros }: { posicion: Posicion; siguiente: Parada; otros: Parada[] }) {
  const navigate = useNavigate();
  const caja = useRef<HTMLButtonElement>(null);
  const [ancho, setAncho] = useState(0);
  const [falla, setFalla] = useState(false);
  // Solo se vuelve a pedir la imagen si se movió más de ~60 m (el GPS brinca).
  const [centro, setCentro] = useState(posicion);
  useEffect(() => {
    const dLat = (posicion.lat - centro.lat) * 110540;
    const dLng = (posicion.lng - centro.lng) * 111320 * Math.cos((centro.lat * Math.PI) / 180);
    if (Math.hypot(dLat, dLng) > 60) setCentro(posicion);
  }, [posicion, centro]);
  useEffect(() => {
    const el = caja.current;
    if (!el) return;
    const medir = () => setAncho(Math.min(640, Math.round(el.clientWidth / 20) * 20));
    medir();
    const ro = new ResizeObserver(medir);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const coord = (p: { lat?: number | null; lng?: number | null }) => `${p.lat!.toFixed(5)},${p.lng!.toFixed(5)}`;
  const conUbicacion = (p: Parada) => p.lat != null && p.lng != null;
  // Los ids ordenados: si dos negocios cambian de lugar en la lista, la imagen es la misma.
  const demas = otros.filter((p) => p !== siguiente && conUbicacion(p));
  const llave = [siguiente.id, ...demas.map((p) => p.id).sort()].join(',');
  const url = useMemo(() => {
    if (!GOOGLE_MAPS_API_KEY || !ancho) return null;
    const q = new URLSearchParams({ size: `${ancho}x150`, scale: '2', language: 'es', region: 'mx' });
    q.append('style', 'feature:poi|visibility:off');
    q.append('style', 'feature:transit|visibility:off');
    q.append('markers', `size:mid|color:${COLOR_YO}|${coord(centro)}`);
    if (demas.length) q.append('markers', `size:small|color:${COLOR_OTROS}|${demas.map(coord).join('|')}`);
    if (conUbicacion(siguiente)) q.append('markers', `color:${COLOR_SIGUIENTE}|label:1|${coord(siguiente)}`);
    else q.set('zoom', '16');
    q.set('key', GOOGLE_MAPS_API_KEY);
    return `https://maps.googleapis.com/maps/api/staticmap?${q}`;
  }, [ancho, centro, llave]); // eslint-disable-line react-hooks/exhaustive-deps
  if (falla || !GOOGLE_MAPS_API_KEY) return null;
  return (
    <button
      ref={caja} className="tap card solo-acostada" onClick={() => navigate('/mapa')} aria-label="Abrir el mapa" data-track="Mapa chico"
      style={{ position: 'relative', width: '100%', height: 150, padding: 0, overflow: 'hidden', background: '#e7ece4' }}
    >
      {url && <img src={url} alt="" onError={() => setFalla(true)} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />}
      <span style={{ position: 'absolute', right: 10, bottom: 10, display: 'inline-flex', alignItems: 'center', gap: 6, background: '#fff', color: 'var(--aviva-green-700)', borderRadius: 12, padding: '7px 11px', fontSize: 14, fontWeight: 800, boxShadow: '0 2px 6px rgba(0,0,0,.15)' }}>
        <IconMapa size={18} /> Ver mapa
      </span>
    </button>
  );
}
