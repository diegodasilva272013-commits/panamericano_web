// A bordo: el guarda vende en el coche durante el viaje (los asientos se comparten con la web y las boleterías),
// ve la lista de pasajeros por parada, controla boletos y reservas, y publica avisos (demoras, desvíos, averías)
// que el público ve en /envivo. Todo contra el SQL real del proyecto.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { makeDb, as, rpc } from "./helpers.mjs";

const ADMIN = "11111111-1111-1111-1111-111111111111", ANA = "22222222-2222-2222-2222-222222222222", GUARDA = "55555555-5555-5555-5555-555555555555", GUARDA2 = "66666666-6666-6666-6666-666666666666";
const TZ = "America/Argentina/Jujuy";
// el viaje en curso salió hace una hora (en hora de Jujuy)
const dep = new Date(Date.now() - 60 * 60_000);
const DAY = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(dep);
const TIME = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(dep);
const plus = (d, n) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const CONTENT = {
  booking: { enabled: true, maxSeats: 6, daysAhead: 60, cutoffMinutes: 30 },
  routes: [{ id: "jj-hy", from: "San Salvador de Jujuy", to: "Humahuaca", stops: ["Purmamarca", "Tilcara", "Humahuaca"], times: [TIME, "23:59"],
    fares: { Tilcara: 5000, Humahuaca: 9000 }, minutes: { Purmamarca: 60, Tilcara: 110, Humahuaca: 170 } }],
};
let db;
const pgArr = (a) => (Array.isArray(a) ? "{" + a.map((x) => `"${x}"`).join(",") + "}" : a);
const fix = (args) => Object.fromEntries(Object.entries(args).map(([k, v]) => [k, k === "p_seats" ? pgArr(v) : v]));
const call = (who, fn, args = {}) => rpc(db, "authenticated", who)(fn, fix(args));
const sell = (who, args) => call(who, "bol_sell", { p_route: "jj-hy", p_date: DAY, p_time: TIME, p_people: [], p_method: "efectivo", p_ref: "", ...args });
const trip = { p_route: "jj-hy", p_date: DAY, p_time: TIME };
const err = (re) => (e) => re.test(e.message);
const web = (seat, status, code, from = 0, to = 3) => db.query(`insert into reservations (code, route_id, trip_date, trip_time, from_idx, to_idx, from_name, to_name, seat, passenger_name, passenger_doc, fare, status, source)
  values ($1, 'jj-hy', $2, $3, $4, $5, 'San Salvador de Jujuy', 'Humahuaca', $6, 'Laura Web', '30999888', 9000, $7, 'web')`, [code, DAY, TIME, from, to, seat, status]);

before(async () => {
  db = await makeDb();
  await db.exec(fs.readFileSync(new URL("../../supabase/boleteria.sql", import.meta.url), "utf8"));
  await db.exec(fs.readFileSync(new URL("../../supabase/actualizar-2026-12-03b-venta-sin-senal.sql", import.meta.url), "utf8"));
  for (const [id, email] of [[ADMIN, "admin@x"], [ANA, "ana@b"], [GUARDA, "carlos@b"], [GUARDA2, "pedro@b"]]) await db.query(`insert into auth.users values ($1, $2)`, [id, email]);
  await db.query(`insert into admins(user_id, email) values ($1, 'admin@x')`, [ADMIN]);
  await db.query(`insert into staff(user_id, username, name, boleteria, role) values ($1, 'ana', 'Ana', 'San Salvador de Jujuy', 'boleteria'), ($2, 'carlos', 'Carlos Guarda', 'A bordo', 'guarda'), ($3, 'pedro', 'Pedro Guarda', 'A bordo', 'guarda')`, [ANA, GUARDA, GUARDA2]);
  await db.query(`insert into site_content(id, data) values ('main', $1)`, [JSON.stringify(CONTENT)]);
});

