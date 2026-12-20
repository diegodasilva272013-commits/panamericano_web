// Boletería: salidas por boletería con los horarios publicados en el panel (ida y vuelta, y coches que pasan después de medianoche).
import { test } from "node:test";
import assert from "node:assert/strict";
import { departures, departed, saleTimeClosed, ticketTimes, bestSeats, fareOf, boardingPlaces } from "../../src/boleteria/model.js";

const ROUTES = [
  { id: "jj-lq", from: "San Salvador de Jujuy", to: "La Quiaca*", stops: ["Purmamarca", "Tilcara", "Humahuaca", "La Quiaca"], times: ["10:45", "23:00"],
    minutes: { Purmamarca: 60, Tilcara: 110, Humahuaca: 170, "La Quiaca": 330 }, fares: { Tilcara: 6500, Humahuaca: 9800, "La Quiaca": 17800 } },
  { id: "lq-jj", from: "La Quiaca", to: "Jujuy", stops: ["Humahuaca", "Tilcara", "San Salvador de Jujuy"], times: ["05:00"], minutes: { Humahuaca: 180, Tilcara: 240, "San Salvador de Jujuy": 360 } },
  { id: "ti-jj", from: "Tilcara", to: "Jujuy", stops: ["Purmamarca", "San Salvador de Jujuy"], times: ["07:40"] },
  { id: "sin-hora", from: "San Salvador de Jujuy", to: "Iruya", stops: ["Tilcara", "Iruya"], times: ["06:15"] },
];

test("Tilcara ve los coches de ida y de vuelta con la hora en que pasan por Tilcara, ordenados por esa hora", () => {
  const d = departures(ROUTES, "Tilcara", "2026-12-01");
  const seen = d.map((x) => `${x.routeId} ${x.date} ${x.time} -> ${x.board ? x.board.time : "?"}`);
  assert.deepEqual(seen, [
    "jj-lq 2026-11-30 23:00 -> 00:50",   // salió de Jujuy la noche anterior y pasa por Tilcara después de medianoche
    "sin-hora 2026-12-01 06:15 -> ?",    // sin horario de paso cargado: se muestra el día que sale, con la hora del origen
    "ti-jj 2026-12-01 07:40 -> 07:40",   // sale de Tilcara
    "lq-jj 2026-12-01 05:00 -> 09:00",   // la vuelta desde La Quiaca
    "jj-lq 2026-12-01 10:45 -> 12:35",
  ]);
  assert.ok(!d.some((x) => x.routeId === "jj-lq" && x.date === "2026-12-01" && x.time === "23:00"), "el de las 23:00 de hoy pasa mañana");
});

test("cada destino lleva su hora de llegada publicada; la llegada después de medianoche cae al día siguiente", () => {
  const d = departures(ROUTES, "Tilcara", "2026-12-01").find((x) => x.routeId === "jj-lq" && x.time === "10:45");
  assert.deepEqual(d.dests.map((x) => `${x.name} ${x.arrive.time}`), ["Humahuaca 13:35", "La Quiaca 16:15"]);
  const night = ticketTimes(ROUTES[0], "2026-11-30", "23:00", "San Salvador de Jujuy", "La Quiaca");
  assert.equal(night.origin, true);
  assert.deepEqual([night.board.time, night.board.date, night.arrive.time, night.arrive.date], ["23:00", "2026-11-30", "04:30", "2026-12-01"]);
});

test("una salida deja de mostrarse 15 minutos después de pasar por la boletería", () => {
  const d = departures(ROUTES, "Tilcara", "2026-12-01").find((x) => x.routeId === "jj-lq" && x.time === "10:45");
  assert.equal(departed(d, 12 * 60 + 35 + 14), false);
  assert.equal(departed(d, 12 * 60 + 35 + 16), true);
});

test("el precio es el de las tarifas publicadas (diferencia entre paradas); sin tarifa, no hay precio", () => {
  assert.equal(fareOf(ROUTES[0], 2, 3), 3300);   // Tilcara -> Humahuaca
  assert.equal(fareOf(ROUTES[0], 0, 2), 6500);
  assert.equal(fareOf(ROUTES[0], 0, 1), null);   // Purmamarca sin tarifa
});

test("propone asientos juntos y adelante, salteando los ocupados en ese tramo", () => {
  const bus = { rows: [["1", "2", null, "3", "4"], ["5", "6", null, "7", "8"]] };
  assert.deepEqual(bestSeats(bus, [{ seat: "1", from: 0, to: 2 }], 0, 1, 2), ["3", "4"]);
  assert.deepEqual(bestSeats(bus, [{ seat: "1", from: 0, to: 2 }], 2, 3, 2), ["1", "2"], "el 1 se libera desde la parada 2");
});

test("boardingPlaces: localidades donde se sube (para la ventanilla que vende todas), con la propia primero y sin repetir", () => {
  const routes = [
    { from: "San Salvador de Jujuy", pre: ["Perico"], stops: ["Tilcara", "Humahuaca", "La Quiaca"] },
    { from: "La Quiaca", stops: ["Humahuaca", "Tilcara", "San Salvador de Jujuy*", "Perico"] },
  ];
  assert.deepEqual(boardingPlaces(routes, "San Salvador de Jujuy"), ["San Salvador de Jujuy", "Perico", "Tilcara", "Humahuaca", "La Quiaca"]);
  // la última parada de cada servicio no es lugar de subida (salvo que lo sea en otro servicio)
  assert.deepEqual(boardingPlaces([{ from: "Tilcara", stops: ["Iruya"] }]), ["Tilcara"]);
});

test("la ventanilla que vende todas las localidades lista las salidas de la localidad elegida (sube en Humahuaca)", () => {
  const deps = departures(ROUTES, "Humahuaca", "2026-12-20");
  assert.deepEqual([...new Set(deps.map((d) => d.routeId))].sort(), ["jj-lq", "lq-jj"]);
  assert.ok(deps.every((d) => d.stops[d.idx] === "Humahuaca" && d.dests.every((x) => x.idx > d.idx)));
});

test("venta por fecha de embarque: mismo horario visible, vencido hoy y habilitado mañana", () => {
 const base = { date:"2026-12-20", time:"00:15", board:{date:"2026-12-19", min:23*60+15} };
 assert.equal(saleTimeClosed(base,"2026-12-19",23*60+14),false);
 assert.equal(saleTimeClosed(base,"2026-12-19",23*60+15),true);
 assert.equal(saleTimeClosed(base,"2026-12-20",0),true);
 const next={...base,date:"2026-12-21",board:{...base.board,date:"2026-12-20"}};
 assert.equal(saleTimeClosed(next,"2026-12-19",23*60+16),false);
});
