import { useEffect, useLayoutEffect, type ReactNode } from 'react';
import { Routes, Route, useLocation, Navigate } from 'react-router-dom';
import { AuthProvider, RequireAuth } from '@aviva/ui';
import { SessionProvider, useSession } from './session';
import { NoVendedor } from './pages/NoVendedor';
import { Hoy } from './pages/Hoy';
import { Mapa } from './pages/Mapa';
import { Historial } from './pages/Historial';
import { RegistrarVisita } from './pages/visita/RegistrarVisita';
import { VisitaExito } from './pages/visita/VisitaExito';
import { ComoLlegar } from './pages/ComoLlegar';
import { AppShell } from './components/AppShell';
import { BottomNav } from './components/BottomNav';
import { LocationGate } from './components/LocationGate';
import { UbicacionProvider } from './ubicacion';
import { OfflineSync } from './offline';
import { RecorridoProvider, useRecorrido } from './recorrido';
import { OpinionProvider } from './opiniones';
import { iniciarAnalitica, MedicionPantallas } from './analitica';
import { iniciarGrabacion } from './grabacion';
import type { Vendedor } from './api';
import { AvisoLogin } from './components/QueMide';

// Medición de uso de la app (lo ve el admin en "Uso de la app"): eventos
// ligeros siempre y, en algunas sesiones, la grabación. Arranca antes del
// permiso de ubicación para ver también a quien se queda atorado ahí.
function Medicion({ vendedor }: { vendedor: Vendedor }) {
  // useLayoutEffect: queda lista antes de que las pantallas registren su
  // primera vista (esas van en useEffect).
  useLayoutEffect(() => iniciarAnalitica(vendedor.id), [vendedor.id]);
  useEffect(() => iniciarGrabacion(vendedor), [vendedor.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return <MedicionPantallas />;
}

// Opiniones van dentro del onboarding: no se piden mientras está abierta la
// bienvenida, las novedades o el recorrido guiado.
function Opiniones({ vendedor, children }: { vendedor: Vendedor; children: ReactNode }) {
  const { modalAbierto } = useRecorrido();
  return <OpinionProvider vendedor={vendedor} modalAbierto={modalAbierto}>{children}</OpinionProvider>;
}

function AppShellConSesion() {
  const { vendedor, loading } = useSession();
  const { pathname } = useLocation();

  if (loading) return <AppShell />;
  if (!vendedor) return <NoVendedor />;

  // Registrar una visita es una tarea de pantalla completa: sin la barra de
  // abajo hay más espacio y menos toques accidentales.
  const enVisita = pathname.startsWith('/visita') || pathname.startsWith('/llegar');

  return (
    <AppShell>
      <Medicion vendedor={vendedor} />
      {/* Sin ubicación habilitada no se puede usar la app: el gate bloquea
          todo, y el GPS compartido y la sincronización solo arrancan cuando
          ya hay ubicación. */}
      <LocationGate>
        <UbicacionProvider vendedorId={vendedor.id}>
          <OfflineSync />
          <RecorridoProvider vendedor={vendedor}>
            <Opiniones vendedor={vendedor}>
            <div style={{ flex: 1, overflowY: 'auto', WebkitOverflowScrolling: 'touch' }}>
              <Routes>
                <Route path="/" element={<Hoy />} />
                <Route path="/mapa" element={<Mapa />} />
                <Route path="/historial" element={<Historial />} />
                <Route path="/visita/nueva" element={<RegistrarVisita nueva />} />
                <Route path="/visita/practica" element={<RegistrarVisita practica />} />
                <Route path="/visita/exito" element={<VisitaExito />} />
                <Route path="/visita/:id" element={<RegistrarVisita />} />
                <Route path="/llegar/:id" element={<ComoLlegar />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </div>
            {!enVisita && <BottomNav />}
            </Opiniones>
          </RecorridoProvider>
        </UbicacionProvider>
      </LocationGate>
    </AppShell>
  );
}

function App() {
  return (
    <AuthProvider>
      <RequireAuth aviso={<AvisoLogin />}>
        <SessionProvider>
          <AppShellConSesion />
        </SessionProvider>
      </RequireAuth>
    </AuthProvider>
  );
}

export default App;