test("el guarda vende a bordo desde una parada intermedia, en efectivo: el asiento queda ocupado en la web y en las boleterías", async () => {
  const me = await call(GUARDA, "bol_me");
  assert.equal(me.role, "guarda");
  // sube en Purmamarca (no es la boletería de nadie) y baja en Humahuaca
  const r = await sell(GUARDA, { p_from: 1, p_to: 3, p_seats: ["10"], p_people: [{ name: "Rosa Mamani", doc: "28111222" }], p_price: 4000 });
  assert.equal(r.manual_price, true, "Purmamarca no tiene tarifa: el guarda escribe el precio");
  assert.equal(r.tickets.length, 1);
  assert.equal(r.tickets[0].boleteria, "A bordo");
  assert.equal(r.tickets[0].seller, "Carlos Guarda");
  const pay = (await db.query(`select * from payments where code = $1`, [r.code])).rows[0];
  assert.equal(+pay.amount, 4000); assert.match(pay.note, /^A bordo · Carlos Guarda/);
  const taken = (await rpc(db, "anon")("trip_info", trip)).taken;
  assert.ok(taken.some((t) => t.seat === "10" && t.from === 1 && t.to === 3), "la web lo ve ocupado");
  // la boletería de Jujuy no puede vender ese asiento en un tramo que se cruza
  await assert.rejects(db.query(`insert into reservations (code, route_id, trip_date, trip_time, from_idx, to_idx, from_name, to_name, seat, passenger_name, status, source)
    values ('PB-ZZZZZZ', 'jj-hy', $1, $2, 2, 3, 'Tilcara', 'Humahuaca', '10', 'x', 'confirmada', 'web')`, [DAY, TIME]), /reservations_sin_doble_venta/);
  // con tarifa publicada se cobra la tarifa
  const t2 = await sell(GUARDA, { p_from: 0, p_to: 2, p_seats: ["11"] });
  assert.equal(t2.total, 5000);
});

test("a bordo solo se vende el viaje en curso; el vendedor de mostrador sigue limitado a su boletería", async () => {
  await assert.rejects(sell(GUARDA, { p_date: plus(DAY, 1), p_from: 0, p_to: 2, p_seats: ["12"] }), err(/no está en curso/));
  await assert.rejects(sell(GUARDA, { p_time: "23:59", p_date: plus(DAY, 2), p_from: 0, p_to: 2, p_seats: ["12"] }), err(/no está en curso/));
  await assert.rejects(sell(ANA, { p_from: 1, p_to: 3, p_seats: ["12"], p_price: 3000 }), err(/PERMISO:Desde la boletería de San Salvador de Jujuy/));
});

test("caja del guarda: solo lo que vendió él, y anula lo suyo durante el viaje (no lo de otro guarda)", async () => {
  const mine = await call(GUARDA, "bol_day", { p_date: null, p_boleteria: null });
  assert.equal(mine.guard, true);
  assert.equal(mine.tickets.length, 2);
  assert.equal(+mine.cash.efectivo, 9000);
  const other = await call(GUARDA2, "bol_day", { p_date: null, p_boleteria: null });
  assert.equal(other.tickets.length, 0, "otro guarda no ve la caja ajena");
  const code = mine.tickets.find((t) => t.seat === "11").code;
  await assert.rejects(call(GUARDA2, "bol_void", { p_ticket: code, p_reason: "error" }), err(/lo vendió otra persona/));
  const v = await call(GUARDA, "bol_void", { p_ticket: code, p_reason: "se bajó antes de salir" });
  assert.equal(v.voided, true, "el coche ya salió, pero el guarda puede anular lo suyo durante el viaje");
  assert.equal(+(await call(GUARDA, "bol_day", { p_date: null, p_boleteria: null })).cash.efectivo, 4000);
});

