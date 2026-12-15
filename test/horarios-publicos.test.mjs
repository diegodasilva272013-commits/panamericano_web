import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_CONTENT } from "../src/content/defaults.js";
import { setContent } from "../src/scripts/data.js";
import { initSchedule, publicDepartures, setRoute } from "../src/scripts/schedule.js";

const plan = JSON.parse(readFileSync(new URL("../supabase/cotejo-2026-12-14-horarios-directos.sql", import.meta.url), "utf8").split("$json$")[1]);
const routes = DEFAULT_CONTENT.routes.map((route) => {
  const p = plan[route.id];
  if (!p) return { ...route, direct: [], retired: route.times };
  return { ...route, ...p, times: [...new Set([...route.times, ...p.direct])], retired: route.times.filter((t) => !p.direct.includes(t)), stops: [...route.stops, ...p.addStops],
    passes: Object.fromEntries(p.direct.map((t) => [t, { ...Object.fromEntries(p.noEntra.map((s) => [s, "no"])), ...p.passes[t] }])) };
});
const seed = (r = routes) => setContent({ routes: r, booking: { directOnly: true } });
const J = "San Salvador de Jujuy";
const times = (from, to) => publicDepartures(from).filter((r) => r.destinations.includes(to)).map((r) => r.time).sort();

let nodes, listeners, onBook, frozen;
const RealDate = Date;
before(() => {
  nodes = new Map();
  listeners = {};
  globalThis.document = {
    querySelector(id) { if (!nodes.has(id)) nodes.set(id, { addEventListener(type, f) { listeners[id + ":" + type] = f; } }); return nodes.get(id); },
    addEventListener(type, f) { listeners[type] = f; },
  };
  frozen = "2026-12-15T13:10:00Z";
  globalThis.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [frozen])); } };
  const interval = globalThis.setInterval;
  try { globalThis.setInterval = () => {}; seed(); initSchedule({ onBook: (data) => { onBook = data; } }); }
  finally { globalThis.setInterval = interval; }
});
after(() => { globalThis.Date = RealDate; delete globalThis.document; setContent(null); });

test("Tilcara anuncia las horas de paso en ambos sentidos, sin reponer servicios retirados", () => {
  seed();
  assert.deepEqual(times("Tilcara", "La Quiaca"), ["01:45", "03:45", "10:55", "14:35", "16:30", "21:30"]);
  assert.deepEqual(times("Tilcara", J), ["11:45", "16:15", "17:00", "19:00"]);
  assert.equal(publicDepartures("Tilcara").every((r) => !r.bookable), true);
  assert.deepEqual(times("Tilcara", "Iruya"), []);
});
test("Perico conserva las horas publicadas y el día real de embarque", () => {
  seed();
  assert.deepEqual(times("Perico", "La Quiaca"), ["00:15", "23:15"]);
  assert.deepEqual(times("Perico", J), []);
  assert.equal(publicDepartures("Perico").find((r) => r.time === "23:15").offset, -1);
});
test("un horario oculto, una hora inválida y una parada sin datos no aparecen", () => {
  seed(routes.map((r) => r.id !== "jj-lq" ? r : { ...r, hide: ["00:15"], passes: { ...r.passes, "09:30": { ...r.passes["09:30"], Tilcara: "25:01" } } }));
  assert.deepEqual(times("Perico", "La Quiaca"), ["00:15"]);
  assert.equal(times("Tilcara", "La Quiaca").includes("10:55"), false);
  assert.deepEqual(publicDepartures("Purmamarca"), []);
});
test("el selector y ambos cuadros muestran Perico sin botón de reserva", () => {
  seed();
  listeners["#s-origins:click"]({ target: { closest: () => ({ dataset: { o: "Perico" } }) } });
  assert.match(nodes.get("#s-origins").innerHTML, /aria-pressed="true" data-o="Perico"/);
  assert.match(nodes.get("#s-grid").innerHTML, /00:15/);
  assert.match(nodes.get("#s-grid").innerHTML, /23:15/);
  assert.doesNotMatch(nodes.get("#s-grid").innerHTML, /data-book/);
  assert.match(nodes.get("#board-rows").innerHTML, /La Quiaca/);
  assert.doesNotMatch(nodes.get("#board-rows").innerHTML, /data-book/);
});
test("la salida del martes a las 00:15 figura desde Perico el lunes y no el martes", () => {
  seed(routes.map((r) => r.id !== "jj-lq" ? r : { ...r, days: { "00:15": "mar", "02:15": "mar" } }));
  frozen = "2026-12-15T02:00:00Z"; // lunes 23:00 en Jujuy
  setRoute("Perico", "La Quiaca");
  assert.match(nodes.get("#s-grid").innerHTML, /23:15/);
  assert.doesNotMatch(nodes.get("#s-grid").innerHTML, /00:15/);
  frozen = "2026-12-15T13:10:00Z";
  setRoute("Perico", "La Quiaca");
  assert.match(nodes.get("#s-grid").innerHTML, /00:15/);
  assert.doesNotMatch(nodes.get("#s-grid").innerHTML, /23:15/);
});
test("La Quiaca mantiene la reserva existente y pasa la fecha seleccionada", () => {
  seed();
  setRoute("La Quiaca", J);
  assert.match(nodes.get("#s-grid").innerHTML, /data-book="14:15" data-date="2026-12-15"/);
  const button = { dataset: { book: "14:15", date: "2026-12-15" }, closest: () => true, classList: { contains: () => false } };
  listeners.click({ target: { closest: () => button } });
  assert.deepEqual(onBook, { origin: "La Quiaca", dest: J, time: "14:15", date: "2026-12-15" });
});
