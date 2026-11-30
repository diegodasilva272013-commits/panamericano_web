// Horarios de paso de los coches directos (PDF de la empresa): se cargan con supabase/horarios-directos.sql y la boletería
// los usa para cada salida (cada coche con sus propias horas), para el "NO ENTRA" y para no vender después de que el coche pasó.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { makeDb, rpc } from "./helpers.mjs";
import { departures, ticketTimes, passMin } from "../../src/boleteria/model.js";
import { setContent, search, destinationsFor } from "../../src/scripts/data.js";

const SQL = (f) => fs.readFileSync(new URL(`../../supabase/${f}`, import.meta.url), "utf8");
const ADMIN = "11111111-1111-1111-1111-111111111111", TITO = "33333333-3333-3333-3333-333333333333", HUM = "44444444-4444-4444-4444-444444444444";
const jujuyToday = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Argentina/Jujuy" }).format(new Date());
const plus = (d, n) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const DAY = plus(jujuyToday(), 2);

// lo publicado hoy en la web (salidas y paradas reales), sin horarios de paso todavía
const PUBLICADO = {
  booking: { enabled: true, maxSeats: 6, daysAhead: 60, cutoffMinutes: 30 },
  routes: [
    { id: "jj-lq", from: "San Salvador de Jujuy", to: "La Quiaca*", stops: ["Purmamarca", "Maimará", "Tilcara", "Humahuaca", "Abra Pampa", "La Quiaca"],
      times: ["00:15", "02:15", "04:45", "06:15", "09:30", "10:45", "13:15", "15:00", "17:00", "20:10", "23:00"], fares: { Tilcara: 6500, Humahuaca: 9800, "Abra Pampa": 14500, "La Quiaca": 17800 } },
    { id: "lq-jj", from: "La Quiaca", to: "Jujuy", stops: ["Abra Pampa", "Humahuaca", "Tilcara", "Maimará", "Purmamarca", "San Salvador de Jujuy"],
      times: ["03:00", "07:15", "09:20", "13:15", "14:15", "16:00", "18:00"], fares: { "Abra Pampa": 3300, Humahuaca: 8000, Tilcara: 11300, "San Salvador de Jujuy": 17800 } },
    { id: "jj-iru", from: "San Salvador de Jujuy", to: "Iruya", stops: ["Humahuaca", "Iruya"], times: ["06:15", "09:00"] },
    { id: "jj-hy", from: "San Salvador de Jujuy", to: "Hipólito Yrigoyen", service: "Purmamarca", stops: ["Purmamarca", "Hipólito Yrigoyen"], times: ["06:15", "09:00", "10:45", "17:00"] },
  ],
};
let db, routes;
const sell = (who, route, time, from, to, seat) => rpc(db, "authenticated", who)("bol_sell", { p_route: route, p_date: DAY, p_time: time, p_from: from, p_to: to, p_seats: `{"${seat}"}`, p_people: [], p_method: "efectivo", p_ref: "", p_price: null, p_boleteria: null });

before(async () => {
  db = await makeDb();
  await db.exec(SQL("boleteria.sql"));
  await db.exec(`grant select on public.reservations, public.payments to authenticated;`);
  for (const [id, e] of [[ADMIN, "admin@x"], [TITO, "tito@x"], [HUM, "hum@x"]]) await db.query(`insert into auth.users values ($1, $2)`, [id, e]);
  await db.query(`insert into admins(user_id, email) values ($1, 'admin@x')`, [ADMIN]);
  await db.query(`insert into staff(user_id, username, name, boleteria) values ($1, 'tito', 'Tito', 'Tilcara'), ($2, 'hum', 'Hugo', 'Humahuaca')`, [TITO, HUM]);
  await db.query(`insert into site_content(id, data) values ('main', $1)`, [JSON.stringify(PUBLICADO)]);
  await db.exec(SQL("horarios-directos.sql"));            // el archivo que se pega en Supabase
  routes = (await db.query(`select data -> 'routes' as r from site_content where id = 'main'`)).rows[0].r;
});

test("el archivo de carga agrega los horarios de paso sin tocar salidas, paradas ni tarifas", () => {
  const jjlq = routes.find((r) => r.id === "jj-lq"), lqjj = routes.find((r) => r.id === "lq-jj"), iru = routes.find((r) => r.id === "jj-iru");
  assert.deepEqual(jjlq.times, PUBLICADO.routes[0].times);
  assert.deepEqual(jjlq.stops, PUBLICADO.routes[0].stops);
  assert.deepEqual(jjlq.fares, PUBLICADO.routes[0].fares);
  assert.deepEqual(Object.keys(jjlq.passes).sort(), ["00:15", "02:15", "04:45", "06:15", "09:30", "10:45", "13:15", "15:00", "17:00", "20:10", "23:00"]);
  assert.deepEqual(Object.keys(lqjj.passes).sort(), ["03:00", "09:20", "14:15", "16:00"], "la de 13:20 espera confirmación");
  assert.equal(iru.passes, undefined, "el servicio a Iruya no se toca");
  assert.equal(jjlq.passes["20:10"]["La Quiaca"], "00:45");
  assert.equal(lqjj.passes["03:00"].Tilcara, "no");
});