test("lista del coche por parada, marcar quién subió y controlar boletos y reservas de la web", async () => {
  await web("20", "confirmada", "PB-AAAAAA");
  await web("21", "pendiente", "PB-BBBBBB");
  const m = await call(GUARDA, "guard_manifest", trip);
  const seats = m.passengers.map((p) => p.seat);
  assert.deepEqual(seats, ["20", "21", "10"], "ordenados por parada donde suben y por asiento");
  const rosa = m.passengers.find((p) => p.seat === "10");
  assert.equal(rosa.from_name, "Purmamarca"); assert.equal(rosa.name, "Rosa Mamani"); assert.match(rosa.ticket, /^[A-Z0-9]{4}-/);
  // controlar el QR del boleto (viene con la dirección completa de /verificar)
  const ok = await call(GUARDA, "guard_check", { p_code: `https://panamericanoweb.vercel.app/verificar?c=${rosa.ticket}`, ...trip });
  assert.equal(ok.valid, true); assert.equal(ok.reason, "ok"); assert.equal(ok.seats[0].seat, "10");
  const bad = await call(GUARDA, "guard_check", { p_code: rosa.ticket.slice(0, -1) + (rosa.ticket.endsWith("A") ? "B" : "A"), ...trip });
  assert.equal(bad.valid, false);
  const other = await call(GUARDA, "guard_check", { p_code: rosa.ticket, p_route: "jj-hy", p_date: DAY, p_time: "23:59" });
  assert.equal(other.reason, "otro_viaje");
  // reservas de la web por su código
  assert.equal((await call(GUARDA, "guard_check", { p_code: "pb-aaaaaa", ...trip })).valid, true);
  const unpaid = await call(GUARDA, "guard_check", { p_code: "PB-BBBBBB", ...trip });
  assert.equal(unpaid.valid, false); assert.equal(unpaid.reason, "sin_pagar");
  assert.equal((await call(GUARDA, "guard_check", { p_code: "PB-CCCCCC", ...trip })).reason, "no_existe");
  // marcar que subió (y desmarcar); una reserva sin pagar no se marca
  const b = await call(GUARDA, "guard_board", { p_id: rosa.id, p_on: true });
  assert.ok(b.boarded_at);
  assert.ok((await call(GUARDA, "guard_manifest", trip)).passengers.find((p) => p.seat === "10").boarded_at);
  await call(GUARDA, "guard_board", { p_id: rosa.id, p_on: false });
  assert.equal((await call(GUARDA, "guard_manifest", trip)).passengers.find((p) => p.seat === "10").boarded_at, null);
  const pend = m.passengers.find((p) => p.seat === "21");
  await assert.rejects(call(GUARDA, "guard_board", { p_id: pend.id, p_on: true }), err(/no tiene el pasaje pago/));
  // nada de esto lo puede usar el público ni un usuario sin permiso
  await assert.rejects(rpc(db, "anon")("guard_manifest", trip), /permission denied/);
  await assert.rejects(rpc(db, "authenticated", "77777777-7777-7777-7777-777777777777")("guard_manifest", trip), /PERMISO/);
});

test("avisos: el guarda informa una demora de su viaje, se actualiza sin repetirse, el público lo ve sin datos de quién lo puso y se resuelve", async () => {
  await assert.rejects(call(GUARDA, "notice_post", { ...trip, p_kind: "demora" }), err(/cuántos minutos/));
  await assert.rejects(call(GUARDA, "notice_post", { ...trip, p_kind: "inventado" }), err(/Elegí qué pasó/));
  await assert.rejects(call(GUARDA, "notice_post", { p_route: null, p_date: null, p_time: null, p_kind: "corte", p_place: "Ruta 9" }), err(/administración/));
  const a = await call(GUARDA, "notice_post", { ...trip, p_kind: "demora", p_delay: 20, p_place: "Volcán", p_message: "Tránsito lento por obras", p_lat: -23.9167, p_lng: -65.4667 });
  assert.equal(a.author, "Carlos Guarda");
  const b = await call(GUARDA, "notice_post", { ...trip, p_kind: "demora", p_delay: 35, p_place: "Volcán", p_message: "Sigue la obra" });
  assert.equal(b.id, a.id, "la misma demora se actualiza");
  assert.equal(b.delay_min, 35); assert.equal(b.lat, -23.9167, "conserva la ubicación");
  await call(GUARDA, "notice_post", { ...trip, p_kind: "averia", p_message: "Se cambia una rueda" });
  await call(ADMIN, "notice_post", { p_route: null, p_date: null, p_time: null, p_kind: "corte", p_place: "Ruta 9, km 1780", p_message: "Corte total por derrumbe. Los coches esperan en Tumbaya.", p_hours: 6 });
  const pub = await rpc(db, "anon")("public_notices");
  assert.equal(pub.length, 3);
  assert.ok(pub.every((n) => !("author" in n)), "el público no ve quién lo publicó");
  const dem = pub.find((n) => n.kind === "demora");
  assert.equal(dem.delay_min, 35); assert.equal(dem.route, "jj-hy"); assert.equal(dem.time, TIME);
  // resolver: deja de verse
  await call(GUARDA, "notice_resolve", { p_id: dem.id });
  assert.equal((await rpc(db, "anon")("public_notices")).length, 2);
  await assert.rejects(call(GUARDA, "notice_resolve", { p_id: dem.id }), err(/ya no está vigente/));
  // los vencidos tampoco se ven
  await db.query(`update trip_notices set expires_at = now() - interval '1 minute' where kind = 'averia'`);
  assert.deepEqual((await rpc(db, "anon")("public_notices")).map((n) => n.kind), ["corte"]);
  // el ERP ve todo, con autor y estado
  const all = await call(ADMIN, "notice_list", { p_days: 3 });
  assert.equal(all.length, 3); assert.equal(all[0].active, true);
  // el público no puede publicar ni leer la tabla
  await assert.rejects(rpc(db, "anon")("notice_post", { ...trip, p_kind: "otro", p_message: "hola" }), /permission denied/);
  await assert.rejects(as(db, "anon", () => db.query(`select * from trip_notices`)), /permission denied/);
});

