import { useEffect, useRef, useState } from 'react';
import { usePantallaModal } from '../analitica';
import { useOpinion, type Tarea } from '../opiniones';
import { IconCheck, IconX } from '../icons';

// Piezas de "Opiniones" en la app del vendedor (la lógica de cuándo sale
// cada una está en opiniones.tsx).

// ——— ¿Qué tan fácil fue…? ———

const PREGUNTAS: Record<Tarea, { texto: string; motivos: [string, string][] }> = {
  visita: {
    texto: '¿Qué tan fácil fue registrar esta visita?',
    motivos: [['ubicacion', 'Ubicación / GPS'], ['fotos', 'Las fotos'], ['solicitud', 'No encontré la solicitud'], ['pasos', 'Muchos pasos'], ['lenta', 'La app estuvo lenta'], ['otro', 'Otro']],
  },
  negocio_nuevo: {
    texto: '¿Qué tan fácil fue registrar este negocio nuevo?',
    motivos: [['ubicacion', 'Ubicación / GPS'], ['fotos', 'Las fotos'], ['datos', 'Escribir los datos'], ['lenta', 'La app estuvo lenta'], ['otro', 'Otro']],
  },
  llamada: {
    texto: '¿Qué tan fácil fue anotar esta llamada?',
    motivos: [['resultado', 'Elegir el resultado'], ['cita', 'Agendar la cita'], ['lenta', 'La app estuvo lenta'], ['otro', 'Otro']],
  },
  llegar: {
    texto: '¿Qué tan fácil fue llegar a este negocio con la app?',
    motivos: [['mapa', 'El mapa me mandó mal'], ['negocio', 'No encontré el negocio'], ['ubicarme', 'Tardó en ubicarme'], ['otro', 'Otro']],
  },
  ligar: {
    texto: '¿Qué tan fácil fue ligar la solicitud?',
    motivos: [['no_aparecia', 'No aparecía la solicitud'], ['cual', 'No sabía cuál elegir'], ['lenta', 'La app estuvo lenta'], ['otro', 'Otro']],
  },
};

const CARAS: { valor: number; cara: string; etiqueta: string }[] = [
  { valor: 1, cara: '😣', etiqueta: 'Muy difícil' },
  { valor: 2, cara: '🙁', etiqueta: 'Difícil' },
  { valor: 3, cara: '😐', etiqueta: 'Normal' },
  { valor: 4, cara: '🙂', etiqueta: 'Fácil' },
  { valor: 5, cara: '😀', etiqueta: 'Muy fácil' },
];

