import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, type ZonaRestringida } from '../api';
import { useFilters } from '../filters';
import { PageHeader } from '../components/FilterBar';
import { PlannerMap, ROJO_PROHIBIDA } from '../components/PlannerMap';
import { ZonasProhibidas, type ZonaEnEdicion } from '../components/ZonasProhibidas';
import { conCentro, centroide } from '../lib/zonas';
import { Aviso, Avatar } from '../components/ui';
import { prodBadgeStyle } from '../badges';

// Donde un vendedor no puede visitar ni prospectar. Los negocios de su
// territorio que caen dentro no le salen; las zonas se pueden compartir
// entre vendedores.
export function ZonasVendedor() {
  const { vendedorId = '' } = useParams();
  const { vendedores } = useFilters();
  const vendedor = vendedores.find((v) => v.id === vendedorId);
  const [zonas, setZonas] = useState<ZonaRestringida[]>([]);
  const [editando, setEditando] = useState<ZonaEnEdicion | null>(null);
  const [eligiendo, setEligiendo] = useState(false);
  const [encuadrar, setEncuadrar] = useState(0);

  const recargar = () => api.zonasRestringidas().then(setZonas).catch(() => {});
  useEffect(() => { recargar().then(() => setEncuadrar((n) => n + 1)); }, []);
  // Al buscar un lugar para una zona nueva, el mapa va hacia allá.
  useEffect(() => { if (editando?.centro) setEncuadrar((n) => n + 1); }, [editando?.centro?.lat, editando?.centro?.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  const suyas = useMemo(() => zonas.filter((z) => z.vendedorIds.includes(vendedorId)), [zonas, vendedorId]);
  const referencia = suyas[0]?.puntos.length ? centroide(suyas[0].puntos) : null;

  if (!vendedor) return <div className="screen" style={{ color: '#8a978f', fontSize: 13 }}>{vendedores.length ? <Aviso tono="error">No se encontró ese vendedor. <Link to="/territorios">Volver</Link></Aviso> : 'Cargando…'}</div>;

  return (
    <div className="screen">
      <PageHeader
        icon={<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="#c62828" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="m5.7 5.7 12.6 12.6" /></svg>}
        title={`Donde no puede ir`} subtitle={`Zonas donde ${vendedor.nombre} no visita ni prospecta: los negocios de adentro no le salen`}
        right={<Link to="/territorios" style={{ fontSize: 13, fontWeight: 600 }}>← Territorios y metas</Link>}
      />
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(320px, 380px) 1fr', gap: 16, alignItems: 'start' }}>
        <aside style={{ background: '#fff', border: '1px solid #e3eae5', borderRadius: 12, padding: '14px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            <Avatar color={vendedor.color} iniciales={vendedor.iniciales} />
            <div>
              <div style={{ fontWeight: 600, color: '#263238' }}>{vendedor.nombre}</div>
              <span style={prodBadgeStyle(vendedor.producto)}>{vendedor.producto}</span>
            </div>
          </div>
          <ZonasProhibidas
            vendedor={vendedor} vendedores={vendedores} zonas={zonas} recargar={recargar}
            editando={editando} setEditando={(z) => { setEditando(z); if (z) setEligiendo(false); }}
            eligiendo={eligiendo} setEligiendo={setEligiendo} referencia={referencia} onCambio={() => {}}
          />
        </aside>
        <div style={{ position: 'relative', borderRadius: 12, overflow: 'hidden', border: '1px solid #e3eae5', height: 'calc(100vh - 160px)', minHeight: 420 }}>
          <PlannerMap
            areas={[]} areaActiva={0} onArea={() => {}} zonasBloqueadas
            restringidas={[
              ...suyas.filter((z) => z.id !== editando?.id).map((z) => ({ id: z.id, nombre: z.nombre, puntos: z.puntos })),
              ...(eligiendo ? zonas.filter((z) => !suyas.includes(z)).map((z) => ({ id: z.id, nombre: z.nombre, puntos: z.puntos, tenue: true })) : []),
            ]}
            editandoRestringida={editando?.puntos ?? null} onEditandoRestringida={(pts) => setEditando((z) => (z ? { ...z, puntos: pts } : z))}
            onClicRestringida={editando?.modo === 'buscar' ? (p) => setEditando((z) => (z ? conCentro(z, p) : z)) : undefined}
            restringidaEditable={editando?.modo === 'dibujar'}
            existentes={[]} preview={[]} diaSeleccionado={null} onElegirDia={() => {}}
            encuadrarToken={encuadrar} alto="100%"
          />
          <div style={{ position: 'absolute', left: 12, bottom: 12, background: '#fff', borderRadius: 9, padding: '8px 12px', boxShadow: '0 2px 8px rgba(0,0,0,.12)', fontSize: 12, color: editando ? ROJO_PROHIBIDA : '#5a665f', fontWeight: editando ? 600 : 400 }}>
            {editando ? (editando.modo === 'buscar' ? 'Clic: centro de la zona' : 'Clic: esquina de la zona') : suyas.length ? `${suyas.length} ${suyas.length === 1 ? 'zona' : 'zonas'} donde no puede ir` : 'No tiene zonas prohibidas'}
          </div>
        </div>
      </div>
    </div>
  );
}