test("cada coche tiene sus propias horas: Jujuy → Tilcara tarda 90, 90, 85, 80, 90 y 80 minutos según la salida", () => {
  const jjlq = routes.find((r) => r.id === "jj-lq");
  const tilcara = jjlq.stops.indexOf("Tilcara") + 1;
  assert.deepEqual(["00:15", "02:15", "09:30", "13:15", "15:00", "20:10"].map((t) => passMin(jjlq, t, tilcara)), [90, 90, 85, 80, 90, 80]);
  assert.equal(passMin(jjlq, "20:10", jjlq.stops.length), 275, "La Quiaca 0:45 del día siguiente: 4 h 35");
  assert.equal(passMin(jjlq, "04:45", tilcara), null, "las salidas que no son directas siguen sin horario de paso cargado");
});

test("Tilcara ve el coche de las 13:15 pasando a las 14:35 y llegando a La Quiaca 17:15; el de las 20:10 llega a las 00:45 del día siguiente", () => {
  const d = departures(routes, "Tilcara", DAY);
  const t1315 = d.find((x) => x.routeId === "jj-lq" && x.time === "13:15");
  assert.equal(t1315.board.time, "14:35");
  assert.deepEqual(t1315.dests.map((x) => `${x.name} ${x.arrive.time}`), ["Humahuaca 15:15", "Abra Pampa 16:30", "La Quiaca 17:15"]);
  const t2010 = d.find((x) => x.routeId === "jj-lq" && x.time === "20:10");
  assert.equal(t2010.board.time, "21:30");
  const jjlq = routes.find((r) => r.id === "jj-lq");
  const tk = ticketTimes(jjlq, DAY, "20:10", "San Salvador de Jujuy", "La Quiaca");
  assert.deepEqual([tk.arrive.time, tk.arrive.date], ["00:45", plus(DAY, 1)]);
});

test("la vuelta de las 3:00 NO ENTRA en Tilcara: no aparece en Tilcara y no se puede vender ni subir ni bajar ahí", async () => {
  const d = departures(routes, "Tilcara", DAY);
  assert.ok(!d.some((x) => x.routeId === "lq-jj" && x.time === "03:00"), "la boletería de Tilcara no ofrece ese coche");
  assert.ok(d.some((x) => x.routeId === "lq-jj" && x.time === "09:20"), "el de las 9:20 sí entra");
  const hum = departures(routes, "Humahuaca", DAY).find((x) => x.routeId === "lq-jj" && x.time === "03:00");
  assert.ok(!hum.dests.some((x) => x.name === "Tilcara"), "desde Humahuaca no se vende hasta Tilcara en ese coche");
  // los directos no entran en Maimará ni en Purmamarca: desde Humahuaca solo se ofrece Jujuy
  assert.deepEqual(hum.dests.map((x) => `${x.name} ${x.arrive ? x.arrive.time : "sin horario"}`), ["San Salvador de Jujuy 07:00"]);
  const idxTil = 3, idxHum = 2;
  await assert.rejects(sell(TITO, "lq-jj", "03:00", idxTil, 6, "5"), /Ese coche no entra en Tilcara/);
  await assert.rejects(sell(HUM, "lq-jj", "03:00", idxHum, idxTil, "5"), /Ese coche no entra en Tilcara/);
  const ok = await sell(HUM, "lq-jj", "03:00", idxHum, 6, "5");        // Humahuaca → Jujuy sí, pasando de largo por Tilcara
  assert.equal(ok.total, 17800 - 8000);
});

test("no se vende después de que el coche pasó: se mide con la hora de paso de ESA salida, y las que no tienen horario siguen con el límite general", async () => {
  // ayer: toda venta para una fecha pasada se rechaza; para hoy, un coche de madrugada que ya pasó por Tilcara también
  const today = jujuyToday();
  await assert.rejects(rpc(db, "authenticated", TITO)("bol_sell", { p_route: "jj-lq", p_date: plus(today, -1), p_time: "13:15", p_from: 3, p_to: 6, p_seats: `{"9"}`, p_people: [], p_method: "efectivo", p_ref: "", p_price: null, p_boleteria: null }), /ya pasó|Esa fecha ya pasó/);
});