const sync = (who, args) => call(who, "guard_sync_sale", { p_route: "jj-hy", p_date: DAY, p_time: TIME, p_people: [], p_method: "efectivo", p_ref: "", p_price: null, ...args });
test("sin señal: la venta guardada en el celular se sube una sola vez, con boleto real; si el asiento se vendió en otro lado, va a otro libre", async () => {
  const soldAt = new Date(Date.now() - 20 * 60_000).toISOString();
  const a = await sync(GUARDA, { p_local: "cel-carlos-0001", p_from: 2, p_to: 3, p_seats: ["30"], p_people: [{ name: "Juan Sin Señal", doc: "30111222" }], p_sold_at: soldAt });
  assert.equal(a.tickets.length, 1); assert.equal(a.total, 4000); assert.deepEqual(a.moved, []);
  assert.equal((await rpc(db, "anon")("ticket_verify", { p_code: a.tickets[0].code })).valid, true, "el boleto real verifica");
  assert.match((await db.query(`select note from reservations where code = $1`, [a.code])).rows[0].note, /sin señal a las/);
  // la señal va y viene: se vuelve a mandar la misma venta y no se duplica nada
  const again = await sync(GUARDA, { p_local: "cel-carlos-0001", p_from: 2, p_to: 3, p_seats: ["30"], p_sold_at: soldAt });
  assert.equal(again.already, true); assert.equal(again.code, a.code); assert.equal(again.tickets[0].code, a.tickets[0].code);
  assert.equal((await db.query(`select count(*)::int n from payments where code = $1`, [a.code])).rows[0].n, 1);
  // mientras no había señal, la web vendió el 31 en un tramo que se cruza: el pasajero pasa a otro asiento libre
  await web("31", "confirmada", "PB-DDDDDD", 0, 3);
  const b = await sync(GUARDA, { p_local: "cel-carlos-0002", p_from: 2, p_to: 3, p_seats: ["31"], p_people: [{ name: "Ana Choque" }], p_sold_at: soldAt });
  assert.equal(b.moved.length, 1); assert.equal(b.moved[0].from, "31"); assert.notEqual(b.moved[0].to, "31"); assert.equal(b.moved[0].name, "Ana Choque");
  assert.equal(b.tickets[0].seat, b.moved[0].to);
  // hora del celular fuera del viaje, método sin señal no permitido, y un vendedor de mostrador no puede
  await assert.rejects(sync(GUARDA, { p_local: "cel-carlos-0003", p_from: 2, p_to: 3, p_seats: ["32"], p_sold_at: new Date(Date.now() - 2 * 86400e3).toISOString() }), err(/no corresponde a un viaje en curso/));
  await assert.rejects(sync(GUARDA, { p_local: "cel-carlos-0004", p_from: 2, p_to: 3, p_seats: ["32"], p_method: "mp_qr", p_sold_at: soldAt }), err(/Sin señal se cobra/));
  await assert.rejects(sync(ANA, { p_local: "cel-ana-0001", p_from: 0, p_to: 2, p_seats: ["33"], p_sold_at: soldAt }), err(/Solo los guardas/));
  // la caja del guarda suma lo vendido sin señal
  assert.ok((await call(GUARDA, "bol_day", { p_date: null, p_boleteria: null })).tickets.some((t) => t.code === a.tickets[0].code));
});
