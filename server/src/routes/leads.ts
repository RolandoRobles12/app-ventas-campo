import { Router } from 'express';
import { db } from '../db.js';
import { puedeActuarComoVendedor, vendedorAjeno } from '../auth.js';
import { poligonosDeVendedor } from '../zonasRestringidas.js';
import { disponiblesCercanos } from '../leads/busqueda.js';
import { COL_LEADS, centroCelda, resumenDe, territoriosDeVendedor, type LeadDoc } from '../leads/modelo.js';

// Prospectos de los territorios de un vendedor, para la app:
//   GET /cerca?vendedorId&lat&lng&limite  → los disponibles más cercanos a él
//   GET /area?vendedorId&lat&lng&radio    → puntos alrededor (para el mapa)
//   GET /resumen?vendedorId               → cuántos hay por celda de ~1 km
//                                           (mapa alejado: todo el territorio
//                                           sin bajar miles de negocios)
// Las tres dicen `sinTerritorio` si no tiene ningún territorio activo.
// Nunca se lee la lista completa: se busca de lo más cercano a lo más lejano
// por celdas de geohash (ver leads/busqueda.ts).
export const leadsRouter = Router();

// Hasta dónde se buscan los más cercanos ("Cerca de ti").
const RADIO_CERCA_MAX = 25000;
const MAX_LIMITE = 200;
const MAX_PUNTOS_AREA = 4000;
const RADIO_AREA_MAX = 8000;

export interface LeadCercano {
  id: string; territorioId: string; negocioId: string; nombre: string; direccion: string; giro: string; telefono: string | null;
  lat: number; lng: number; distanciaM: number;
}

// ~1 m de precisión: suficiente para el mapa y la respuesta pesa menos.
const redondear = (v: number) => Math.round(v * 1e5) / 1e5;
const num = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

async function contexto(req: import('express').Request, res: import('express').Response) {
  const vendedorId = typeof req.query.vendedorId === 'string' ? req.query.vendedorId : '';
  const lat = num(req.query.lat);
  const lng = num(req.query.lng);
  if (!vendedorId || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    res.status(400).json({ error: 'INVALIDO', message: 'Faltan el vendedor o la ubicación.' });
    return null;
  }
  if (!(await puedeActuarComoVendedor(req.user!.email, vendedorId))) { vendedorAjeno(res); return null; }
  const [territorios, fuera] = await Promise.all([territoriosDeVendedor(vendedorId), poligonosDeVendedor(vendedorId)]);
  return { vendedorId, centro: [lat, lng] as [number, number], territorios, fuera };
}

leadsRouter.get('/cerca', async (req, res) => {
  const ctx = await contexto(req, res);
  if (!ctx) return;
  const limite = Math.min(MAX_LIMITE, Math.max(1, Math.round(num(req.query.limite)) || 30));
  if (!ctx.territorios.length) return res.json({ items: [], radioM: 0, hayMas: false, sinTerritorio: true });
  // Uno de más para saber si hay más.
  const r = await disponiblesCercanos({ territorios: ctx.territorios, centro: ctx.centro, radioM: RADIO_CERCA_MAX, max: limite + 1, fuera: ctx.fuera });
  const items: LeadCercano[] = r.items.slice(0, limite).map(({ id, lead: l, distanciaM }) => ({
    id, territorioId: l.territorioId, negocioId: l.negocioId, nombre: l.nombre, direccion: l.direccion, giro: l.giro, telefono: l.telefono,
    lat: l.lat!, lng: l.lng!, distanciaM: Math.round(distanciaM),
  }));
  res.json({ items, radioM: Math.round(r.cubiertoM), hayMas: r.items.length > limite, sinTerritorio: false });
});

// Puntos alrededor del centro del mapa: [lat, lng] e ids, en el mismo orden.
leadsRouter.get('/area', async (req, res) => {
  const ctx = await contexto(req, res);
  if (!ctx) return;
  const radioM = Math.min(RADIO_AREA_MAX, Math.max(200, Math.round(num(req.query.radio)) || 2000));
  if (!ctx.territorios.length) return res.json({ puntos: [], ids: [], recortado: false, radioM, sinTerritorio: true });
  const r = await disponiblesCercanos({ territorios: ctx.territorios, centro: ctx.centro, radioM, max: MAX_PUNTOS_AREA, fuera: ctx.fuera, soloUbicacion: true });
  // Hasta dónde está completo (van del más cercano al más lejano): la app no
  // vuelve a pedir lo que ya cubrió.
  res.json({
    puntos: r.items.map((i) => [redondear(i.lead.lat!), redondear(i.lead.lng!)]), ids: r.items.map((i) => i.id),
    recortado: r.cubiertoM < radioM, radioM: Math.floor(r.cubiertoM), sinTerritorio: false,
  });
});

// Disponibles por celda de todos sus territorios: [lat, lng, cuántos] del
// centro de cada celda.
leadsRouter.get('/resumen', async (req, res) => {
  const vendedorId = typeof req.query.vendedorId === 'string' ? req.query.vendedorId : '';
  if (!vendedorId || !(await puedeActuarComoVendedor(req.user!.email, vendedorId))) return vendedorAjeno(res);
  const territorios = await territoriosDeVendedor(vendedorId);
  if (!territorios.length) return res.json({ celdas: [], total: 0, sinTerritorio: true });
  const porCelda = new Map<string, number>();
  for (const r of await Promise.all(territorios.map(resumenDe))) {
    for (const [k, n] of Object.entries(r)) if (n > 0) porCelda.set(k, (porCelda.get(k) ?? 0) + n);
  }
  const celdas: [number, number, number][] = [];
  let total = 0;
  for (const [k, n] of porCelda) {
    const c = centroCelda(k.slice(2));
    celdas.push([Math.round(c.lat * 1e5) / 1e5, Math.round(c.lng * 1e5) / 1e5, n]);
    total += n;
  }
  res.json({ celdas, total, sinTerritorio: false });
});

// Un prospecto de sus territorios (al tocarlo en el mapa).
leadsRouter.get('/:id', async (req, res) => {
  const vendedorId = typeof req.query.vendedorId === 'string' ? req.query.vendedorId : '';
  if (!vendedorId || !(await puedeActuarComoVendedor(req.user!.email, vendedorId))) return vendedorAjeno(res);
  const d = await db.collection(COL_LEADS).doc(req.params.id).get();
  const territorios = await territoriosDeVendedor(vendedorId);
  if (!d.exists || !territorios.includes(d.get('territorioId'))) return res.status(404).json({ error: 'NOT_FOUND', message: 'Ese negocio ya no está en tu lista.' });
  const l = d.data() as LeadDoc;
  res.json({ id: d.id, territorioId: l.territorioId, negocioId: l.negocioId, nombre: l.nombre, direccion: l.direccion, giro: l.giro, telefono: l.telefono, lat: l.lat, lng: l.lng, estado: l.estado });
});
