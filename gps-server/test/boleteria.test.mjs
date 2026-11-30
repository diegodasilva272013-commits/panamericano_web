// Boletería centralizada: venta por vendedor, asientos compartidos con la web y con cupos externos, boletos firmados,
// anulación, caja del día y venta con QR de Mercado Pago. Todo contra el SQL real del proyecto.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { makeDb, as, rpc } from "./helpers.mjs";

const ADMIN = "11111111-1111-1111-1111-111111111111", JUJUY = "22222222-2222-2222-2222-222222222222", TILCARA = "33333333-3333-3333-3333-333333333333", OTRO = "44444444-4444-4444-4444-444444444444";
const jujuyToday = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Argentina/Jujuy" }).format(new Date());
const plus = (d, n) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const DAY = plus(jujuyToday(), 1); // mañana: la salida siempre está en el futuro
const CONTENT = {
  booking: { enabled: true, maxSeats: 6, daysAhead: 60, cutoffMinutes: 30 },
  routes: [{ id: "jj-lq", from: "San Salvador de Jujuy", to: "La Quiaca", stops: ["Purmamarca", "Tilcara", "Humahuaca"], times: ["10:00"], fares: { Tilcara: 5000, Humahuaca: 9000 } }],
};
let db;
// las listas de asientos van como lista de Postgres (text[]), no como JSON
const pgArr = (a) => (Array.isArray(a) ? "{" + a.map((x) => `"${x}"`).join(",") + "}" : a);
const fix = (args) => Object.fromEntries(Object.entries(args).map(([k, v]) => [k, k === "p_seats" ? pgArr(v) : v]));
const sell = (who, args) => rpc(db, "authenticated", who)("bol_sell", fix({ p_route: "jj-lq", p_date: DAY, p_time: "10:00", p_people: [], p_method: "efectivo", p_ref: "", ...args }));
const call = (who, fn, args = {}) => rpc(db, "authenticated", who)(fn, fix(args));
const verify = (code) => rpc(db, "anon")("ticket_verify", { p_code: code });
const taken = async () => (await rpc(db, "anon")("trip_info", { p_route: "jj-lq", p_date: DAY, p_time: "10:00" })).taken;
const err = (re) => (e) => re.test(e.message);

before(async () => {
  db = await makeDb();
  for (const f of ["boleteria.sql"]) await db.exec((await import("node:fs")).readFileSync(new URL(`../../supabase/${f}`, import.meta.url), "utf8"));
  await db.exec(`grant select on public.reservations, public.payments to authenticated;`);
  for (const [id, email] of [[ADMIN, "admin@x"], [JUJUY, "ana@boleteria"], [TILCARA, "tito@boleteria"], [OTRO, "otro@x"]]) await db.query(`insert into auth.users values ($1, $2)`, [id, email]);
  await db.query(`insert into admins(user_id, email) values ($1, 'admin@x')`, [ADMIN]);
  await db.query(`insert into staff(user_id, username, name, boleteria) values ($1, 'ana', 'Ana', 'San Salvador de Jujuy'), ($2, 'tito', 'Tito', 'Tilcara')`, [JUJUY, TILCARA]);
  await db.query(`insert into site_content(id, data) values ('main', $1)`, [JSON.stringify(CONTENT)]);
});

