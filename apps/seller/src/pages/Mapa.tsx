import { MapaTerritorio } from '../components/MapaTerritorio';

// El mapa a pantalla completa (el mismo del inicio, más grande): para
// recorrer el territorio y ubicarse en la calle.
export function Mapa() {
  return (
    <div style={{ position: 'relative', height: '100%', minHeight: 400 }}>
      <MapaTerritorio />
    </div>
  );
}
