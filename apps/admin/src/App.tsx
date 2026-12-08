import { Routes, Route, Navigate } from 'react-router-dom';
import { Tablero } from './pages/Tablero';
import { AuthProvider, RequireAuth } from '@aviva/ui';
import { SessionProvider, useSession } from './session';
import { FiltersProvider } from './filters';
import { ToastProvider } from './toast';
import { Chrome } from './components/Chrome';
import { NoAdmin } from './pages/NoAdmin';
import { EnVivo } from './pages/EnVivo';
import { Visitas } from './pages/Visitas';
import { Llamadas } from './pages/Llamadas';
import { Territorios } from './pages/Territorios';
import { TerritorioEditar, TerritorioNuevo } from './pages/TerritorioNuevo';
import { Territorio } from './pages/Territorio';
import { ZonasVendedor } from './pages/ZonasVendedor';
import { Equipo } from './pages/Equipo';
import { Usuarios } from './pages/Usuarios';
import { Uso } from './pages/Uso';
import { Opiniones } from './pages/Opiniones';

function AppShell() {
  const { isAdmin, loading } = useSession();

  if (loading) return null;
  if (!isAdmin) return <NoAdmin />;

  return (
    <ToastProvider>
      <FiltersProvider>
        <Chrome>
          <Routes>
            <Route path="/" element={<Navigate to="/tablero" replace />} />
            <Route path="/tablero" element={<Tablero />} />
            <Route path="/resumen" element={<Navigate to="/tablero" replace />} />
            <Route path="/en-vivo" element={<EnVivo />} />
            <Route path="/visitas" element={<Visitas />} />
            <Route path="/llamadas" element={<Llamadas />} />
            <Route path="/uso" element={<Uso />} />
            <Route path="/opiniones" element={<Opiniones />} />
            <Route path="/territorios" element={<Territorios />} />
            <Route path="/territorios/nuevo" element={<TerritorioNuevo />} />
            <Route path="/territorios/:id" element={<Territorio />} />
            <Route path="/territorios/:id/editar" element={<TerritorioEditar />} />
            <Route path="/zonas/:vendedorId" element={<ZonasVendedor />} />
            <Route path="/rutas/*" element={<Navigate to="/territorios" replace />} />
            <Route path="/equipo" element={<Equipo />} />
            <Route path="/usuarios" element={<Usuarios />} />
            <Route path="*" element={<Navigate to="/tablero" replace />} />
          </Routes>
        </Chrome>
      </FiltersProvider>
    </ToastProvider>
  );
}

function App() {
  return (
    <AuthProvider>
      <RequireAuth>
        <SessionProvider>
          <AppShell />
        </SessionProvider>
      </RequireAuth>
    </AuthProvider>
  );
}

export default App;
