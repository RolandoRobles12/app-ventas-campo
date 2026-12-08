import { useEffect, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useSession } from '../../session';
import { useUbicacion } from '../../ubicacion';
import { rutaEnCache, useCambiosDeRuta } from '../../offline';
import { agruparCerca, siguienteParada, textoDistancia } from '../../ruta';
import { leadsEnCopia } from '../../cerca';
import { etiquetaDia } from '../../fechas';
import { resultadoUI } from '../../resultados';
import { IconCheck, IconInfo, IconReloj, IconSiguiente } from '../../icons';
import { TAREAS_EN_VISITA, llegoHacePoco, useOpinion } from '../../opiniones';
import { PreguntaEsfuerzo } from '../../components/Opiniones';

interface Estado {
  nombre: string;
  resultado: string;
  fotos?: number;
  pendiente?: boolean;
  // El "negocio nuevo" ya era de alguien: no cuenta para su meta de nuevos.
  duplicado?: 'en_tu_ruta' | 'ruta_de_otro' | 'visitado_reciente' | null;
  // "Hizo solicitud": 'ligada', 'pendiente' (todavía no aparecía) o por qué
  // no se pudo ligar ('ocupada', 'no_es_suya', 'error'…).
  solicitud?: string | null;
  reagendarPara?: string | null;
  // Visita de práctica del onboarding: no se guardó nada.
  practica?: boolean;
  // Para la pregunta de qué tan fácil fue (ver opiniones.tsx).
  prospectoId?: string | null;
  nuevo?: boolean;
  tuvoBloqueo?: boolean;
}