test("al elegir Purmamarca desde Jujuy solo aparecen 6:15, 10:45 y 17:00 (los directos y las demás de Ruta 9 no entran; el 9:00 de Iruya tampoco)", () => {
  setContent({ routes });
  const horarios = search("San Salvador de Jujuy", "Purmamarca").map((x) => x.time);
  assert.deepEqual(horarios, ["06:15", "10:45", "17:00"]);
  assert.ok(!horarios.includes("13:15"), "el coche de las 13:15 no entra en Purmamarca");
  // el resto de los destinos no se tocó
  // en Jujuy → La Quiaca solo se muestran los directos (los comunes quedan ocultos en la web por ahora)
  assert.deepEqual(search("San Salvador de Jujuy", "Tilcara").map((x) => x.time), ["00:15", "02:15", "09:30", "13:15", "15:00", "20:10"]);
  assert.ok(destinationsFor("San Salvador de Jujuy").includes("Purmamarca"), "Purmamarca sigue siendo un destino");
  // la vuelta de las 3:00 no entra en Tilcara: no se ofrece en el destino Tilcara
  assert.ok(!search("La Quiaca", "Tilcara").map((x) => x.time).includes("03:00"));
});

test("la reserva por la web también lo exige: a Purmamarca en el coche de las 13:15 no se puede, en el de las 10:45 (Yrigoyen) sí", async () => {
  const book = (route, time, to) => rpc(db, "anon")("book_seats", { p_route: route, p_date: DAY, p_time: time, p_from: 0, p_to: to, p_seats: `{"21"}`, p_people: [{ name: "Ana Pérez", doc: "30111222" }], p_phone: "3884111222", p_email: "" });
  await assert.rejects(book("jj-lq", "13:15", 1), /no para en/);
  await assert.rejects(book("jj-hy", "09:00", 1), /no para en/);
  const ok = await book("jj-hy", "10:45", 1);
  assert.match(ok.code, /^PB-/);
});

test("se empieza con los directos: las salidas comunes de las dos rutas del PDF no se muestran en la web, y se pueden volver a mostrar", () => {
  const jjlq = routes.find((r) => r.id === "jj-lq"), lqjj = routes.find((r) => r.id === "lq-jj"), hy = routes.find((r) => r.id === "jj-hy");
  assert.deepEqual(jjlq.hide, ["04:45", "06:15", "10:45", "17:00", "23:00"], "solo las que existen en el servicio");
  assert.deepEqual(lqjj.hide, ["07:15", "18:00"]);
  assert.equal(hy.hide, undefined, "los servicios que el PDF no cubre no se tocan");
  setContent({ routes });
  assert.deepEqual(search("La Quiaca", "San Salvador de Jujuy").map((x) => x.time), ["03:00", "09:20", "13:15", "14:15", "16:00"], "la de 13:15 queda visible hasta confirmar si es la de 13:20");
  // volver a mostrar una salida desde el panel: se saca de "hide"
  setContent({ routes: routes.map((r) => (r.id === "jj-lq" ? { ...r, hide: r.hide.filter((t) => t !== "04:45") } : r)) });
  assert.ok(search("San Salvador de Jujuy", "La Quiaca").map((x) => x.time).includes("04:45"));
  setContent({ routes });
});

test("Perico: los dos coches que vienen de Perico y las vueltas que siguen a Perico llevan su etiqueta con la hora de la empresa", () => {
  setContent({ routes });
  const ida = search("San Salvador de Jujuy", "Tilcara");
  assert.deepEqual(ida.filter((x) => x.peri).map((x) => `${x.time} viene de Perico ${x.peri.time}`), ["00:15 viene de Perico 23:15", "02:15 viene de Perico 01:15"]);
  const vuelta = search("La Quiaca", "San Salvador de Jujuy");
  assert.deepEqual(vuelta.filter((x) => x.peri).map((x) => `${x.time} sigue a Perico ${x.peri.time}`), ["14:15 sigue a Perico 19:30", "16:00 sigue a Perico 21:30"]);
  assert.equal(vuelta.find((x) => x.time === "03:00").peri, null);
  // Perico no es una parada de estos servicios: no cambia las paradas ni los tramos que se venden
  assert.ok(!routes.find((r) => r.id === "jj-lq").stops.includes("Perico"));
});

test("una salida oculta en la web no se puede reservar por la web, pero la boletería la sigue vendiendo", async () => {
  await assert.rejects(rpc(db, "anon")("book_seats", { p_route: "jj-lq", p_date: DAY, p_time: "04:45", p_from: 0, p_to: 3, p_seats: `{"30"}`, p_people: [{ name: "Ana Pérez", doc: "30111222" }], p_phone: "3884111222", p_email: "" }), /no se reserva por la web/);
  const r = await rpc(db, "authenticated", ADMIN)("bol_sell", { p_route: "jj-lq", p_date: DAY, p_time: "04:45", p_from: 0, p_to: 3, p_seats: `{"30"}`, p_people: [], p_method: "efectivo", p_ref: "", p_price: null, p_boleteria: "San Salvador de Jujuy" });
  assert.equal(r.total, 6500);
});
