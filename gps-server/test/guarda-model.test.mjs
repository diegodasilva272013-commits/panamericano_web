// A bordo (guarda): qué viajes están en curso, por qué parada va el coche según el horario publicado, adónde puede bajar
// alguien que sube en el camino; y "dónde se sube" en cada parada (lo que publica la empresa, sin inventar lugares).
import { test } from "node:test";
import assert from "node:assert/strict";
import { activeTrips, currentStop, destsFrom, byStop, depMs } from "../../src/guarda/model.js";
import { parseMapRef, stopInfo } from "../../src/scripts/data.js";

const R = { id: "jj-hy", from: "San Salvador de Jujuy", to: "Humahuaca", stops: ["Purmamarca", "Maimará", "Tilcara", "Humahuaca"], times: ["10:45", "23:30"],
  minutes: { Purmamarca: 60, "Maimará": 85, Tilcara: 110, Humahuaca: 170 }, passes: { "10:45": { "Maimará": "no" } } };
const at = (iso, hm) => depMs(iso, hm);

test("viajes en curso: desde 3 h antes de salir hasta 1 h después de llegar; el de la noche sigue al día siguiente", () => {
  const d = "2026-12-03";
  assert.deepEqual(activeTrips([R], at(d, "07:00")).map((t) => t.time), []);
  assert.deepEqual(activeTrips([R], at(d, "08:00")).map((t) => [t.time, t.state]), [["10:45", "por_salir"]]);
  assert.deepEqual(activeTrips([R], at(d, "12:00")).map((t) => [t.time, t.state]), [["10:45", "en_viaje"]]);
  assert.deepEqual(activeTrips([R], at(d, "14:30")).map((t) => t.state), ["llegando"]);
  assert.deepEqual(activeTrips([R], at(d, "15:00")).map((t) => t.time), []);
  // salió anoche a las 23:30 y llega 02:20: a la 01:00 sigue en curso con la fecha de ayer
  const night = activeTrips([R], at("2026-12-04", "01:00"));
  assert.deepEqual(night.map((t) => [t.time, t.date]), [["23:30", "2026-12-03"]]);
});

test("por qué parada va: la última por la que ya pasó según el horario (saltea donde el coche no entra)", () => {
  const t = activeTrips([R], at("2026-12-03", "11:00"))[0];
  assert.equal(currentStop(t, at("2026-12-03", "11:00")), 0);
  assert.equal(currentStop(t, at("2026-12-03", "11:50")), 1, "Purmamarca 11:45");
  assert.equal(currentStop(t, at("2026-12-03", "12:20")), 1, "Maimará: ese coche no entra");
  assert.equal(currentStop(t, at("2026-12-03", "12:40")), 3, "Tilcara 12:35");
  // si sube en Purmamarca, puede bajar en Tilcara o Humahuaca (no en Maimará)
  assert.deepEqual(destsFrom(t, 1).map((d) => [d.name, d.arrive?.time]), [["Tilcara", "12:35"], ["Humahuaca", "13:35"]]);
});

test("pasajeros agrupados por parada donde suben, con cuántos subieron", () => {
  const t = activeTrips([R], at("2026-12-03", "11:00"))[0];
  const g = byStop(t, [{ seat: "3", from: 3, boarded_at: null }, { seat: "1", from: 0, boarded_at: "x" }, { seat: "2", from: 0, boarded_at: null }]);
  assert.deepEqual(g.map((x) => [x.name, x.list.length, x.boarded]), [["San Salvador de Jujuy", 2, 1], ["Tilcara", 1, 0]]);
});

test("ubicación de la parada: coordenadas o link de Google Maps; un link corto se usa tal cual; cualquier otra cosa no", () => {
  assert.deepEqual(parseMapRef("-23.5776, -65.3944"), { lat: -23.5776, lng: -65.3944, href: "https://www.google.com/maps/search/?api=1&query=-23.5776,-65.3944" });
  assert.equal(parseMapRef("https://www.google.com/maps/place/Terminal/@-23.5781234,-65.3961234,17z/data=!3m1").lat, -23.5781234);
  assert.equal(parseMapRef("https://www.google.com/maps/place/X/data=!3d-23.57812!4d-65.39612").lng, -65.39612);
  assert.deepEqual(parseMapRef("https://maps.app.goo.gl/abc123"), { lat: null, lng: null, href: "https://maps.app.goo.gl/abc123" });
  assert.equal(parseMapRef("en la plaza"), null);
  assert.equal(parseMapRef(""), null);
});

test("dónde se sube: lo cargado en el panel; si no hay, la dirección de la boletería; si no hay nada, vacío (no se inventa)", () => {
  const c = { paradas: [{ name: "Tilcara", where: "Terminal, dársena 2", map: "-23.5776, -65.3944" }],
    boleterias: [{ name: "San Salvador de Jujuy", sub: "Terminal · Puesto del Marqués 605" }, { name: "Humahuaca" }] };
  const til = stopInfo("Tilcara", c);
  assert.equal(til.where, "Terminal, dársena 2"); assert.equal(til.exact, true); assert.equal(til.lat, -23.5776);
  const jj = stopInfo("Jujuy", c);
  assert.equal(jj.where, "Terminal · Puesto del Marqués 605"); assert.equal(jj.exact, false);
  assert.match(jj.href, /query=Terminal/);
  assert.deepEqual(stopInfo("Humahuaca", c), { where: "", href: null, lat: null, lng: null, exact: false });
  assert.deepEqual(stopInfo("Purmamarca", c), { where: "", href: null, lat: null, lng: null, exact: false });
});