// Se contesta con un toque y no bloquea nada: si no contesta, sigue normal.
// `flotante`: sobre "Mi ruta" (llamadas, ligar); si no, dentro de la pantalla.
export function PreguntaEsfuerzo({ flotante = false }: { flotante?: boolean }) {
  const { pregunta, responderEsfuerzo } = useOpinion();
  const [puntaje, setPuntaje] = useState<number | null>(null);
  const [motivos, setMotivos] = useState<string[]>([]);
  const [comentario, setComentario] = useState('');
  const [gracias, setGracias] = useState(false);
  useEffect(() => { setPuntaje(null); setMotivos([]); setComentario(''); setGracias(false); }, [pregunta?.id]);
  useEffect(() => {
    if (!gracias) return;
    const t = setTimeout(() => responderEsfuerzo(puntaje, motivos, comentario), 1400);
    return () => clearTimeout(t);
  }, [gracias]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!pregunta) return null;
  const p = PREGUNTAS[pregunta.tarea];

  const elegir = (v: number) => {
    setPuntaje(v);
    // Fácil o normal: listo. Difícil: se le pregunta qué le costó.
    if (v >= 3) setGracias(true);
  };

  const contenido = gracias ? (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 17, fontWeight: 800, color: '#15703f', padding: '6px 0' }}>
      <IconCheck size={22} stroke={3} /> ¡Gracias! Nos ayuda a mejorar la app.
    </div>
  ) : (
    <>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        <div style={{ flex: 1, fontSize: 17, fontWeight: 800, color: 'var(--ink-900)', lineHeight: 1.3 }}>{puntaje && puntaje <= 2 ? '¿Qué te costó trabajo?' : p.texto}</div>
        <button className="tap" aria-label="Cerrar pregunta" onClick={() => responderEsfuerzo(puntaje, motivos, comentario)} style={{ flex: 'none', width: 36, height: 36, borderRadius: 12, background: '#eef5f0', color: '#5a665f', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <IconX size={18} />
        </button>
      </div>
      {puntaje && puntaje <= 2 ? (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
            {p.motivos.map(([clave, etiqueta]) => {
              const activo = motivos.includes(clave);
              return (
                <button
                  key={clave} className="tap" aria-pressed={activo} data-track={`Motivo: ${etiqueta}`}
                  onClick={() => setMotivos((m) => (activo ? m.filter((x) => x !== clave) : [...m, clave]))}
                  style={{ minHeight: 44, padding: '0 14px', borderRadius: 22, fontSize: 15, fontWeight: 700, border: `2px solid ${activo ? 'var(--aviva-green-700)' : '#d7e6dc'}`, background: activo ? '#e3f2e8' : '#fff', color: activo ? 'var(--aviva-green-700)' : '#3a4a41' }}
                >{etiqueta}</button>
              );
            })}
          </div>
          {motivos.includes('otro') && (
            <input className="field" value={comentario} onChange={(e) => setComentario(e.target.value)} placeholder="Cuéntanos qué pasó (opcional)" maxLength={500} style={{ marginTop: 10 }} />
          )}
          <button className="btn btn-primary tap" style={{ width: '100%', marginTop: 12, minHeight: 50 }} onClick={() => setGracias(true)}>Enviar</button>
        </>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 6, marginTop: 12 }}>
          {CARAS.map((c) => (
            <button
              key={c.valor} className="tap" onClick={() => elegir(c.valor)} data-track={`Esfuerzo: ${c.etiqueta}`} aria-label={c.etiqueta}
              style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, padding: '8px 2px', borderRadius: 14, background: '#f6faf7', border: '2px solid #e2eae4' }}
            >
              <span style={{ fontSize: 30, lineHeight: 1 }}>{c.cara}</span>
              <span style={{ fontSize: 12, fontWeight: 700, color: '#5a665f', textAlign: 'center', lineHeight: 1.15 }}>{c.etiqueta}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );

  if (!flotante) {
    return <section className="card aparecer" data-zona="Pregunta de facilidad" style={{ marginTop: 20, width: '100%', padding: '16px 16px 14px', textAlign: 'left', border: '2px solid #cfe2d6' }}>{contenido}</section>;
  }
  return (
    <div style={{ position: 'absolute', left: 12, right: 12, bottom: 86, zIndex: 85, display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
      <section className="card aparecer" data-zona="Pregunta de facilidad" style={{ width: '100%', maxWidth: 560, padding: '16px 16px 14px', boxShadow: '0 10px 30px rgba(10,40,25,.22)', pointerEvents: 'auto' }}>{contenido}</section>
    </div>
  );
}

// ——— Calificación del mes ———

const ETIQUETAS_ESTRELLAS = ['Muy mala', 'Mala', 'Regular', 'Buena', 'Excelente'];

function Estrellas({ valor, onElegir, tam = 46 }: { valor: number; onElegir: (n: number) => void; tam?: number }) {
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'center', gap: 6 }}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n} className="tap" onClick={() => onElegir(n)} aria-label={`${n} ${n === 1 ? 'estrella' : 'estrellas'}: ${ETIQUETAS_ESTRELLAS[n - 1]}`}
            data-track={`Calificación: ${n}`}
            style={{ width: tam + 8, height: tam + 8, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none' }}
          >
            <svg width={tam} height={tam} viewBox="0 0 24 24" fill={n <= valor ? '#f5b301' : 'none'} stroke={n <= valor ? '#e0a100' : '#b9c7be'} strokeWidth="1.6" strokeLinejoin="round">
              <polygon points="12 2 15.1 8.3 22 9.3 17 14.1 18.2 21 12 17.8 5.8 21 7 14.1 2 9.3 8.9 8.3 12 2" />
            </svg>
          </button>
        ))}
      </div>
      <div style={{ textAlign: 'center', fontSize: 15, fontWeight: 800, color: valor ? '#8a6400' : '#8a978f', marginTop: 4, minHeight: 20 }}>
        {valor ? ETIQUETAS_ESTRELLAS[valor - 1] : 'Toca una estrella'}
      </div>
    </div>
  );
}

