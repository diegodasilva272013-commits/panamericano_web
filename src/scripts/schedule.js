import { ROUTES, ORIGINS, BOOKING, short, TZ, esc, shown, forSale, serves, sellsTo, runsOn, periEnds, continuesToPerico, publicTerminus } from "./data.js";

import { cityCopy } from "./place-label.js";

const $ = (s) => document.querySelector(s);
const localClock = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const parts = (now = new Date()) => {
  const p = Object.fromEntries(localClock.formatToParts(now).map(({ type, value }) => [type, value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
};
export const nowInJujuy = () => parts().min;

const clockTime = (t) => /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(String(t ?? "").trim()) ? String(t).trim().padStart(5, "0") : null;
const toMin = (t) => { const [h, m] = t.split(":"); return +h * 60 + +m; };
const fmtClock = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const fmtEta = (d) => (d <= 0 ? "ahora" : d < 60 ? `${d} min` : `${Math.floor(d / 60)} h${d % 60 ? ` ${d % 60} min` : ""}`);
const shiftDay = (date, delta) => new Date(Date.parse(date + "T00:00:00Z") + delta * 86400000).toISOString().slice(0, 10);
const slotLabel = (x) => !x.bookable ? "Consultar en boletería" : x.days || (x.peri ? (x.peri.kind === "viene" ? `viene de Perico ${x.peri.time}` : `sigue a Perico ${x.peri.time}`) : (x.service === "Ruta 9" ? "" : x.service));

// Solo para el cuadro informativo. No se duplican viajes en la base ni se cambia el buscador de reservas.
export function publicDepartures(origin) {
  return sameCoachOnce(ROUTES.flatMap((r) => {
    const pre = r.pre || [];
    const stops = r.stops || [];
    const places = [...pre, r.from, ...stops];
    const start = places.indexOf(r.from);
    const from = places.indexOf(origin);
    if (from < 0 || from === places.length - 1) return [];
    return (r.times || []).flatMap((baseTime) => {
      if (!shown(r, baseTime)) return [];
      // se ve toda salida publicada; solo las que están a la venta (con «solo directos», las directas) llevan «Reservar»
      const sale = forSale(r, baseTime);
      const startTime = clockTime(baseTime);
      if (!startTime) return [];
      // Un coche se puede anunciar desde una parada solo si tiene hora de paso explícita y válida.
      const time = from === start ? startTime : clockTime(r.passes?.[baseTime]?.[origin]);
      if (!time) return [];
      // Los coches que salen de una parada anterior pueden pertenecer al servicio del día siguiente.
      // En paradas posteriores conservamos el salto a medianoche del recorrido, no solo de la primera hora.
      let offset = 0;
      if (from < start && toMin(time) > toMin(startTime)) offset = -1;
      if (from > start) {
        let prev = toMin(startTime);
        for (const stop of places.slice(start + 1, from + 1)) {
          const pass = clockTime(r.passes?.[baseTime]?.[stop]);
          if (!pass) continue;
          const minute = toMin(pass);
          if (minute < prev) offset++;
          prev = minute;
        }
      }
      const continuation = continuesToPerico(r, baseTime);
      const laQuiacaReturn = r.from === "La Quiaca" && stops.includes("San Salvador de Jujuy");
      const stopsAhead = places.slice(from + 1).filter((stop) =>
        serves(r, baseTime, stop) && !(stop === "Perico" && laQuiacaReturn && !continuation));
      // Datos anteriores guardaban Perico solo como hora de paso, no en la lista reservable.
      if (continuation && origin !== "Perico" && !stopsAhead.includes("Perico")) stopsAhead.push("Perico");
      const destinations = stopsAhead.filter((stop) => {
        if (!sale) return true;
        if (from === start) return (stop === "Perico" && continuation) || (stop === "San Salvador de Jujuy" && laQuiacaReturn) || (stops.includes(stop) && sellsTo(r, stop));
        if (!BOOKING?.directOnly) return true;
        const fare = Number(r.pairFares?.[origin]?.[stop]);
        return Number.isFinite(fare) && fare > 0;
      });
      const bookableDestinations = sale && from === start && r.bookable !== false ? destinations.filter((stop) => stops.includes(stop) && sellsTo(r, stop)) : [];
      return destinations.length ? [{ time, offset, destinations, bookableDestinations, days: r.days?.[baseTime], service: r.service, note: r.note,
        bookable: from === start, sale, via: r.via, to: publicTerminus(r, baseTime), stopsAhead, continuation, peri: from === start ? periEnds(r, baseTime) : null }] : [];
    });
  }));
}

// Un mismo coche puede estar cargado dos veces: como servicio directo que pasa por la localidad y como servicio propio de esa
// localidad (por ejemplo Tilcara → Perico 16:15 y La Quiaca → Perico que pasa por Tilcara a las 16:15). En el cuadro va una sola
// vez: a la misma hora, si el destino de una salida está en el recorrido de otra, queda la que se reserva, la directa o la que
// llega más lejos.
const placeKey = (p) => String(short(p) ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\*$/, "").trim().toLowerCase();
const rank = (x) => [x.bookableDestinations.length ? 1 : 0, x.sale ? 1 : 0, x.stopsAhead.length];
const better = (a, b) => { const ra = rank(a), rb = rank(b); for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] > rb[i]; return null; };
const covers = (k, x) => [...k.stopsAhead, ...k.destinations].map(placeKey).includes(placeKey(x.destinations.at(-1)));
function sameCoachOnce(rows) {
  // se saca x si otra salida k a la misma hora pasa por el destino de x y k es mejor; si empatan, queda la que llega más lejos
  return rows.filter((x, i) => !rows.some((k, j) => j !== i && k.time === x.time && covers(k, x)
    && (better(k, x) ?? (!covers(x, k) || j < i))));
}

const candidateOrigins = () => [...new Set([...ORIGINS, ...ROUTES.flatMap((r) => [...(r.pre || []), ...(r.stops || [])])])];
const scheduleOrigins = () => candidateOrigins().filter((o) => publicDepartures(o).length);
// un mismo lugar escrito de dos formas (San Salvador de Jujuy, S. S. de Jujuy, Jujuy) va una sola vez
const scheduleDestinations = (origin) => publicDepartures(origin).flatMap((row) => row.destinations)
  .filter((d, i, all) => all.findIndex((x) => placeKey(x) === placeKey(d)) === i);
const goesTo = (row, dest) => row.destinations.some((d) => placeKey(d) === placeKey(dest));
const runsOnBoardingDay = (row, date) => runsOn(row.days, shiftDay(date, -row.offset));

export const state = { origin: ORIGINS[0], dest: "Tilcara" };

export function fillSelect(sel, items, value) {
  sel.innerHTML = items.map((i) => `<option value="${esc(i)}">${esc(short(i))}</option>`).join("");
  if (items.includes(value)) sel.value = value;
}

export function setRoute(origin, dest) {
  state.origin = origin;
  const ds = scheduleDestinations(origin);
  state.dest = ds.includes(dest) ? dest : ds[0];
  render(true);
}

/* ---------- Tablero de salidas ---------- */
let prevTimes = [];
function renderBoard(animate) {
  const { min, date } = parts();
  $("#board-clock").textContent = fmtClock(min);

  const rows = [];
  const departures = publicDepartures(state.origin);
  for (let ahead = 0; ahead <= 7 && rows.length < 6; ahead++) {
    const boardingDate = shiftDay(date, ahead);
    const dayRows = departures.filter((x) => runsOnBoardingDay(x, boardingDate))
      .sort((a, b) => a.time.localeCompare(b.time) || Number(b.bookable) - Number(a.bookable));
    for (const row of dayRows) {
      const delta = toMin(row.time) - min + ahead * 1440;
      if (delta < 0) continue;
      const dest = row.destinations.at(-1);
      const to = short(row.bookable && !BOOKING?.directOnly ? row.to : dest);
      const via = row.bookable && !BOOKING?.directOnly && !row.continuation
        ? String(row.via ?? "").split(" · ").map(short).join(" · ")
        : row.stopsAhead.slice(0, row.stopsAhead.indexOf(dest)).map(short).join(" · ");
      rows.push({ ...row, bookable: row.bookableDestinations.includes(dest), boardingDate, delta, ahead, dest, to, via });
    }
  }
  const list = rows.slice(0, 6);

  $("#board-rows").innerHTML = list.map((x, i) => {
    const changed = animate || prevTimes[i] !== x.time;
    const digits = x.time.split("").map((c, k) => `<span class="d${changed ? " flip" : ""}" style="--k:${k + i * 2}">${c}</span>`).join("");
    const open = x.bookable
      ? `<button type="button" data-book="${x.time}" data-dest="${esc(x.dest)}" data-date="${x.boardingDate}" aria-label="Reservar salida de las ${x.time} hacia ${esc(x.to)}"`
      : "<div";
    const eta = x.ahead > 1 ? new Intl.DateTimeFormat("es-AR", { weekday: "long", day: "numeric", timeZone: "UTC" }).format(new Date(shiftDay(date, x.ahead) + "T12:00Z"))
      : (i === 0 && x.delta <= 1 ? "Saliendo" : "En " + fmtEta(x.delta)) + (x.ahead === 1 ? " · mañana" : "");
    return `<li>${open} class="brow${i === 0 ? " is-first" : ""}">
      <span class="brow__time">${digits}</span>
      <span class="brow__to"><b>${esc(x.to)}</b><small>${esc([x.via, x.days].filter(Boolean).join(" · "))}</small></span>
      <span class="brow__eta">${esc(eta)}</span>
      ${x.bookable ? '<span class="brow__go" aria-hidden="true">Reservar</span>' : ""}
    ${x.bookable ? "</button>" : "</div>"}</li>`;
  }).join("") || `<li class="empty">No hay salidas cargadas desde este origen.</li>`;
  prevTimes = list.map((x) => x.time);

  $("#board-note").textContent = [
    list.some((x) => x.to.endsWith("*")) ? "* Algunas salidas continúan hasta La Quiaca: confirmalo en boletería." : "",
    list.some((x) => !x.bookable) ? "Para los tramos sin reserva online, consultá en boletería." : "",
    "Los horarios pueden variar en feriados y Carnaval.",
  ].filter(Boolean).join(" ");
}

/* ---------- Todas las salidas hacia un destino ---------- */
function renderPicker() {
  const { origin, dest } = state;
  $("#s-origins").innerHTML = scheduleOrigins().map((o) => `<button type="button" aria-pressed="${o === origin}" data-o="${esc(o)}">${esc(short(o))}</button>`).join("");
  $("#s-dests").innerHTML = scheduleDestinations(origin).map((d) => `<button type="button" aria-pressed="${d === dest}" data-d="${esc(d)}">${esc(short(d))}</button>`).join("");

  const { date, min: now } = parts();
  const list = publicDepartures(origin)
    .filter((x) => goesTo(x, dest) && runsOnBoardingDay(x, date))
    .sort((a, b) => a.time.localeCompare(b.time) || Number(b.bookable) - Number(a.bookable));
  const next = list.find((x) => toMin(x.time) >= now);
  $("#s-grid").innerHTML = list.map((x) => {
    const classes = `slot${toMin(x.time) < now ? " is-past" : ""}${x === next ? " is-next" : ""}`;
    const bookable = x.bookableDestinations.includes(dest);
    const inside = `<b>${x.time}</b><small>${esc(slotLabel({ ...x, bookable }))}</small>`;
    return bookable
      ? `<button type="button" class="${classes}" data-book="${x.time}" data-date="${date}" aria-label="Reservar salida de las ${x.time}">${inside}</button>`
      : `<div class="${classes}">${inside}</div>`;
  }).join("") || `<p class="empty">No hay servicios cargados para hoy en este tramo.</p>`;
  $("#s-count").textContent = list.length ? `${short(origin)} → ${short(dest)} · ${list.length} ${list.length === 1 ? "salida hoy" : "salidas hoy"}` : "";
  const notes = [...new Set(list.map((x) => x.note))];
  $("#s-note").textContent = cityCopy(notes.join(" "));
}

function render(animate = false) { renderPicker(); renderBoard(animate); }

export function initSchedule({ onBook }) {
  $("#s-origins").addEventListener("click", (e) => { const b = e.target.closest("[data-o]"); if (b) setRoute(b.dataset.o, state.dest); });
  $("#s-dests").addEventListener("click", (e) => { const b = e.target.closest("[data-d]"); if (b) { state.dest = b.dataset.d; renderPicker(); } });
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-book]");
    if (!b || !b.closest("#horarios")) return;
    const fromBoard = b.classList.contains("brow");
    onBook({ origin: state.origin, dest: fromBoard ? b.dataset.dest : state.dest, time: b.dataset.book, date: b.dataset.date });
  });
  const origins = scheduleOrigins();
  setRoute(origins.includes(state.origin) ? state.origin : origins[0], state.dest);
  let day = parts().date;
  setInterval(() => { const nextDay = parts().date; if (nextDay !== day) { day = nextDay; renderPicker(); } renderBoard(false); }, 15000);
}