// Después de guardar, el siguiente paso natural es ir al negocio más
// cercano que le queda: se ofrece directo para no tener que regresar a la
// lista y buscarlo.
export function VisitaExito() {
  const navigate = useNavigate();
  const { state, key } = useLocation();
  const opinion = useOpinion();
  const { vendedor } = useSession();
  const { posicion } = useUbicacion();
  const cambios = useCambiosDeRuta();
  const s = (state as Estado | null) ?? { nombre: 'el negocio', resultado: '' };
  const r = resultadoUI(s.resultado);

  const siguiente = useMemo(() => {
    if (!vendedor || s.practica) return null;
    return siguienteParada(agruparCerca(rutaEnCache(vendedor.id) ?? [], leadsEnCopia(vendedor.id), posicion)) ?? null;
    // `cambios` recalcula cuando la marca local de esta visita ya se guardó.
  }, [vendedor, posicion, cambios]); // eslint-disable-line react-hooks/exhaustive-deps

  // Terminó de registrar: si toca, se le pregunta qué tan fácil fue (la
  // visita o, si llegó con "Cómo llegar", llegar al negocio).
  useEffect(() => {
    if (s.practica || !state) return;
    opinion.terminoTarea(
      [s.nuevo ? 'negocio_nuevo' : 'visita', ...(llegoHacePoco(s.prospectoId) ? ['llegar' as const] : [])],
      { tuvoBloqueo: s.tuvoBloqueo, sinSenal: s.pendiente },
    );
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const preguntaAqui = !!opinion.pregunta && TAREAS_EN_VISITA.includes(opinion.pregunta.tarea);

  return (
    <div style={{ maxWidth: 620, margin: '0 auto', padding: '40px 20px 28px', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center' }}>
      <div className="aparecer" style={{ width: 104, height: 104, borderRadius: '50%', background: 'var(--aviva-green-500)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <IconCheck size={54} stroke={3} />
      </div>
      <h1 style={{ margin: '22px 0 0', fontSize: 30, fontWeight: 800, color: 'var(--ink-900)' }}>{s.practica ? '¡Así se registra una visita!' : '¡Visita registrada!'}</h1>
      <p style={{ margin: '8px 0 0', fontSize: 17, fontWeight: 600, color: '#6f7d75' }}>{s.nombre}</p>
      {s.resultado && (
        <span style={{ marginTop: 12, display: 'inline-flex', alignItems: 'center', gap: 8, background: r.fondo, color: r.color, fontWeight: 800, fontSize: 15, padding: '8px 14px', borderRadius: 20 }}>
          <r.Icon size={18} /> {r.etiqueta}{s.reagendarPara ? ` · ${etiquetaDia(s.reagendarPara)}` : ''}
        </span>
      )}

      {s.pendiente && (
        <div style={{ marginTop: 20, width: '100%', display: 'flex', alignItems: 'center', gap: 12, background: '#fdf4e7', borderRadius: 16, padding: '14px 16px', textAlign: 'left' }}>
          <span style={{ color: '#e07a26', flex: 'none', display: 'flex' }}><IconReloj size={24} /></span>
          <span style={{ fontSize: 15, fontWeight: 600, color: '#8a5a1e', lineHeight: 1.45 }}>
            Sin señal ahora mismo: la visita quedó guardada en la tablet y se enviará sola en cuanto haya conexión. No necesitas hacer nada.
          </span>
        </div>
      )}

      {s.duplicado && (
        <div style={{ marginTop: 20, width: '100%', display: 'flex', alignItems: 'center', gap: 12, background: '#fff5ea', border: '2px solid #f3c99a', borderRadius: 16, padding: '14px 16px', textAlign: 'left' }}>
          <span style={{ color: '#c96a1e', flex: 'none', display: 'flex' }}><IconInfo size={24} /></span>
          <span style={{ fontSize: 15, fontWeight: 600, color: '#8a5a1e', lineHeight: 1.45 }}>
            <b style={{ display: 'block', fontWeight: 800 }}>
              {s.duplicado === 'en_tu_ruta' ? 'Este negocio ya estaba en tu lista.'
                : s.duplicado === 'ruta_de_otro' ? 'Este negocio ya está asignado a otro compañero.'
                  : 'Este negocio ya se visitó hace poco.'}
            </b>
            La visita se guardó, pero no cuenta como negocio nuevo para tu meta. Busca negocios que todavía nadie haya visitado.
          </span>
        </div>
      )}

      {s.solicitud && s.solicitud !== 'ligada' && !s.pendiente && (
        <div style={{ marginTop: 20, width: '100%', display: 'flex', alignItems: 'center', gap: 12, background: '#f2f7fd', border: '2px solid #bcd3f0', borderRadius: 16, padding: '14px 16px', textAlign: 'left' }}>
          <span style={{ color: '#1d5fae', flex: 'none', display: 'flex' }}><IconInfo size={24} /></span>
          <span style={{ fontSize: 15, fontWeight: 600, color: '#1d4f8f', lineHeight: 1.45 }}>
            <b style={{ display: 'block', fontWeight: 800 }}>
              {s.solicitud === 'ocupada' ? 'Esa solicitud ya estaba ligada a otra visita.'
                : s.solicitud === 'no_es_suya' ? 'Esa solicitud no es tuya.'
                  : s.solicitud === 'pendiente' ? 'La solicitud quedó sin ligar.'
                    : 'No pudimos ligar la solicitud ahora.'}
            </b>
            La visita se guardó. Cuando aparezca la solicitud, lígala desde Cerca de ti; si no, se liga sola.
          </span>
        </div>
      )}

      {s.practica && (
        <div style={{ marginTop: 20, width: '100%', background: '#fff', border: '1px solid #dfe9e2', borderRadius: 16, padding: '16px 18px', textAlign: 'left', fontSize: 16, fontWeight: 600, color: '#3a4a41', lineHeight: 1.5 }}>
          Esta fue de práctica: no se guardó ni cuenta para tu meta. En una visita real, aquí te mostramos el negocio más cercano para que sigas sin regresar a la lista.
          <div style={{ fontWeight: 800, color: '#15703f', marginTop: 8 }}>¡Ya estás listo para las de verdad! 💪</div>
        </div>
      )}

      {preguntaAqui && <PreguntaEsfuerzo />}

      {s.practica ? null : siguiente ? (
        <section className="card aparecer" style={{ marginTop: 26, width: '100%', padding: 18, textAlign: 'left' }}>
          <div className="section-title" style={{ marginBottom: 8 }}>El más cercano</div>
          <div style={{ fontSize: 21, fontWeight: 800, color: 'var(--ink-900)' }}>{siguiente.nombre}</div>
          <div className="ellipsis" style={{ fontSize: 15, fontWeight: 500, color: '#6f7d75', marginTop: 4 }}>
            {[textoDistancia(siguiente.distanciaM) && `a ${textoDistancia(siguiente.distanciaM)}`, siguiente.direccion].filter(Boolean).join(' · ')}
          </div>
          <button
            className="btn btn-primary tap"
            style={{ width: '100%', marginTop: 16, minHeight: 60 }}
            onClick={() => navigate(`/visita/${siguiente.id}`, { replace: true, state: { prospecto: siguiente } })}
          >
            Visitar este <IconSiguiente size={22} stroke={2.8} />
          </button>
        </section>
      ) : (
        <p style={{ marginTop: 26, fontSize: 16, fontWeight: 700, color: '#15703f' }}>No te quedan negocios pendientes cerca. 🎉</p>
      )}

      <button className="btn btn-secondary tap" style={{ width: '100%', marginTop: 12 }} onClick={() => navigate('/', { replace: true })}>
        Volver a Cerca de ti
      </button>
    </div>
  );
}