test("el vendedor de Jujuy vende en efectivo: queda confirmada, cobrada y con un boleto firmado por asiento", async () => {
  const r = await sell(JUJUY, { p_from: 0, p_to: 2, p_seats: ["1", "2"], p_people: [{ name: "Juan Pérez", doc: "30111222" }] });
  assert.equal(r.total, 10000);
  assert.equal(r.tickets.length, 2);
  assert.match(r.tickets[0].code, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.notEqual(r.tickets[0].code, r.tickets[1].code);
  assert.equal(r.tickets[0].name, "Juan Pérez");
  assert.equal(r.tickets[1].name, "Pasajero", "nombre y DNI son opcionales");
  assert.equal(r.tickets[0].seller, "Ana", "el boleto dice quién lo vendió");
  const v = await verify(r.tickets[0].code);
  assert.equal(v.valid, true);
  assert.equal(v.initials, "J. P.");
  assert.equal(v.doc, "•••222");
  assert.equal(v.seat, "1");
  const pay = (await db.query(`select * from payments where code = $1`, [r.code])).rows;
  assert.equal(pay.length, 1); assert.equal(+pay[0].amount, 10000); assert.equal(pay[0].method, "efectivo"); assert.equal(pay[0].boleteria, "San Salvador de Jujuy");
});

test("cada vendedor vende solo lo que sube en su boletería; un usuario sin permiso no vende; el público no puede llamar", async () => {
  await assert.rejects(sell(TILCARA, { p_from: 0, p_to: 2, p_seats: ["5"] }), err(/PERMISO:Desde la boletería de Tilcara/));
  await assert.rejects(sell(OTRO, { p_from: 0, p_to: 2, p_seats: ["5"] }), err(/PERMISO/));
  await assert.rejects(rpc(db, "anon")("bol_sell", fix({ p_route: "jj-lq", p_date: DAY, p_time: "10:00", p_from: 0, p_to: 2, p_seats: ["5"], p_people: [] })), err(/permission denied/));
  // el vendedor no ve las reservas ni los boletos directamente (solo por sus funciones)
  assert.equal((await as(db, "authenticated", () => db.query(`select * from reservations`), JUJUY)).rows.length, 0);
  assert.equal((await as(db, "authenticated", () => db.query(`select * from tickets`), JUJUY)).rows.length, 0);
});

test("el mismo asiento se comparte por tramos entre boleterías y con la web, sin venderse dos veces", async () => {
  // asiento 1 está vendido Jujuy -> Tilcara; Tilcara -> Humahuaca está libre
  const t = await sell(TILCARA, { p_from: 2, p_to: 3, p_seats: ["1"] });
  assert.equal(t.total, 4000);
  await assert.rejects(sell(JUJUY, { p_from: 0, p_to: 3, p_seats: ["2"] }), err(/SEAT_TAKEN:2/));
  await assert.rejects(rpc(db, "anon")("book_seats", fix({ p_route: "jj-lq", p_date: DAY, p_time: "10:00", p_from: 0, p_to: 1, p_seats: ["1"], p_people: [{ name: "Ana Web", doc: "12345678" }], p_phone: "3884000000", p_email: "" })), err(/SEAT_TAKEN:1/));
});

test("precio: con tarifa publicada se usa SIEMPRE esa (aunque el vendedor mande otro); sin tarifa, lo escribe el vendedor y queda marcado a mano con su nombre", async () => {
  // con tarifa publicada (Jujuy → Tilcara = 5000): el precio escrito se ignora
  const r = await sell(JUJUY, { p_from: 0, p_to: 2, p_seats: ["7"], p_price: 1 });
  assert.equal(r.total, 5000); assert.equal(r.manual_price, false); assert.equal(r.tickets[0].manual, false);
  // sin tarifa publicada (Jujuy → Purmamarca): hay que escribir el precio, y no cualquiera
  await assert.rejects(sell(JUJUY, { p_from: 0, p_to: 1, p_seats: ["8"] }), err(/PRECIO:Este tramo no tiene tarifa publicada: escribí el precio/));
  await assert.rejects(sell(JUJUY, { p_from: 0, p_to: 1, p_seats: ["8"], p_price: 0 }), err(/PRECIO:/));
  await assert.rejects(sell(JUJUY, { p_from: 0, p_to: 1, p_seats: ["8"], p_price: 99999999 }), err(/PRECIO:/));
  const m = await sell(JUJUY, { p_from: 0, p_to: 1, p_seats: ["40", "41"], p_price: 2500 });
  assert.equal(m.manual_price, true); assert.equal(m.total, 5000);
  assert.equal(m.tickets.length, 2); assert.ok(m.tickets.every((t) => t.manual === true && Number(t.price) === 2500));
  // queda registrado quién lo escribió y se ve marcado en la reserva
  const note = (await db.query(`select note from reservations where code = $1 limit 1`, [m.code])).rows[0].note;
  assert.match(note, /Precio escrito a mano en boletería por Ana/);
  const pay = (await db.query(`select amount from payments where code = $1`, [m.code])).rows[0];
  assert.equal(Number(pay.amount), 5000);
  // el boleto verifica igual y la caja del día lo marca
  assert.equal((await verify(m.tickets[0].code)).valid, true);
  const day = await call(JUJUY, "bol_day", { p_date: null, p_boleteria: null });
  assert.ok(day.tickets.some((t) => t.code === m.tickets[0].code && t.manual === true));
  assert.ok(day.tickets.some((t) => t.code === r.tickets[0].code && t.manual === false));
});

test("en una parada intermedia se vende hasta que el coche pasa, según el horario de paso publicado en el panel", async (t) => {
  const now = new Date(Date.now() - 3 * 3600e3), hh = now.getUTCHours();
  if (hh < 4) return t.skip("cerca de medianoche en Jujuy");
  const past = `${String(hh - 3).padStart(2, "0")}:00`; // salió del origen hace 3 o 4 horas
  const data = { ...CONTENT, routes: [...CONTENT.routes,
    { id: "ya-paso", from: "San Salvador de Jujuy", to: "Humahuaca", stops: ["Tilcara", "Humahuaca"], times: [past], fares: { Tilcara: 5000, Humahuaca: 9000 }, minutes: { Tilcara: 60, Humahuaca: 120 } },
    { id: "por-pasar", from: "San Salvador de Jujuy", to: "Humahuaca", stops: ["Tilcara", "Humahuaca"], times: [past], fares: { Tilcara: 5000, Humahuaca: 9000 }, minutes: { Tilcara: 300, Humahuaca: 360 } }] };
  await db.query(`update site_content set data = $1 where id = 'main'`, [JSON.stringify(data)]);
  const today = jujuyToday();
  await assert.rejects(rpc(db, "authenticated", TILCARA)("bol_sell", fix({ p_route: "ya-paso", p_date: today, p_time: past, p_from: 1, p_to: 2, p_seats: ["3"], p_people: [], p_method: "efectivo", p_ref: "" })), err(/ya pasó por esa parada/));
  const r = await rpc(db, "authenticated", TILCARA)("bol_sell", fix({ p_route: "por-pasar", p_date: today, p_time: past, p_from: 1, p_to: 2, p_seats: ["3"], p_people: [], p_method: "efectivo", p_ref: "" }));
  assert.equal(r.total, 4000);
  await db.query(`update site_content set data = $1 where id = 'main'`, [JSON.stringify(CONTENT)]);
});

test("Mercado Pago del local: exige número de operación y queda registrado", async () => {
  await assert.rejects(sell(JUJUY, { p_from: 0, p_to: 2, p_seats: ["9"], p_method: "mp_local" }), err(/número de operación/));
  const r = await sell(JUJUY, { p_from: 0, p_to: 2, p_seats: ["9"], p_method: "mp_local", p_ref: "123456789" });
  const p = (await db.query(`select method, ref from payments where code = $1`, [r.code])).rows[0];
  assert.deepEqual(p, { method: "mercadopago", ref: "123456789" });
  assert.equal(r.tickets[0].method, "mercadopago");
});

test("QR de Mercado Pago de la venta: el asiento queda retenido, y al confirmarse el pago se emiten los boletos", async () => {
  const r = await sell(JUJUY, { p_from: 0, p_to: 2, p_seats: ["11"], p_method: "mp_qr" });
  assert.equal(r.pending, true); assert.equal(r.tickets.length, 0);
  assert.ok((await taken()).some((s) => s.seat === "11"), "retenido mientras paga");
  assert.equal((await call(JUJUY, "bol_issue", { p_code: r.code })).state, "pendiente");
  // el aviso de Mercado Pago llega al servidor y registra el cobro
  const reg = await rpc(db, "service_role")("pay_register", { p_code: r.code, p_provider: "mercadopago", p_ref: "MP-1", p_kind: "cobro", p_amount: 5000, p_method: "mercadopago", p_note: "", p_confirm: true });
  assert.equal(reg.confirmed, true);
  const i = await call(JUJUY, "bol_issue", { p_code: r.code });
  assert.equal(i.state, "pagada"); assert.equal(i.tickets.length, 1);
  assert.equal((await call(JUJUY, "bol_issue", { p_code: r.code })).tickets[0].code, i.tickets[0].code, "reimprimir no genera otro boleto");
  // si no paga, el vendedor lo libera y el asiento vuelve a estar a la venta
  const q = await sell(JUJUY, { p_from: 0, p_to: 2, p_seats: ["12"], p_method: "mp_qr" });
  assert.equal((await call(JUJUY, "bol_cancel_pending", { p_code: q.code })).released, 1);
  assert.ok(!(await taken()).some((s) => s.seat === "12"));
});

test("un boleto adulterado no pasa la verificación y uno inventado tampoco", async () => {
  const r = await sell(JUJUY, { p_from: 0, p_to: 2, p_seats: ["14"], p_people: [{ name: "Rosa Díaz", doc: "25999888" }] });
  const code = r.tickets[0].code;
  assert.equal((await verify(code)).valid, true);
  await db.query(`update tickets set seat = '15' where code = $1`, [code]); // alguien cambia el asiento en la base o en papel
  const v = await verify(code);
  assert.equal(v.valid, false); assert.equal(v.reason, "firma");
  await db.query(`update tickets set seat = '14' where code = $1`, [code]);
  assert.equal((await verify("ABCD-EFGH-JKMN")).reason, "no_existe");
  assert.equal((await verify("hola")).reason, "formato");
});

test("anular: libera el asiento, devuelve en la caja y el boleto deja de ser válido; otra boletería no puede anularlo", async () => {
  const r = await sell(JUJUY, { p_from: 0, p_to: 2, p_seats: ["20"] });
  const code = r.tickets[0].code;
  await assert.rejects(call(TILCARA, "bol_void", { p_ticket: code, p_reason: "error" }), err(/otra boletería/));
  await assert.rejects(call(JUJUY, "bol_void", { p_ticket: code, p_reason: "" }), err(/motivo/));
  const v = await call(JUJUY, "bol_void", { p_ticket: code, p_reason: "El pasajero no viaja" });
  assert.equal(v.voided, true);
  assert.equal(v.voided_by, "Ana", "y quién lo anuló");
  assert.ok(v.voided_at, "y cuándo");
  assert.equal((await verify(code)).reason, "anulado");
  assert.ok(!(await taken()).some((s) => s.seat === "20"), "el asiento vuelve a la venta");
  const day = await call(JUJUY, "bol_day", { p_date: null, p_boleteria: null });
  assert.equal(day.boleteria, "San Salvador de Jujuy");
  // efectivo: 10000 + 5000 (7) + 5000 (venta con precio a mano) + 5000 (20) - 5000 (anulado) + 5000 (14) = 25000
  assert.equal(+day.cash.efectivo, 25000);
  assert.equal(+day.cash.mercadopago, 10000);
  assert.ok(day.tickets.some((t) => t.code === code && t.voided));
});

test("cupo para una plataforma externa: aparta 10 asientos en todos los canales y se pueden devolver", async () => {
  await assert.rejects(call(JUJUY, "quota_assign", { p_route: "jj-lq", p_date: DAY, p_time: "10:00", p_platform: "Plataforma X", p_count: 10, p_seats: null, p_note: "" }), err(/Solo la administración/));
  const q = await call(ADMIN, "quota_assign", { p_route: "jj-lq", p_date: DAY, p_time: "10:00", p_platform: "Plataforma X", p_count: 10, p_seats: null, p_note: "" });
  assert.equal(q.seats.length, 10);
  assert.deepEqual(q.seats.slice(0, 3), ["44", "43", "42"], "se toman desde el fondo del coche");
  await assert.rejects(sell(JUJUY, { p_from: 0, p_to: 2, p_seats: ["44"] }), err(/SEAT_TAKEN:44/));
  const rel = await call(ADMIN, "quota_release", { p_code: q.code, p_seats: ["44", "43", "42"] });
  assert.equal(rel.released, 3);
  const r = await sell(JUJUY, { p_from: 0, p_to: 2, p_seats: ["44"] });
  assert.equal(r.tickets.length, 1);
  // con asientos elegidos: todos o ninguno
  await assert.rejects(call(ADMIN, "quota_assign", { p_route: "jj-lq", p_date: DAY, p_time: "10:00", p_platform: "Otra", p_count: 2, p_seats: ["30", "1"], p_note: "" }), err(/SEAT_TAKEN:1/));
  assert.ok(!(await taken()).some((s) => s.seat === "30"));
});

test("endurecimiento: sin iniciar sesión no se puede ni mirar las tablas con datos personales o de plata (aunque el hosting les dé permisos por defecto)", async () => {
  const sql = (await import("node:fs")).readFileSync(new URL("../../supabase/boleteria.sql", import.meta.url), "utf8");
  const tablas = ["staff", "tickets", "reservations", "payments", "expenses", "closed_trips", "admins", "site_content_history"];
  await db.exec(`grant all on ${tablas.map((t) => "public." + t).join(", ")} to anon`);   // lo que Supabase da por defecto
  await db.exec(sql);                                                                    // el archivo se puede volver a correr
  for (const t of tablas) assert.equal((await db.query(`select has_table_privilege('anon', 'public.${t}', 'select') as p`)).rows[0].p, false, t);
  // la web pública sigue funcionando por sus funciones y por el contenido
  assert.deepEqual((await rpc(db, "anon")("trip_info", { p_route: "jj-lq", p_date: DAY, p_time: "10:00" })).closed, false);
});
