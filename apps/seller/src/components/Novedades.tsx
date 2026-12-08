import { IconAlerta, IconCalendario, IconCheck, IconInfo, IconPin } from '../icons';
import { usePantallaModal } from '../analitica';

// Qué cambió en la app, para quien ya la usaba (los nuevos lo ven en la
// bienvenida). Sale una vez por versión: subir NOVEDADES_VERSION y cambiar
// la lista cuando haya cambios que el vendedor deba conocer. Primero lo que
// le ayuda en su día (para qué sirve y cómo usarla); el aviso de cómo
// medimos el uso de la app va al final.
export const NOVEDADES_VERSION = '2026-12-cerca';

const NOVEDADES = [
  { Icon: IconPin, color: '#15703f', fondo: '#dcf1e5', titulo: 'Cerca de ti', texto: 'Ya no hay ruta por día: ves los negocios de tu territorio del más cercano al más lejano según dónde estás. Si un compañero visita uno antes, ya no te sale.' },
  { Icon: IconCheck, color: '#c96a1e', fondo: '#fdecdb', titulo: 'Tus metas del día', texto: 'Tu líder fija dos metas: prospectos que visitas y negocios nuevos que encuentras en la calle. Arriba ves cuánto llevas de cada una.' },
  { Icon: IconAlerta, color: '#8f3025', fondo: '#fdecea', titulo: '¿Algo falla? Avísanos', texto: 'Toca "Ayuda", arriba a la derecha en Cerca de ti. Escribe qué pasó o graba una nota de voz; también puedes mandarnos ideas. Funciona aunque no tengas señal.' },
  { Icon: IconCheck, color: '#15703f', fondo: '#dcf1e5', titulo: 'Una pregunta rápida de vez en cuando', texto: 'Al terminar algunas tareas te preguntamos qué tan fácil fue, con un solo toque. Nunca más de una pregunta al día. Si no quieres contestar, sigue normal.' },
  { Icon: IconCalendario, color: '#7b1da3', fondo: '#f3e6f9', titulo: 'Califica la app cada mes', texto: 'Una vez al mes te preguntamos "¿Qué te parece la app?". Con tocar una estrella es suficiente, y ese mes ya no te lo volvemos a preguntar.' },
  { Icon: IconInfo, color: '#1d5fae', fondo: '#e2ecfb', titulo: 'Mejoramos la app con tu uso', texto: 'Registramos cómo usas la app, incluso grabando la pantalla, para mejorarla para ti. Nunca lo que escribes ni tus fotos.' },
];

export function Novedades({ onRecorrido, onCerrar }: { onRecorrido: () => void; onCerrar: () => void }) {
  usePantallaModal('Novedades');
  return (
    <div style={{ position: 'absolute', inset: 0, zIndex: 110, background: '#eef5f0', display: 'flex', flexDirection: 'column', overflowY: 'auto' }}>
      <div className="aparecer" style={{ width: '100%', maxWidth: 620, margin: '0 auto', padding: '28px 20px 24px' }}>
        <div style={{ fontSize: 14, fontWeight: 800, letterSpacing: '1px', color: '#15703f' }}>NOVEDADES</div>
        <h1 style={{ margin: '6px 0 0', fontSize: 28, fontWeight: 800, color: 'var(--ink-900)', letterSpacing: '-.3px' }}>Lo nuevo en tu app</h1>
        <p style={{ margin: '8px 0 0', fontSize: 17, fontWeight: 500, color: '#3a4a41', lineHeight: 1.5 }}>Ahora puedes decirnos qué falla y qué te gustaría que tuviera.</p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 20 }}>
          {NOVEDADES.map((n) => (
            <div key={n.titulo} className="card" style={{ display: 'flex', gap: 14, alignItems: 'flex-start', padding: '14px 16px' }}>
              <span style={{ flex: 'none', width: 44, height: 44, borderRadius: 14, background: n.fondo, color: n.color, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <n.Icon size={22} />
              </span>
              <div>
                <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--ink-900)' }}>{n.titulo}</div>
                <div style={{ fontSize: 15, fontWeight: 600, color: '#5a665f', marginTop: 3, lineHeight: 1.45 }}>{n.texto}</div>
              </div>
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 22 }}>
          <button className="btn btn-primary tap" onClick={onCerrar} style={{ minHeight: 58 }}><IconCheck size={22} stroke={3} /> Entendido</button>
          <button className="btn btn-ghost tap" onClick={onRecorrido}>Ver mi pantalla paso a paso</button>
        </div>
        <p style={{ margin: '14px 0 0', fontSize: 14, fontWeight: 600, color: '#6f7d75', textAlign: 'center' }}>Lo puedes volver a ver tocando tus iniciales.</p>
      </div>
    </div>
  );
}
