import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { DEFAULT_CONTENT } from "../src/content/defaults.js";
import { short, setContent } from "../src/scripts/data.js";
import { cityCopy } from "../src/scripts/place-label.js";
import { initSchedule, publicDepartures, setRoute } from "../src/scripts/schedule.js";

const plan = JSON.parse(readFileSync(new URL("../supabase/cotejo-2026-12-14-horarios-directos.sql", import.meta.url), "utf8").split("$json$")[1]);
const correctedSql = readFileSync(new URL("../supabase/actualizar-2026-12-15d-perico-0115.sql", import.meta.url), "utf8");
const routes = DEFAULT_CONTENT.routes.map((route) => {
  const p = plan[route.id];
  if (!p) return { ...route, direct: [], retired: route.times };
  return { ...route, ...p, times: [...new Set([...route.times, ...p.direct])], retired: route.times.filter((t) => !p.direct.includes(t)), stops: [...route.stops, ...p.addStops],
    passes: Object.fromEntries(p.direct.map((t) => [t, { ...Object.fromEntries(p.noEntra.map((s) => [s, "no"])), ...p.passes[t] }])) };
});
const corrected = structuredClone(routes);
corrected.find((r) => r.id === "jj-lq").passes["02:15"].Perico = "01:15";
const seed = (r = corrected) => setContent({ routes: r, booking: { directOnly: true } });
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
    createElement: () => ({ setAttribute() {} }),
    body: { append() {} },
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
  assert.deepEqual(times("Perico", "La Quiaca"), ["01:15", "23:15"]);
  assert.deepEqual(times("Perico", J), []);
  assert.equal(publicDepartures("Perico").find((r) => r.time === "23:15").offset, -1);
});
test("un horario oculto, una hora inválida y una parada sin datos no aparecen", () => {
  seed(corrected.map((r) => r.id !== "jj-lq" ? r : { ...r, hide: ["00:15"], passes: { ...r.passes, "09:30": { ...r.passes["09:30"], Tilcara: "25:01" } } }));
  assert.deepEqual(times("Perico", "La Quiaca"), ["01:15"]);
  assert.equal(times("Tilcara", "La Quiaca").includes("10:55"), false);
  assert.deepEqual(publicDepartures("Purmamarca"), []);
});
test("el selector y ambos cuadros muestran Perico sin botón de reserva", () => {
  seed();
  listeners["#s-origins:click"]({ target: { closest: () => ({ dataset: { o: "Perico" } }) } });
  assert.match(nodes.get("#s-origins").innerHTML, /aria-pressed="true" data-o="Perico"/);
  assert.match(nodes.get("#s-grid").innerHTML, /01:15/);
  assert.match(nodes.get("#s-grid").innerHTML, /23:15/);
  assert.doesNotMatch(nodes.get("#s-grid").innerHTML, /data-book/);
  assert.match(nodes.get("#board-rows").innerHTML, /La Quiaca/);
  assert.doesNotMatch(nodes.get("#board-rows").innerHTML, /data-book/);
});
test("la salida del martes a las 00:15 figura desde Perico el lunes y no el martes", () => {
  seed(corrected.map((r) => r.id !== "jj-lq" ? r : { ...r, days: { "00:15": "mar", "02:15": "mar" } }));
  frozen = "2026-12-15T02:00:00Z"; // lunes 23:00 en Jujuy
  setRoute("Perico", "La Quiaca");
  assert.match(nodes.get("#s-grid").innerHTML, /23:15/);
  assert.doesNotMatch(nodes.get("#s-grid").innerHTML, /01:15/);
  frozen = "2026-12-15T13:10:00Z";
  setRoute("Perico", "La Quiaca");
  assert.match(nodes.get("#s-grid").innerHTML, /01:15/);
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

test("la corrección SQL solo cambia Perico del viaje 02:15 y se puede repetir", async () => {
  const db = new PGlite();
  try {
    // Producción usa un identificador propio para la ida y conserva una ruta de Perico aparte.
    const liveShape = (data) => [
      ...structuredClone(data).map((r) => r.id === "jj-lq" ? { ...r, id: "rppfdx" } : r),
      { id: "raccmq", from: "Perico", to: "La Quiaca", times: ["01:15", "23:15"], stops: ["La Quiaca"] },
    ];
    const original = { routes: liveShape(routes), booking: { directOnly: true }, example: { unchanged: true } };
    await db.exec("create table public.site_content (id text primary key, data jsonb not null)");
    await db.query("insert into public.site_content values ('main', $1::jsonb)", [JSON.stringify(original)]);
    await db.exec(correctedSql);
    await db.exec(correctedSql);
    assert.deepEqual((await db.query("select data from public.site_content where id = 'main'")).rows[0].data,
      { ...original, routes: liveShape(corrected) });
    const different = structuredClone(original);
    different.routes.find((r) => r.id === "rppfdx").passes["02:15"].Perico = "01:05";
    await db.query("update public.site_content set data = $1::jsonb where id = 'main'", [JSON.stringify(different)]);
    await assert.rejects(db.exec(correctedSql), /hora actual no coincide/);
    await db.exec("rollback");
    assert.deepEqual((await db.query("select data from public.site_content where id = 'main'")).rows[0].data, different);
  } finally { await db.close(); }
});

test("La Quiaca anuncia destino final por salida y S.S. DE JUJUY como escala o cabecera", () => {
  frozen = "2026-12-15T14:08:00Z";
  seed();
  setRoute("La Quiaca", "Perico");
  const html = nodes.get("#board-rows").innerHTML;
  for (const time of ["13:20", "14:15", "16:00"]) {
    const row = html.split("</li>").find((li) => li.includes(`data-book="${time}"`));
    assert.match(row, /data-dest="Perico"/);
    assert.match(row, /<b>Perico<\/b>/);
    assert.match(row, /S\.S\. DE JUJUY/);
  }
  for (const time of ["03:00", "09:20"]) {
    const row = html.split("</li>").find((li) => li.includes(`data-book="${time}"`));
    assert.match(row, /<b>S\.S\. DE JUJUY<\/b>/);
    assert.doesNotMatch(row, /Perico/);
  }
  const grid = nodes.get("#s-grid").innerHTML;
  assert.deepEqual([...grid.matchAll(/data-book="([^"]+)"/g)].map((m) => m[1]), ["13:20", "14:15", "16:00"]);
  assert.match(nodes.get("#s-dests").innerHTML, /data-d="San Salvador de Jujuy">S\.S\. DE JUJUY</);
});
test("un paso publicado hasta Perico informa sin abrir reservas si no es un destino configurado", () => {
  seed(corrected.map((r) => r.id === "lq-jj" ? { ...r, stops: r.stops.filter((s) => s !== "Perico") } : r));
  setRoute("La Quiaca", "Perico");
  const grid = nodes.get("#s-grid").innerHTML;
  assert.match(grid, /13:20/);
  assert.match(grid, /Consultar en boletería/);
  assert.doesNotMatch(grid, /data-book/);
});
test("la abreviatura solo afecta los nombres y textos de ciudad", () => {
  assert.equal(short("Jujuy"), "S.S. DE JUJUY");
  assert.equal(short("San Salvador de Jujuy"), "S.S. DE JUJUY");
  assert.equal(short("Terminal Jujuy"), "S.S. DE JUJUY");
  assert.equal(short("Panamericano de Jujuy S.A."), "Panamericano de Jujuy S.A.");
  assert.equal(cityCopy("Transporte de pasajeros en Jujuy."), "Transporte de pasajeros en Jujuy.");
  assert.equal(cityCopy("Reservar Jujuy → La Quiaca"), "Reservar S.S. DE JUJUY → La Quiaca");
});

test("el borrador del panel conserva su rótulo y sus horas al pasar a la web", async () => {
  const { strip, validate } = await import("../src/admin/sections.js");
  const draft = structuredClone(DEFAULT_CONTENT);
  draft.routes = structuredClone(corrected);
  draft.booking.directOnly = true;
  draft.texts.horarios.cityName = "San Salvador Centro";
  const ida = draft.routes.find((r) => r.id === "jj-lq");
  ida.passes["02:15"].Perico = "01:25";
  const vuelta = draft.routes.find((r) => r.id === "lq-jj");
  vuelta.passes["13:20"].Perico = "no";
  const published = JSON.parse(JSON.stringify(strip(draft)));
  setContent(published);
  try {
    assert.equal(short(J), "San Salvador Centro");
    assert.deepEqual(times("Perico", "La Quiaca"), ["01:25", "23:15"]);
    assert.deepEqual(times("La Quiaca", "Perico"), ["14:15", "16:00"]);
    setRoute("La Quiaca", J);
    assert.match(nodes.get("#s-dests").innerHTML, /data-d="San Salvador de Jujuy">San Salvador Centro</);
  } finally { seed(); }
  draft.texts.horarios.cityName = "a".repeat(41);
  assert.ok(validate(draft).some((e) => e.sec === "textos" && e.field === "Nombre visible de San Salvador de Jujuy"));
});

test("el panel puede dejar un servicio informativo al deshabilitar reservas web", () => {
  seed(corrected.map((r) => r.id === "lq-jj" ? { ...r, bookable: false } : r));
  setRoute("La Quiaca", "Perico");
  assert.match(nodes.get("#s-grid").innerHTML, /13:20/);
  assert.doesNotMatch(nodes.get("#s-grid").innerHTML, /data-book/);
  seed();
});

test("el tablero no elimina dos viajes de la misma hora ni calendarios distintos", () => {
 const a = { id:"lun", from:"Tilcara", to:"Perico", stops:["Purmamarca","Perico"], times:["16:15","16:15"], days:{"16:15":"lunes"} };
 const b = { id:"sab", from:"Tilcara", to:"Perico", stops:["Perico"], times:["16:15"], days:{"16:15":"sábado"} };
 seed([a,b,{...b,id:"otro"}]);
 assert.equal(publicDepartures("Tilcara").length,3);
 frozen="2026-12-14T13:10:00Z";
 setRoute("Tilcara","Purmamarca");
 assert.match(nodes.get("#s-grid").innerHTML, /16:15/);
 assert.match(nodes.get("#s-grid").innerHTML, /Consultar en boletería/);
 listeners["#s-date:change"]({target:{value:"2026-12-19"}});
 assert.doesNotMatch(nodes.get("#s-grid").innerHTML, /16:15/);
 listeners["#s-date:change"]({target:{value:""}});
});

test("el horario de hoy ya pasado es visible; mañana vuelve a reservarse", () => {
 seed(); frozen="2026-12-15T18:30:00Z";
 setRoute("La Quiaca",J);
 assert.match(nodes.get("#s-grid").innerHTML, /<b>14:15<\/b><small>Ya salió/);
 assert.doesNotMatch(nodes.get("#s-grid").innerHTML, /data-book="14:15"/);
 listeners["#s-date:change"]({target:{value:"2026-12-16"}});
 assert.match(nodes.get("#s-grid").innerHTML, /data-book="14:15" data-date="2026-12-16"/);
 listeners["#s-date:change"]({target:{value:""}});
});
