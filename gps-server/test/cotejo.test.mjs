// Planilla «horarios y tarifas 2026» (la fuente aprobada por la empresa) cargada con supabase/cotejo-2026-12-14-horarios-directos.sql
// sobre una copia de los recorridos publicados en producción el 14/12 (fixtures/cotejo-2026-12-14.json = resultado del script en un
// PostgreSQL 16 real, sin ventas ni datos personales). Se comprueba en la boletería (modelo y base) y en la web que se ofrece
// exactamente lo de la planilla: salidas, paradas, horas, Perico y tarifas por tramo.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { departures, ticketTimes, fareOf, offerError } from "../../src/boleteria/model.js";
import { setContent, search, destinationsFor, fareBetween } from "../../src/scripts/data.js";
import { replica, SQL } from "./replica.mjs";
import { rpc } from "./helpers.mjs";

const C = JSON.parse(fs.readFileSync(new URL("./fixtures/cotejo-2026-12-14.json", import.meta.url), "utf8"));
const cfg = C.booking;
const SS = "San Salvador de Jujuy";
const IDA = C.routes.find((r) => r.id === "jj-lq"), VTA = C.routes.find((r) => r.id === "lq-jj");
const DAY = "2027-01-12";
const at = (deps, id) => deps.filter((d) => d.routeId === id);
const idx = (r, name) => { const pre = r.pre || []; const p = pre.indexOf(name); return p >= 0 ? p - pre.length : [r.from, ...r.stops].indexOf(name); };

// la planilla, copiada a mano de «horarios y tarifas 2026.XLS» (ida) para comparar
const PLANILLA_IDA = {
  "00:15": { Perico: "23:15", Tilcara: "01:45", Humahuaca: "02:15", "Abra Pampa": "03:30", "La Quiaca": "04:45" },
  "02:15": { Perico: "00:15", Tilcara: "03:45", Humahuaca: "04:15", "Abra Pampa": "06:00", "La Quiaca": "06:50" },
  "09:30": { Tilcara: "10:55", Humahuaca: "11:30", "Abra Pampa": "12:50", "La Quiaca": "13:40" },
  "13:15": { Tilcara: "14:35", Humahuaca: "15:15", "Abra Pampa": "16:30", "La Quiaca": "17:15" },
  "15:00": { Tilcara: "16:30", Humahuaca: "17:15", "Abra Pampa": "18:30", "La Quiaca": "19:15" },
  "20:10": { Tilcara: "21:30", Humahuaca: "22:30", "Abra Pampa": "23:30", "La Quiaca": "00:45" },
};
const PLANILLA_VTA = {
  "03:00": { "Abra Pampa": "03:45", Humahuaca: "05:00", [SS]: "07:00" },
  "09:20": { "Abra Pampa": "10:00", Humahuaca: "11:00", Tilcara: "11:45", [SS]: "13:15" },
  "13:20": { "Abra Pampa": "14:00", Humahuaca: "15:20", Tilcara: "16:15", [SS]: "17:50", Perico: "18:30" },
  "14:15": { "Abra Pampa": "15:00", Humahuaca: "16:20", Tilcara: "17:00", [SS]: "18:40", Perico: "19:30" },
  "16:00": { "Abra Pampa": "17:00", Humahuaca: "18:30", Tilcara: "19:00", [SS]: "20:50", Perico: "21:30" },
};
const TARIFAS = [["Perico", "Tilcara", 14000], ["Perico", "Humahuaca", 19000], ["Perico", "Abra Pampa", 27000], ["Perico", "La Quiaca", 30000],
  [SS, "Tilcara", 9000], [SS, "Humahuaca", 12000], [SS, "Abra Pampa", 21000], [SS, "La Quiaca", 27000],
  ["Tilcara", "Humahuaca", 4500], ["Tilcara", "Abra Pampa", 14500], ["Tilcara", "La Quiaca", 21000],
  ["Humahuaca", "Abra Pampa", 10000], ["Humahuaca", "La Quiaca", 17000], ["Abra Pampa", "La Quiaca", 6000]];

test("ida: las seis salidas de la planilla con sus horas de paso; ninguna otra a la venta", () => {
  assert.deepEqual(IDA.direct, Object.keys(PLANILLA_IDA));
  for (const [t, row] of Object.entries(PLANILLA_IDA)) {
    for (const [stop, hh] of Object.entries(row)) assert.equal(IDA.passes[t][stop], hh, `${t} ${stop}`);
    assert.equal(IDA.passes[t].Purmamarca, "no"); assert.equal(IDA.passes[t]["Maimará"], "no");
    if (!row.Perico) assert.equal(IDA.passes[t].Perico, "no", `${t} no pasa por Perico`);
  }
  for (const t of IDA.times) if (!IDA.direct.includes(t)) assert.ok(IDA.retired.includes(t), `${t} retirada`);
  assert.deepEqual(at(departures(C.routes, SS, DAY, cfg), "jj-lq").map((d) => d.time), Object.keys(PLANILLA_IDA));
  // los demás servicios no ofrecen nada
  assert.deepEqual([...new Set(departures(C.routes, SS, DAY, cfg).map((d) => d.routeId))], ["jj-lq"]);
  assert.deepEqual(departures(C.routes, "Tilcara", DAY, cfg).filter((d) => d.routeId.startsWith("ti-")), []);
});

