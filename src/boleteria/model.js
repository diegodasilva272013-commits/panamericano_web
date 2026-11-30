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

// Horario publicado en el panel: minutos desde la salida del origen hasta cada parada (Horarios → Horario de paso por parada).
// Devuelve null si esa parada todavía no tiene horario cargado: nunca se inventa una hora.
export const minutes = (hm) => { const [h, m] = String(hm).split(":").map(Number); return h * 60 + m; };
export const hhmm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(((m % 60) + 60) % 60).padStart(2, "0")}`;
const addDaysIso = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// Minutos desde que sale del origen hasta la parada i, PARA ESA SALIDA. Fuente, en este orden:
//  1) "Horario de paso por salida" del panel (route.passes[salida][parada] = "HH:MM", o "no" si el coche no entra ahí);
//  2) los minutos generales de la parada (route.minutes[parada]).
// Devuelve un número, "no" (el coche de esa salida no entra en esa parada) o null (todavía no cargado: nunca se inventa).
const isNo = (v) => ["", "no", "x", "no entra"].includes(String(v ?? "").trim().toLowerCase());
const CLOCK = /^(\d{1,2}):(\d{2})$/;
export function passMin(route, originTime, i) {
  if (i === 0) return 0;
  const name = stopsOf(route)[i], p = route.passes?.[originTime];
  if (p && Object.prototype.hasOwnProperty.call(p, name)) {
    const v = p[name];
    if (isNo(v)) return "no";
    const m = CLOCK.exec(String(v).trim());
    if (m) { let d = +m[1] * 60 + +m[2] - minutes(originTime); if (d < 0) d += 1440; return d; }
  }
  const g = route.minutes?.[name];
  return g != null && g !== "" && Number.isFinite(Number(g)) ? Number(g) : null;
}
export const enters = (route, originTime, i) => passMin(route, originTime, i) !== "no";
// Hora y día en que el coche pasa por la parada i, para una salida del origen (fecha y hora). null si no hay horario cargado o no entra.
export function passAt(route, originIso, originTime, i) {
  const off = passMin(route, originTime, i);
  if (off == null || off === "no") return null;
  const abs = minutes(originTime) + off;
  return { date: addDaysIso(originIso, Math.floor(abs / 1440)), time: hhmm(abs % 1440), min: abs % 1440 };
}

// Salidas que suben pasajeros en esta boletería ese día, en los dos sentidos de cada servicio.
// Un coche que sale de noche puede pasar por la parada después de medianoche: por eso se miran también las salidas del día anterior.
// `date` y `time` son los del origen (así se guarda la venta); `board` es cuándo pasa por esta boletería.
export function departures(routes, boleteria, iso) {
  const out = [];
  for (const r of routes || []) {
    const st = stopsOf(r), idx = st.findIndex((s, i) => i < st.length - 1 && samePlace(s, boleteria));
    if (idx < 0) continue;
    for (const od of [addDaysIso(iso, -1), iso]) {
      for (const t of r.times || []) {
        if (r.days?.[t] && !runsOn(r.days[t], od)) continue;
        if (!enters(r, t, idx)) continue; // ese coche no entra en esta parada (por ejemplo "NO ENTRA" en el horario de la empresa)
        const board = passAt(r, od, t, idx);
        if (board ? board.date !== iso : od !== iso) continue; // sin horario de paso cargado: se muestra el día que sale del origen
        const dests = st.slice(idx + 1).map((name, k) => ({ name, idx: idx + 1 + k, arrive: passAt(r, od, t, idx + 1 + k) })).filter((d) => enters(r, t, d.idx));
        if (!dests.length) continue;
        out.push({ key: `${r.id}|${od}|${t}`, route: r, routeId: r.id, date: od, time: t, idx, stops: st, board, dests, sortMin: board ? board.min : minutes(t) });
      }
    }
  }
  return out.sort((a, b) => a.sortMin - b.sortMin || String(a.route.to).localeCompare(String(b.route.to)));
}

// Ya pasó por la boletería: 15 minutos después de su horario de paso (o de la salida, si sale de acá).
// Sin horario de paso cargado, se muestra hasta 8 horas después de la salida del origen.
export const departed = (dep, nowMin) => (dep.board ? nowMin > dep.board.min + 15 : nowMin > minutes(dep.time) + 8 * 60);

// Horas de un boleto (sube / llega), a partir de lo publicado en el panel.
export function ticketTimes(route, originIso, originTime, fromName, toName) {
  if (!route) return {};
  const st = stopsOf(route), a = st.findIndex((x) => samePlace(x, fromName)), b = st.findIndex((x, i) => i > a && samePlace(x, toName));
  return { origin: a === 0, board: a >= 0 ? passAt(route, originIso, originTime, a) : null, arrive: b >= 0 ? passAt(route, originIso, originTime, b) : null };
}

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
