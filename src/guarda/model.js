// A bordo (guarda): cálculos puros, sin pantalla, para poder probarlos.
// Qué viajes están en curso ahora, por qué parada va el coche según el horario publicado y adónde puede bajar alguien que sube.
import { stopsOf, runsOn, passMin, enters, passAt, minutes } from "../boleteria/model.js";

const TZ = "America/Argentina/Jujuy";
export const isoDay = (ms) => new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(ms);
const addDaysIso = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const depMs = (iso, hm) => Date.parse(`${iso}T${hm}:00-03:00`);

// Minutos hasta el final del recorrido de esa salida (horario de paso publicado); sin horario cargado, 8 horas.
export function tripLength(route, time) {
  const st = stopsOf(route);
  for (let i = st.length - 1; i > 0; i--) { const m = passMin(route, time, i); if (typeof m === "number") return m; }
  return 480;
}

// Viajes que el guarda puede estar haciendo ahora: desde 3 horas antes de salir hasta 1 hora después de la llegada prevista.
// Se miran también los que salieron ayer (un coche de la noche llega de madrugada).
export function activeTrips(routes, nowMs) {
  const today = isoDay(nowMs), out = [];
  for (const r of routes || []) {
    if (stopsOf(r).length < 2) continue;
    for (const day of [addDaysIso(today, -1), today]) {
      for (const t of r.times || []) {
        if (r.days?.[t] && !runsOn(r.days[t], day)) continue;
        const dep = depMs(day, t), len = tripLength(r, t), end = dep + len * 60_000;
        if (nowMs < dep - 3 * 3600_000 || nowMs > end + 3600_000) continue;
        out.push({ key: `${r.id}|${day}|${t}`, route: r, routeId: r.id, date: day, time: t, dep, end, state: nowMs < dep ? "por_salir" : nowMs > end ? "llegando" : "en_viaje" });
      }
    }
  }
  return out.sort((a, b) => a.dep - b.dep);
}

// Parada por la que va el coche según el horario publicado: la última por la que ya debería haber pasado (y donde entra).
export function currentStop(trip, nowMs) {
  const st = stopsOf(trip.route);
  let cur = 0;
  for (let i = 1; i < st.length - 1; i++) {
    const m = passMin(trip.route, trip.time, i);
    if (typeof m === "number" && trip.dep + m * 60_000 <= nowMs) cur = i;
  }
  return cur;
}

// Paradas donde ese coche entra (para elegir dónde sube y dónde baja).
export const servedStops = (trip) => stopsOf(trip.route).map((name, idx) => ({ name, idx })).filter((s) => s.idx === 0 || enters(trip.route, trip.time, s.idx));
export const destsFrom = (trip, from) => servedStops(trip).filter((s) => s.idx > from).map((s) => ({ ...s, arrive: passAt(trip.route, trip.date, trip.time, s.idx) }));
export const passTime = (trip, idx) => passAt(trip.route, trip.date, trip.time, idx)?.time || (idx === 0 ? trip.time : null);

// Pasajeros agrupados por parada donde suben, en el orden del recorrido.
export function byStop(trip, passengers) {
  const st = stopsOf(trip.route), groups = new Map();
  for (const p of passengers || []) { const g = groups.get(p.from) || []; g.push(p); groups.set(p.from, g); }
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([idx, list]) => ({ idx, name: st[idx] || list[0]?.from_name, list, boarded: list.filter((p) => p.boarded_at).length }));
}

export const sourceLabel = (p) => (p.source === "web" ? "Web" : p.source === "externo" ? `Cupo ${p.channel || ""}`.trim() : p.source === "bloqueo" ? "Bloqueado en boletería (sin pasajero)" : p.source === "contingencia" ? "Apartado para venta sin internet" : p.source === "admin" ? "Administración" : p.channel === "A bordo" ? "A bordo" : `Boletería ${p.channel || ""}`.trim());
export { minutes };
