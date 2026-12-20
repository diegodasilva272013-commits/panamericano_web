// Boletería: cálculos puros (sin pantalla) para poder probarlos.
// Qué salidas se venden desde una boletería, qué asientos están libres en un tramo y cuáles conviene proponer.

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\*$/, "").trim();
export const samePlace = (a, b) => norm(a) === norm(b);
export const short = (n) => ({ "San Salvador de Jujuy": "Jujuy" }[n] || String(n || "").replace(/\*$/, ""));
export const stopsOf = (r) => [r.from, ...(r.stops || [])];
// Paradas ANTES del origen (route.pre, por ejemplo Perico antes de San Salvador de Jujuy): índices negativos.
// -1 es la anterior al origen. Así un coche que viene de Perico es la MISMA salida (mismo viaje e inventario).
export const preOf = (r) => r?.pre || [];
export const placeOf = (r, i) => (i >= 0 ? stopsOf(r)[i] : preOf(r)[preOf(r).length + i]);
export const lastIdx = (r) => (r?.stops || []).length;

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
export const hhmm = (m) => { const x = ((Math.round(m) % 1440) + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; };
const addDaysIso = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// Minutos desde que sale del origen hasta la parada i, PARA ESA SALIDA. Fuente, en este orden:
//  1) "Horario de paso por salida" del panel (route.passes[salida][parada] = "HH:MM", o "no" si el coche no entra ahí);
//  2) los minutos generales de la parada (route.minutes[parada]).
// Devuelve un número, "no" (el coche de esa salida no entra en esa parada) o null (todavía no cargado: nunca se inventa).
const isNo = (v) => ["", "no", "x", "no entra"].includes(String(v ?? "").trim().toLowerCase());
const CLOCK = /^(\d{1,2}):(\d{2})$/;
export function passMin(route, originTime, i) {
  if (i === 0) return 0;
  if (i < 0) {
    // parada anterior al origen: hace falta la hora de paso de ESA salida; si la hora es mayor que la del origen, es del día anterior
    const m = CLOCK.exec(String(route.passes?.[originTime]?.[placeOf(route, i)] ?? "").trim());
    if (!m) return "no";
    let d = +m[1] * 60 + +m[2] - minutes(originTime); if (d > 0) d -= 1440;
    return d;
  }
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
  return { date: addDaysIso(originIso, Math.floor(abs / 1440)), time: hhmm(abs), min: ((abs % 1440) + 1440) % 1440 };
}

// ¿Se ofrece ese tramo de esa salida? Mismas reglas que la base (bol_offer_error): salidas retiradas nunca; con
// booking.directOnly, solo salidas marcadas como directas y solo los tramos con tarifa en la planilla (o, sin planilla,
// de terminal a terminal). Devuelve null o el motivo.
export function offerError(route, time, a, b, cfg = {}) {
  if ((route.retired || []).includes(time)) return `La salida de las ${time} fue retirada de la oferta.`;
  if (a < 0 && passMin(route, time, a) === "no") return `El coche de las ${time} no sale de ${placeOf(route, a)}.`;
  if (cfg.directOnly) {
    if (!(route.direct || []).includes(time)) return `Por ahora solo se venden servicios directos y el de las ${time} no lo es.`;
    // con la planilla de tarifas cargada, se venden los tramos que tienen tarifa; sin ella, solo de terminal a terminal
    if (hasPairFares(route)) { if (pairFare(route, a, b) == null) return `Por ahora solo se venden los tramos de la planilla de servicios directos y ${placeOf(route, a)} → ${placeOf(route, b)} no está.`; }
    else if (a > 0 || b !== lastIdx(route)) return "Por ahora solo se venden pasajes de terminal a terminal, sin tramos intermedios.";
  }
  return null;
}

// Salidas que suben pasajeros en esta boletería ese día, en los dos sentidos de cada servicio.
// Un coche que sale de noche puede pasar por la parada después de medianoche: por eso se miran también las salidas del día anterior.
// `date` y `time` son los del origen (así se guarda la venta); `board` es cuándo pasa por esta boletería.
export function departures(routes, boleteria, iso, cfg = {}) {
  const out = [];
  for (const r of routes || []) {
    const st = stopsOf(r), pre = preOf(r);
    // índice de esta boletería en el servicio: una parada anterior al origen (negativo), el origen o una parada intermedia
    const pi = pre.findIndex((s) => samePlace(s, boleteria));
    const idx = pi >= 0 ? pi - pre.length : st.findIndex((s, i) => i < st.length - 1 && samePlace(s, boleteria));
    if (pi < 0 && idx < 0) continue;
    // un coche que sale de noche pasa por la parada al día siguiente, y uno que viene de antes del origen pasa el día anterior
    for (const od of [addDaysIso(iso, -1), iso, addDaysIso(iso, 1)]) {
      for (const t of r.times || []) {
        if (r.days?.[t] && !runsOn(r.days[t], od)) continue;
        if (!enters(r, t, idx)) continue; // ese coche no entra en esta parada (por ejemplo "NO ENTRA" en el horario de la empresa)
        const board = passAt(r, od, t, idx);
        if (board ? board.date !== iso : od !== iso) continue; // sin horario de paso cargado: se muestra el día que sale del origen
        const dests = st.slice(Math.max(idx + 1, 1)).map((name, k) => { const di = Math.max(idx + 1, 1) + k; return { name, idx: di, arrive: passAt(r, od, t, di) }; })
          .filter((d) => enters(r, t, d.idx) && !offerError(r, t, idx, d.idx, cfg));
        if (!dests.length) continue;
        out.push({ key: `${r.id}|${od}|${t}`, route: r, routeId: r.id, date: od, time: t, idx, stops: st, board, dests, sortMin: board ? board.min : minutes(t),
          direct: (r.direct || []).includes(t) });
      }
    }
  }
  return out.sort((a, b) => a.sortMin - b.sortMin || String(a.route.to).localeCompare(String(b.route.to)));
}

// Localidades donde se sube a algún servicio (paradas antes del origen, el origen y las paradas intermedias; no la última).
// Para una ventanilla que vende pasajes de todas las localidades (bol_windows.sells_all): elige dónde sube el pasajero.
// La propia boletería va primero; el resto en el orden en que aparecen en los servicios.
export function boardingPlaces(routes, own = "") {
  const out = [];
  const add = (p) => { if (p && !out.some((x) => samePlace(x, p))) out.push(p); };
  add(own);
  for (const r of routes || []) { preOf(r).forEach(add); stopsOf(r).slice(0, -1).forEach(add); }
  return out;
}

// Ya pasó por la boletería: 15 minutos después de su horario de paso (o de la salida, si sale de acá).
// Sin horario de paso cargado, se muestra hasta 8 horas después de la salida del origen.
export const departed = (dep, nowMin) => (dep.board ? nowMin > dep.board.min + 15 : nowMin > minutes(dep.time) + 8 * 60);

// Para vender se compara el embarque real, no el día en que salió de la terminal de origen.
export function saleTimeClosed(dep, today, nowMin) {
  const day = dep.board?.date ?? dep.date;
  return day < today || (day === today && (dep.board ? nowMin >= dep.board.min : departed(dep, nowMin)));
}

// Horas de un boleto (sube / llega), a partir de lo publicado en el panel.
export function ticketTimes(route, originIso, originTime, fromName, toName) {
  if (!route) return {};
  const st = stopsOf(route), pre = preOf(route), pi = pre.findIndex((x) => samePlace(x, fromName));
  const a = pi >= 0 ? pi - pre.length : st.findIndex((x) => samePlace(x, fromName)), b = st.findIndex((x, i) => i > Math.max(a, 0) && samePlace(x, toName));
  const ok = pi >= 0 || a >= 0;
  // sale de su terminal (origen del servicio, o una parada anterior al origen de donde arranca ese coche)
  return { origin: a <= 0 && ok, board: ok ? passAt(route, originIso, originTime, a) : null, arrive: b >= 0 ? passAt(route, originIso, originTime, b) : null };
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

// Tarifa publicada de un tramo (subida → bajada) en route.pairFares; null si no está.
export function pairFare(route, a, b) {
  const v = Number(route?.pairFares?.[placeOf(route, a)]?.[placeOf(route, b)]);
  return Number.isFinite(v) && v > 0 ? v : null;
}
const hasPairFares = (route) => !!route?.pairFares && typeof route.pairFares === "object" && Object.keys(route.pairFares).length > 0;

// Precio de un tramo con las tarifas del panel: la del tramo (pairFares) y, si no está, el precio acumulado desde el origen.
// Mismas reglas que la base (bol_fare). null si falta.
export function fareOf(route, a, b) {
  const p = pairFare(route, a, b);
  if (p != null || a < 0) return p;
  const st = stopsOf(route), f = route.fares || {};
  const pa = a === 0 ? 0 : Number(f[st[a]]), pb = Number(f[st[b]]);
  return Number.isFinite(pa) && Number.isFinite(pb) && pb > pa ? pb - pa : null;
}

export const money = (n) => "$ " + Math.round(Number(n) || 0).toLocaleString("es-AR");
export const docPretty = (d) => { const x = String(d || "").replace(/\D/g, ""); return x.length >= 7 && x.length <= 8 ? Number(x).toLocaleString("es-AR") : String(d || ""); };

// Mapa de asientos de una salida tal como lo manda la base (bol_trip_state → map): pisos con filas, posiciones
// (ventanilla/pasillo) y estado: 'asignado' (coche del catálogo), 'provisorio' (plano general del servicio) o 'pendiente'.
export const mapSeats = (map) => (map?.seats || []).map(String);
export const mapFloors = (map) => (map?.floors || []).filter((f) => (f.rows || []).length);
// Posición de un asiento: la del catálogo; en un plano provisorio se deduce de la grilla (borde = ventanilla, junto al pasillo = pasillo).
export function seatPos(map, seat) {
  if (map?.pos?.[seat]) return map.pos[seat];
  for (const f of mapFloors(map)) for (const row of f.rows) {
    const i = row.findIndex((s) => String(s) === String(seat));
    if (i < 0) continue;
    return i === 0 || i === row.length - 1 || row[i - 1] == null && row[i + 1] == null ? "ventanilla" : "pasillo";
  }
  return null;
}
// Estado de un asiento en el tramo [a, b): libre, o el de la operación que lo ocupa (vendido, reservado, bloqueado, contingencia).
export function seatState(taken, seat, a, b) {
  const t = (taken || []).find((x) => String(x.seat) === String(seat) && x.from < b && a < x.to);
  return t ? (t.kind || "vendido") : "libre";
}
export const freeInMap = (map, taken, a, b) => mapSeats(map).filter((s) => freeIn(taken, s, a, b));
// Propone asientos juntos con el mapa de la base (filas de cada piso).
export const bestSeatsMap = (map, taken, a, b, n) => bestSeats({ rows: mapFloors(map).flatMap((f) => f.rows) }, taken, a, b, n);
