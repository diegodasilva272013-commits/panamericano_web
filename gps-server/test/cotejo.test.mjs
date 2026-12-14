// Cotejo de horarios 2026-12-14: lo que queda publicado después de supabase/cotejo-2026-12-14-horarios-directos.sql,
// aplicado sobre una copia de los recorridos de producción (fixtures/cotejo-2026-12-14.json, sin ventas ni datos personales).
// Comprueba lo que pide el documento: solo directos de terminal a terminal, retiradas por recorrido y sentido (no por hora
// suelta), 00:15 y 02:15 una sola vez y Perico con el mismo viaje que la salida de Jujuy.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { departures, ticketTimes } from "../../src/boleteria/model.js";
import { setContent, search, destinationsFor } from "../../src/scripts/data.js";

const C = JSON.parse(fs.readFileSync(new URL("./fixtures/cotejo-2026-12-14.json", import.meta.url), "utf8"));
const cfg = C.booking;
const DAY = "2027-01-12";
const times = (deps, id) => deps.filter((d) => d.routeId === id).map((d) => d.time);

test("Jujuy vende solo los seis directos a La Quiaca, sin tramos intermedios", () => {
  const deps = departures(C.routes, "San Salvador de Jujuy", DAY, cfg);
  assert.deepEqual(times(deps, "jj-lq"), ["00:15", "02:15", "09:30", "13:15", "15:00", "20:10"]);
  for (const d of deps.filter((x) => x.routeId === "jj-lq")) assert.deepEqual(d.dests.map((x) => x.name), ["La Quiaca"]);
  // los no directos (Iruya, Yrigoyen, El Aguilar) dejan de ofrecerse mientras esté prendido "solo directos"
  assert.deepEqual([...new Set(deps.map((d) => d.routeId))], ["jj-lq"]);
});

test("las siete salidas retiradas no se ofrecen; la 14:15 de la vuelta sigue", () => {
  const ida = times(departures(C.routes, "San Salvador de Jujuy", DAY, cfg), "jj-lq");
  for (const t of ["10:45", "11:00", "14:15", "17:00", "18:00", "19:00", "23:00"]) assert.ok(!ida.includes(t), t);
  const vuelta = times(departures(C.routes, "La Quiaca", DAY, cfg), "lq-jj");
  assert.deepEqual(vuelta, ["03:00", "09:20", "13:15", "14:15", "16:00"]);
});

test("00:15 y 02:15 aparecen una sola vez", () => {
  const jj = C.routes.find((r) => r.id === "jj-lq");
  assert.equal(jj.times.filter((t) => t === "00:15").length, 1);
  assert.equal(jj.times.filter((t) => t === "02:15").length, 1);
});

test("Perico: 23:15 del día anterior y 01:15 del mismo día, sobre el viaje de Jujuy", () => {
  const jj = C.routes.find((r) => r.id === "jj-lq");
  // la boletería que vende Perico (Jujuy) ve esas subidas; el día 12 a las 23:15 sale el coche del 13 a las 00:15
  const deps = departures(C.routes, "Perico", DAY, cfg).filter((d) => d.routeId === "jj-lq");
  const p = deps.map((d) => `${d.date} ${d.time} sube ${d.board.date} ${d.board.time}`);
  assert.ok(p.includes("2027-01-13 00:15 sube 2027-01-12 23:15"), p.join(" | "));
  assert.ok(p.includes("2027-01-12 02:15 sube 2027-01-12 01:15"), p.join(" | "));
  // mismo viaje: la venta se guarda con la fecha y hora de salida de Jujuy, así comparte el inventario de asientos
  const tt = ticketTimes(jj, "2027-01-13", "00:15", "Perico", "La Quiaca");
  assert.equal(tt.board.date, "2027-01-12"); assert.equal(tt.board.time, "23:15");
  assert.equal(tt.arrive.time, "04:45");
});

test("la web ofrece lo mismo: directos de terminal a terminal", () => {
  setContent(C);
  assert.deepEqual(search("San Salvador de Jujuy", "La Quiaca").map((x) => x.time), ["00:15", "02:15", "09:30", "13:15", "15:00", "20:10"]);
  assert.deepEqual(search("San Salvador de Jujuy", "Tilcara"), []);
  assert.deepEqual(destinationsFor("San Salvador de Jujuy"), ["La Quiaca"]);
  assert.deepEqual(search("La Quiaca", "San Salvador de Jujuy").map((x) => x.time), ["03:00", "09:20", "13:15", "14:15", "16:00"]);
});