test("vuelta: 03:00, 09:20, 13:20, 14:15 y 16:00; la 13:15 queda retirada; la 03:00 no entra en Tilcara", () => {
  assert.deepEqual(VTA.direct, Object.keys(PLANILLA_VTA));
  for (const [t, row] of Object.entries(PLANILLA_VTA)) for (const [stop, hh] of Object.entries(row)) assert.equal(VTA.passes[t][stop], hh, `${t} ${stop}`);
  assert.equal(VTA.passes["03:00"].Tilcara, "no"); assert.equal(VTA.passes["03:00"].Perico, "no"); assert.equal(VTA.passes["09:20"].Perico, "no");
  assert.ok(VTA.retired.includes("13:15")); assert.equal(VTA.times.filter((t) => t === "13:20").length, 1);
  assert.deepEqual(at(departures(C.routes, "La Quiaca", DAY, cfg), "lq-jj").map((d) => d.time), Object.keys(PLANILLA_VTA));
  assert.deepEqual(at(departures(C.routes, "Tilcara", DAY, cfg), "lq-jj").map((d) => d.time), ["09:20", "13:20", "14:15", "16:00"]);
});

test("tarifas por tramo: las 14 de la planilla en la ida y el mismo importe en la vuelta; Jujuy ↔ Perico no se vende", () => {
  for (const [a, b, v] of TARIFAS) {
    assert.equal(fareOf(IDA, idx(IDA, a), idx(IDA, b)), v, `${a} → ${b}`);
    assert.equal(offerError(IDA, "00:15", idx(IDA, a), idx(IDA, b), cfg), null, `${a} → ${b} se vende`);
    if (a !== "Perico") assert.equal(fareOf(VTA, idx(VTA, b), idx(VTA, a)), v, `vuelta ${b} → ${a}`);
  }
  assert.equal(fareOf(VTA, idx(VTA, "La Quiaca"), idx(VTA, "Perico")), 30000);
  assert.equal(fareOf(VTA, idx(VTA, SS), idx(VTA, "Perico")), null);
  assert.match(offerError(VTA, "14:15", idx(VTA, SS), idx(VTA, "Perico"), cfg), /planilla/);
  assert.match(offerError(IDA, "09:30", 0, idx(IDA, "Purmamarca"), cfg), /planilla/);
});

test("Perico: 23:15 del día anterior (coche de las 00:15) y 00:15 (coche de las 02:15), sobre el viaje de Jujuy", () => {
  const p = at(departures(C.routes, "Perico", DAY, cfg), "jj-lq").map((d) => `${d.date} ${d.time} sube ${d.board.date} ${d.board.time}`);
  assert.deepEqual(p.sort(), ["2027-01-12 02:15 sube 2027-01-12 00:15", "2027-01-13 00:15 sube 2027-01-12 23:15"]);
  const tt = ticketTimes(IDA, "2027-01-13", "00:15", "Perico", "La Quiaca");
  assert.equal(`${tt.board.date} ${tt.board.time}`, "2027-01-12 23:15"); assert.equal(tt.arrive.time, "04:45");
  // la vuelta sigue hasta Perico en tres salidas
  const v = ticketTimes(VTA, DAY, "13:20", "La Quiaca", "Perico");
  assert.equal(v.arrive.time, "18:30");
});

test("la web: desde Jujuy y La Quiaca, solo directos y solo tramos con tarifa, con el precio de la planilla", () => {
  setContent(C);
  assert.deepEqual(search(SS, "La Quiaca").map((x) => x.time), ["00:15", "02:15", "09:30", "13:15", "15:00", "20:10"]);
  assert.deepEqual(search(SS, "Tilcara").map((x) => x.time), ["00:15", "02:15", "09:30", "13:15", "15:00", "20:10"]);
  assert.deepEqual(search(SS, "Purmamarca"), []);
  assert.deepEqual(destinationsFor(SS).sort(), ["Abra Pampa", "Humahuaca", "La Quiaca", "Tilcara"]);
  assert.deepEqual(search("La Quiaca", "Perico").map((x) => x.time), ["13:20", "14:15", "16:00"]);
  assert.deepEqual(search("La Quiaca", SS).map((x) => x.time), ["03:00", "09:20", "13:20", "14:15", "16:00"]);
  assert.deepEqual(search("Tilcara", "La Quiaca"), [], "los servicios desde Tilcara salieron de la oferta");
  assert.equal(fareBetween(IDA, 0, 3), 9000); assert.equal(fareBetween(VTA, 0, 6), 27000);
});