// La pregunta del mes. Tocar una estrella ya cuenta como contestada; lo que
// sigue (qué mejorarías / qué te sirve) es opcional.
// modo 'hoja': sube desde abajo sobre "Mi ruta". 'pantalla': al abrir la app
// en los últimos días del mes.
export function PantallaCalificacion({ modo, estrellasIniciales, nombre, onCalificar, onComentar, onPosponer, onCerrar }: {
  modo: 'hoja' | 'pantalla'; estrellasIniciales?: number; nombre: string;
  onCalificar: (estrellas: number) => void;
  onComentar: (estrellas: number, comentario: string, audio: Blob | null) => Promise<void>;
  onPosponer: () => void; onCerrar: () => void;
}) {
  usePantallaModal('Calificar la app');
  const [estrellas, setEstrellas] = useState(estrellasIniciales ?? 0);
  const [comentario, setComentario] = useState('');
  const [audio, setAudio] = useState<Blob | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [listo, setListo] = useState(false);
  const contestada = estrellas > 0;

  const elegir = (n: number) => {
    // La primera estrella ya guarda la calificación; si cambia de opinión,
    // se actualiza (mismo documento del mes).
    setEstrellas(n);
    onCalificar(n);
  };
  const terminar = async () => {
    if (comentario.trim() || audio) {
      setEnviando(true);
      await onComentar(estrellas, comentario, audio);
      setEnviando(false);
    }
    setListo(true);
    setTimeout(onCerrar, 1600);
  };

  const cuerpo = listo ? (
    <div style={{ textAlign: 'center', padding: '24px 0 10px' }}>
      <div style={{ width: 72, height: 72, borderRadius: '50%', background: 'var(--aviva-green-500)', color: '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><IconCheck size={38} stroke={3} /></div>
      <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--ink-900)', marginTop: 14 }}>¡Gracias, {nombre}!</div>
      <div style={{ fontSize: 16, fontWeight: 600, color: '#5a665f', marginTop: 6 }}>Con lo que nos dices mejoramos la app para ti.</div>
    </div>
  ) : (
    <>
      <div style={{ fontSize: 13, fontWeight: 800, letterSpacing: '1px', color: '#6f7d75' }}>CALIFICACIÓN DEL MES</div>
      <div style={{ fontSize: modo === 'pantalla' ? 28 : 23, fontWeight: 800, color: 'var(--ink-900)', marginTop: 4, lineHeight: 1.2 }}>¿Qué te parece la app?</div>
      {!contestada && (
        <div style={{ fontSize: 15.5, fontWeight: 600, color: '#5a665f', marginTop: 6, lineHeight: 1.45 }}>
          Una vez al mes te preguntamos. Con un toque es suficiente.
        </div>
      )}
      <div style={{ marginTop: 18 }}><Estrellas valor={estrellas} onElegir={elegir} tam={modo === 'pantalla' ? 52 : 44} /></div>
      {contestada && (
        <div className="aparecer" style={{ marginTop: 18 }}>
          <label style={{ display: 'block', fontSize: 16.5, fontWeight: 800, color: 'var(--ink-900)', marginBottom: 8 }}>
            {estrellas <= 3 ? '¿Qué mejorarías?' : '¿Qué es lo que más te sirve?'} <span style={{ fontWeight: 600, color: '#8a978f', fontSize: 14 }}>(opcional)</span>
            <textarea className="field" value={comentario} onChange={(e) => setComentario(e.target.value)} rows={3} maxLength={2000} placeholder="Escribe aquí o graba una nota de voz" style={{ resize: 'none', marginTop: 8, fontWeight: 500 }} />
          </label>
          <GrabadoraVoz valor={audio} onCambio={setAudio} />
        </div>
      )}
      <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
        {contestada ? (
          <button className="btn btn-primary tap" style={{ flex: 1, minHeight: 56, opacity: enviando ? 0.6 : 1 }} disabled={enviando} onClick={terminar}>
            {enviando ? 'Enviando…' : comentario.trim() || audio ? 'Enviar' : 'Listo'}
          </button>
        ) : (
          <button className="btn btn-ghost tap" style={{ flex: 1 }} onClick={onPosponer}>Ahora no</button>
        )}
      </div>
    </>
  );

  if (modo === 'pantalla') {
    return (
      <div style={{ position: 'absolute', inset: 0, zIndex: 105, background: '#eef5f0', display: 'flex', flexDirection: 'column', overflowY: 'auto' }}>
        <div className="aparecer" style={{ width: '100%', maxWidth: 560, margin: 'auto', padding: '28px 20px' }}>
          <div className="card" style={{ padding: '24px 20px' }}>{cuerpo}</div>
        </div>
      </div>
    );
  }
  return (
    <div onClick={contestada ? undefined : onPosponer} style={{ position: 'absolute', inset: 0, zIndex: 95, background: 'rgba(10,25,17,.45)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
      <div onClick={(e) => e.stopPropagation()} className="aparecer" style={{ width: '100%', maxWidth: 620, maxHeight: '92%', overflowY: 'auto', background: '#fff', borderRadius: '24px 24px 0 0', padding: '22px 20px 24px' }}>
        {cuerpo}
      </div>
    </div>
  );
}

// A los 7 días de pedirla sin respuesta (o en los últimos días del mes):
// fija arriba en "Mi ruta".
// No se puede cerrar, pero tampoco estorba para trabajar.
export function TarjetaCalificacion() {
  const { abrirCalificacion } = useOpinion();
  return (
    <section className="card aparecer" data-zona="Tarjeta de calificación" style={{ padding: '16px 18px', border: '2px solid #f3d27a', background: '#fffaf0' }}>
      <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--ink-900)' }}>¿Qué te parece la app?</div>
      <div style={{ fontSize: 14.5, fontWeight: 600, color: '#6b5a2a', marginTop: 3, lineHeight: 1.45 }}>Todavía no nos das tu calificación de este mes. Toca una estrella.</div>
      <div style={{ marginTop: 10 }}><Estrellas valor={0} onElegir={(n) => abrirCalificacion(n)} tam={38} /></div>
    </section>
  );
}

// ——— Reportar un problema ———

export function HojaReporte({ frustracion, onEnviar, onCerrar }: {
  frustracion: boolean;
  onEnviar: (r: { tipo: 'problema' | 'idea'; texto: string; audio: Blob | null }) => Promise<void>;
  onCerrar: () => void;
}) {
  usePantallaModal('Reportar un problema');
  const [tipo, setTipo] = useState<'problema' | 'idea'>('problema');
  const [texto, setTexto] = useState('');
  const [audio, setAudio] = useState<Blob | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [enviado, setEnviado] = useState(false);
  const listo = !!texto.trim() || !!audio;

  const enviar = async () => {
    if (!listo || enviando) return;
    setEnviando(true);
    await onEnviar({ tipo, texto, audio });
    setEnviando(false);
    setEnviado(true);
  };

  return (
    <div onClick={enviando ? undefined : onCerrar} style={{ position: 'absolute', inset: 0, zIndex: 96, background: 'rgba(10,25,17,.45)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
      <div onClick={(e) => e.stopPropagation()} className="aparecer" style={{ width: '100%', maxWidth: 620, maxHeight: '94%', overflowY: 'auto', background: '#fff', borderRadius: '24px 24px 0 0', padding: '20px 18px 24px' }}>
        {enviado ? (
          <div style={{ textAlign: 'center', padding: '20px 0 6px' }}>
            <div style={{ width: 72, height: 72, borderRadius: '50%', background: 'var(--aviva-green-500)', color: '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><IconCheck size={38} stroke={3} /></div>
            <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--ink-900)', marginTop: 14 }}>¡Gracias! Ya lo recibimos</div>
            <div style={{ fontSize: 16, fontWeight: 600, color: '#5a665f', marginTop: 6, lineHeight: 1.45 }}>
              {tipo === 'problema' ? 'Lo revisamos para arreglarlo.' : 'Lo revisamos con el equipo.'}
              {!navigator.onLine && ' Ahora no hay señal: se enviará solo en cuanto haya conexión.'}
            </div>
            <button className="btn btn-primary tap" style={{ width: '100%', marginTop: 20 }} onClick={onCerrar}>Listo</button>
          </div>
        ) : (
          <>
            <div style={{ fontSize: 13, fontWeight: 800, letterSpacing: '1px', color: '#6f7d75' }}>{frustracion ? '¿ALGO NO FUNCIONÓ?' : 'REPORTAR UN PROBLEMA'}</div>
            <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--ink-900)', marginTop: 2 }}>Cuéntanos qué pasó</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 14 }}>
              {([['problema', 'Algo no funciona', '🐞'], ['idea', 'Tengo una idea', '💡']] as const).map(([v, etiqueta, icono]) => (
                <button
                  key={v} className="tap" aria-pressed={tipo === v} onClick={() => setTipo(v)}
                  style={{ minHeight: 58, borderRadius: 14, fontSize: 16, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, border: `2.5px solid ${tipo === v ? 'var(--aviva-green-700)' : '#e2eae4'}`, background: tipo === v ? '#e3f2e8' : '#fafcfa', color: tipo === v ? 'var(--aviva-green-700)' : '#3a4a41' }}
                ><span style={{ fontSize: 20 }}>{icono}</span>{etiqueta}</button>
              ))}
            </div>
            <textarea
              className="field" value={texto} onChange={(e) => setTexto(e.target.value)} rows={4} maxLength={2000}
              placeholder={tipo === 'problema' ? '¿Qué estabas haciendo y qué pasó?' : '¿Qué te ayudaría en tu día?'}
              style={{ resize: 'none', marginTop: 14 }}
            />
            <GrabadoraVoz valor={audio} onCambio={setAudio} />
            <div style={{ fontSize: 13.5, fontWeight: 600, color: '#8a978f', marginTop: 10, lineHeight: 1.45 }}>
              Junto con tu mensaje nos llega en qué pantalla estabas, para encontrar el problema más rápido.
            </div>
            <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
              <button className="btn btn-ghost tap" style={{ flex: 1 }} onClick={onCerrar} disabled={enviando}>Cancelar</button>
              <button className="btn btn-primary tap" style={{ flex: 1.4, opacity: listo && !enviando ? 1 : 0.6 }} disabled={!listo || enviando} onClick={enviar}>
                {enviando ? 'Enviando…' : 'Enviar'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Aparece cuando la app nota toques repetidos sin respuesta.
export function AvisoFrustracion({ onAbrir, onCerrar }: { onAbrir: () => void; onCerrar: () => void }) {
  useEffect(() => {
    const t = setTimeout(onCerrar, 12_000);
    return () => clearTimeout(t);
  }, [onCerrar]);
  return (
    <div style={{ position: 'absolute', left: 16, right: 16, top: 14, zIndex: 88, display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
      <div className="aparecer" style={{ display: 'flex', alignItems: 'center', gap: 6, background: '#163d2a', color: '#fff', borderRadius: 18, padding: '6px 6px 6px 16px', boxShadow: '0 8px 24px rgba(0,0,0,.25)', pointerEvents: 'auto' }}>
        <button className="tap" onClick={onAbrir} style={{ background: 'none', color: '#fff', fontSize: 15.5, fontWeight: 800, minHeight: 44 }}>
          ¿Algo no funcionó? <span style={{ color: '#8fe3b6' }}>Avísanos</span>
        </button>
        <button className="tap" aria-label="Cerrar aviso" onClick={onCerrar} style={{ width: 40, height: 40, borderRadius: 14, background: 'rgba(255,255,255,.12)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <IconX size={18} />
        </button>
      </div>
    </div>
  );
}

// ——— Nota de voz (hasta 1 minuto) ———

const MAX_VOZ_MS = 60_000;
const TIPOS_AUDIO = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];

function puedeGrabar(): boolean {
  return typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

export function GrabadoraVoz({ valor, onCambio }: { valor: Blob | null; onCambio: (b: Blob | null) => void }) {
  const [grabando, setGrabando] = useState(false);
  const [ms, setMs] = useState(0);
  const [error, setError] = useState('');
  const [url, setUrl] = useState<string | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const inicio = useRef(0);

  useEffect(() => {
    if (!valor) { setUrl(null); return; }
    const u = URL.createObjectURL(valor);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [valor]);

  useEffect(() => {
    if (!grabando) return;
    const t = setInterval(() => {
      const d = Date.now() - inicio.current;
      setMs(d);
      if (d >= MAX_VOZ_MS) rec.current?.stop();
    }, 250);
    return () => clearInterval(t);
  }, [grabando]);

  // Si se cierra la hoja grabando, se suelta el micrófono.
  useEffect(() => () => { if (rec.current?.state === 'recording') rec.current.stop(); }, []);

  if (!puedeGrabar()) return null;

  const empezar = async () => {
    setError('');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError('Para grabar, permite el uso del micrófono en esta tablet.');
      return;
    }
    const tipo = TIPOS_AUDIO.find((t) => MediaRecorder.isTypeSupported?.(t));
    const r = new MediaRecorder(stream, { ...(tipo ? { mimeType: tipo } : {}), audioBitsPerSecond: 32_000 });
    const partes: Blob[] = [];
    r.ondataavailable = (e) => { if (e.data.size) partes.push(e.data); };
    r.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      setGrabando(false);
      const blob = new Blob(partes, { type: (r.mimeType || tipo || 'audio/webm').split(';')[0] });
      if (blob.size) onCambio(blob);
    };
    rec.current = r;
    inicio.current = Date.now();
    setMs(0);
    r.start(1000);
    setGrabando(true);
  };

  const seg = Math.floor(ms / 1000);
  return (
    <div style={{ marginTop: 10 }}>
      {valor && url ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <audio src={url} controls style={{ flex: 1, minWidth: 0, height: 44 }} />
          <button className="tap" onClick={() => onCambio(null)} style={{ flex: 'none', minHeight: 44, padding: '0 12px', borderRadius: 12, background: '#fdecea', color: '#a8322a', fontSize: 14.5, fontWeight: 800 }}>Borrar</button>
        </div>
      ) : grabando ? (
        <button className="btn tap" onClick={() => rec.current?.stop()} style={{ width: '100%', background: '#c0392b', color: '#fff' }}>
          <span style={{ width: 12, height: 12, borderRadius: 3, background: '#fff' }} /> Detener · 0:{String(seg).padStart(2, '0')} de 1:00
        </button>
      ) : (
        <button className="btn btn-secondary tap" onClick={empezar} style={{ width: '100%' }}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M19 10v1a7 7 0 0 1-14 0v-1" /><line x1="12" y1="18" x2="12" y2="22" /></svg>
          Grabar nota de voz
        </button>
      )}
      {error && <div style={{ fontSize: 14, fontWeight: 700, color: '#a8322a', marginTop: 6 }}>{error}</div>}
    </div>
  );
}
