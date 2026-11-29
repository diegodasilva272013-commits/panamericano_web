// Boletería: cálculos puros (sin pantalla) para poder probarlos.
// Qué salidas se venden desde una boletería, qué asientos están libres en un tramo y cuáles conviene proponer.

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\*$/, "").trim();
export const samePlace = (a, b) => norm(a) === norm(b);
export const short = (n) => ({ "San Salvador de Jujuy": "Jujuy" }[n] || String(n || "").replace(/\*$/, ""));
export const stopsOf = (r) => [r.from, ...(r.stops || [])];

// ¿Esa salida corre ese día? ("mar · jue · vie", "domingos", "lunes a viernes"...). Sin aclaración: todos los días.
const DOW = ["dom", "lun", "mar", "mie", "jue", "vie", "sab"];
export function runsOn(txt, iso) {
  if (!txt) return true;
  const d = new Date(iso + "T12:00:00Z").getUTCDay(), t = norm(txt);
  if (/lunes a viernes/.test(t)) return d >= 1 && d <= 5;
  if (/fines de semana|sabados y domingos/.test(t)) return d === 0 || d === 6;
  const named = DOW.filter((k) => new RegExp(`\\b${k}`).test(t));
  return named.length ? named.includes(DOW[d]) : true;
}

// Salidas que suben pasajeros en esta boletería ese día. `idx` es la parada donde sube (0 = origen del servicio).
export function departures(routes, boleteria, iso) {
  const out = [];
  for (const r of routes || []) {
    const st = stopsOf(r), idx = st.findIndex((s, i) => i < st.length - 1 && samePlace(s, boleteria));
    if (idx < 0) continue;
    for (const t of r.times || []) {
      if (r.days?.[t] && !runsOn(r.days[t], iso)) continue;
      out.push({ key: `${r.id}|${iso}|${t}`, route: r, routeId: r.id, date: iso, time: t, idx, stops: st, dests: st.slice(idx + 1).map((name, k) => ({ name, idx: idx + 1 + k })) });
    }
  }
  return out.sort((a, b) => a.time.localeCompare(b.time) || a.route.to.localeCompare(b.route.to));
}

// Minutos de Jujuy desde medianoche, y la hora en que ya no conviene mostrar una salida de hoy.
export const minutes = (hm) => { const [h, m] = String(hm).split(":").map(Number); return h * 60 + m; };
export const departed = (dep, nowMin) => nowMin > minutes(dep.time) + (dep.idx === 0 ? 15 : 8 * 60);

// Asientos del coche en orden de la grilla (fila por fila), sin pasillos.
export const seatList = (bus) => (bus?.rows || []).flat().filter((s) => s != null && String(s).trim() !== "").map(String);
export function busFor(route, buses) {
  const list = buses?.length ? buses : [];
  return list.find((b) => b.id === route.busId) || list[0] || null;
}

// Un asiento está libre en el tramo [a, b) si ninguna venta lo ocupa en un tramo que se cruza.
export const freeIn = (taken, seat, a, b) => !(taken || []).some((t) => String(t.seat) === String(seat) && t.from < b && a < t.to);
export const freeSeats = (bus, taken, a, b) => seatList(bus).filter((s) => freeIn(taken, s, a, b));

// Asientos que conviene proponer: juntos (misma fila y mismo lado del pasillo) y lo más adelante posible.
export function bestSeats(bus, taken, a, b, n) {
  if (n < 1) return [];
  const rows = bus?.rows || [];
  const groups = [];
  rows.forEach((row) => {
    let cur = [];
    row.forEach((s) => { if (s == null || String(s).trim() === "") { if (cur.length) groups.push(cur); cur = []; } else cur.push(String(s)); });
    if (cur.length) groups.push(cur);
  });
  const free = (s) => freeIn(taken, s, a, b);
  // 1) un grupo (par de asientos) con lugar para todos
  for (const g of groups) { const f = g.filter(free); if (f.length >= n) return f.slice(0, n); }
  // 2) si no entran juntos, grupos consecutivos llenándose de adelante hacia atrás
  const out = [];
  for (const g of groups) for (const s of g) { if (out.length < n && free(s)) out.push(s); }
  return out.length === n ? out : [];
}

// Precio de un tramo con las tarifas del panel (precio acumulado desde el origen); null si falta.
export function fareOf(route, a, b) {
  const st = stopsOf(route), f = route.fares || {};
  const pa = a === 0 ? 0 : Number(f[st[a]]), pb = Number(f[st[b]]);
  return Number.isFinite(pa) && Number.isFinite(pb) && pb > pa ? pb - pa : null;
}

export const money = (n) => "$ " + Math.round(Number(n) || 0).toLocaleString("es-AR");
export const docPretty = (d) => { const x = String(d || "").replace(/\D/g, ""); return x.length >= 7 && x.length <= 8 ? Number(x).toLocaleString("es-AR") : String(d || ""); };