// ---------------------------------------------------------------- la base (las mismas reglas, del lado del servidor)
const U = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const ADMIN = U(1), JUJ = U(2), TIL = U(3), PER = U(4), LQ = U(5);
const jujuyToday = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Argentina/Jujuy" }).format(new Date());
const plus = (d, n) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const D = plus(jujuyToday(), 4);
let db;
const pg = (a) => "{" + a.map((x) => `"${x}"`).join(",") + "}";
const fix = (args) => Object.fromEntries(Object.entries(args).map(([k, v]) => [k, Array.isArray(v) && k !== "p_people" ? pg(v) : v]));
const call = (who, fn, args = {}) => rpc(db, "authenticated", who)(fn, fix(args));
const sell = (who, route, time, a, b, seat) => call(who, "bol_sell", { p_route: route, p_date: D, p_time: time, p_from: a, p_to: b, p_seats: [seat], p_people: [], p_method: "efectivo", p_ref: "" });
const err = (re) => (e) => { if (!re.test(e.message)) throw new Error(`esperaba ${re}, vino: ${e.message}`); return true; };

before(async () => {
  db = await replica();
  for (const f of ["actualizar-2026-12-13-usuarios-y-permisos.sql", "actualizar-2026-12-13b-auditoria.sql", "actualizar-2026-12-14-boleteria-operacion.sql"]) await db.exec(SQL(f));
  for (const [id, mail] of [[ADMIN, "admin@x"], [JUJ, "juj@boleteria.panamericano.app"], [TIL, "til@boleteria.panamericano.app"], [PER, "per@boleteria.panamericano.app"], [LQ, "lq@boleteria.panamericano.app"]])
    await db.query(`insert into auth.users(id, email) values ($1, $2)`, [id, mail]);
  await db.query(`insert into admins(user_id, email) values ($1, 'admin@x')`, [ADMIN]);
  await db.query(`insert into staff(user_id, username, name, boleteria, role) values ($1, 'juj', 'Juana', $5, 'boleteria'), ($2, 'til', 'Tito', 'Tilcara', 'boleteria'),
    ($3, 'per', 'Pía', 'Perico', 'boleteria'), ($4, 'lola', 'Lola', 'La Quiaca', 'boleteria')`, [JUJ, TIL, PER, LQ, SS]);
  await db.query(`insert into site_content(id, data) values ('main', $1) on conflict (id) do update set data = excluded.data`, [JSON.stringify(C)]);
  for (const [u, place] of [[JUJ, SS], [TIL, "Tilcara"], [PER, "Perico"], [LQ, "La Quiaca"]]) {
    const w = (await call(ADMIN, "bol_window_save", { p_id: null, p_name: `${place} · 1`, p_boleteria: place, p_active: true })).id;
    await call(ADMIN, "bol_window_assign", { p_window: w, p_user: u, p_on: true });
    await call(u, "bol_cash_open", { p_window: w, p_float: 0 });
  }
});

test("base: cada boletería cobra la tarifa de la planilla y no vende lo que la planilla no tiene", async () => {
  assert.equal(+(await sell(JUJ, "jj-lq", "09:30", 0, idx(IDA, "Tilcara"), "1")).total, 9000);
  assert.equal(+(await sell(JUJ, "jj-lq", "09:30", 0, idx(IDA, "La Quiaca"), "2")).total, 27000);
  assert.equal(+(await sell(TIL, "jj-lq", "09:30", idx(IDA, "Tilcara"), idx(IDA, "Humahuaca"), "3")).total, 4500);
  assert.equal(+(await sell(PER, "jj-lq", "02:15", -1, idx(IDA, "La Quiaca"), "4")).total, 30000);
  assert.equal(+(await sell(LQ, "lq-jj", "13:20", 0, idx(VTA, "Perico"), "5")).total, 30000);
  assert.equal(+(await sell(LQ, "lq-jj", "03:00", 0, idx(VTA, SS), "6")).total, 27000);
  await assert.rejects(sell(JUJ, "jj-lq", "09:30", 0, idx(IDA, "Purmamarca"), "7"), err(/planilla/));
  await assert.rejects(sell(JUJ, "jj-lq", "10:45", 0, idx(IDA, "La Quiaca"), "7"), err(/retirada/));
  await assert.rejects(sell(LQ, "lq-jj", "13:15", 0, idx(VTA, SS), "7"), err(/retirada/));
  await assert.rejects(sell(LQ, "lq-jj", "09:20", 0, idx(VTA, "Perico"), "7"), err(/./));
  await assert.rejects(sell(PER, "jj-lq", "09:30", -1, idx(IDA, "La Quiaca"), "7"), err(/no sale de Perico/));
  await assert.rejects(sell(JUJ, "jj-iru", "06:15", 0, 2, "7"), err(/retirada/));
});

test("base: Perico 23:15 del día anterior comparte asientos con Jujuy 00:15", async () => {
  await sell(PER, "jj-lq", "00:15", -1, idx(IDA, "La Quiaca"), "20");
  await assert.rejects(sell(JUJ, "jj-lq", "00:15", 0, idx(IDA, "Tilcara"), "20"), err(/SEAT_TAKEN:20/));
  const off = (await db.query(`select public.bol_offset(public.bol_route('jj-lq'), '00:15', -1) as a, public.bol_offset(public.bol_route('jj-lq'), '02:15', -1) as b`)).rows[0];
  assert.equal(off.a, -60); assert.equal(off.b, -120);
});
