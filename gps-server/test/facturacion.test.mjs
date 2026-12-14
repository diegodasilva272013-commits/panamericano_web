// Facturación por ventanilla (supabase/actualizar-2026-12-14b-facturacion-por-ventanilla.sql) sobre la réplica de producción:
// cada boletero ve solo su ventanilla y su caja, y todo lo que vende entra a la facturación general (Cobros y Finanzas de Gestión)
// separado por boletería, ventanilla, caja y forma de pago. Los cobros de una caja no se borran ni se cambian desde Gestión.
// Datos ficticios.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { replica, SQL } from "./replica.mjs";
import { as, rpc } from "./helpers.mjs";
import { cashByChannel, channelOf, cashIn } from "../../src/erp/model.js";

const U = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const ADMIN = U(1), ANA = U(2), BETO = U(3), TITO = U(4), COBRA = U(5);
const SS = "San Salvador de Jujuy";
const jujuyToday = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Argentina/Jujuy" }).format(new Date());
const plus = (d, n) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const DAY = plus(jujuyToday(), 3), TODAY = jujuyToday();
const CONTENT = {
  booking: { enabled: true, maxSeats: 6, daysAhead: 60, cutoffMinutes: 30, directOnly: true },
  routes: [{ id: "jj-lq", from: SS, to: "La Quiaca", stops: ["Tilcara", "Humahuaca", "La Quiaca"], times: ["09:30"], direct: ["09:30"],
    passes: { "09:30": { Tilcara: "10:55", Humahuaca: "11:30", "La Quiaca": "13:40" } },
    pairFares: { [SS]: { Tilcara: 9000, Humahuaca: 12000, "La Quiaca": 27000 }, Tilcara: { Humahuaca: 4500, "La Quiaca": 21000 } } }],
};
let db, W_A, W_B, W_T;
const pg = (a) => "{" + a.map((x) => `"${x}"`).join(",") + "}";
const fix = (args) => Object.fromEntries(Object.entries(args).map(([k, v]) => [k, Array.isArray(v) && k !== "p_people" ? pg(v) : v]));
const call = (who, fn, args = {}) => rpc(db, "authenticated", who)(fn, fix(args));
const sell = (who, a, b, seat, method = "efectivo") => call(who, "bol_sell", { p_route: "jj-lq", p_date: DAY, p_time: "09:30", p_from: a, p_to: b, p_seats: [seat], p_people: [], p_method: method, p_ref: method === "efectivo" ? "" : "OP-1", p_price: null });
const err = (re) => (e) => { if (!re.test(e.message)) throw new Error(`esperaba ${re}, vino: ${e.message}`); return true; };
const q = async (sql, args = []) => (await db.query(sql, args)).rows;

before(async () => {
  db = await replica();
  for (const f of ["actualizar-2026-12-13-usuarios-y-permisos.sql", "actualizar-2026-12-13b-auditoria.sql", "actualizar-2026-12-14-boleteria-operacion.sql",
    "actualizar-2026-12-14b-facturacion-por-ventanilla.sql"]) await db.exec(SQL(f));
  // dos veces: se puede volver a correr
  await db.exec(SQL("actualizar-2026-12-14b-facturacion-por-ventanilla.sql"));
  await db.exec(`grant select, insert, update, delete on public.payments to authenticated;`);
  for (const [id, mail] of [[ADMIN, "admin@x"], [ANA, "ana@boleteria.panamericano.app"], [BETO, "beto@boleteria.panamericano.app"], [TITO, "tito@boleteria.panamericano.app"], [COBRA, "cobra@x"]])
    await db.query(`insert into auth.users(id, email) values ($1, $2)`, [id, mail]);
  await db.query(`insert into admins(user_id, email) values ($1, 'admin@x')`, [ADMIN]);
  await db.query(`insert into staff(user_id, username, name, boleteria, role) values ($1, 'ana', 'Ana', $4, 'boleteria'), ($2, 'beto', 'Beto', $4, 'boleteria'), ($3, 'tito', 'Tito', 'Tilcara', 'boleteria')`, [ANA, BETO, TITO, SS]);
  await db.query(`insert into acc_users(user_id, login, name) values ($1, 'cobra@x', 'Carla Cobros')`, [COBRA]);
  await call(ADMIN, "acc_user_save", { p_user: COBRA, p_name: "Carla Cobros", p_roles: [], p_allow: ["cobros.editar", "finanzas.ver"], p_deny: [], p_note: "" });
  await db.query(`insert into site_content(id, data) values ('main', $1) on conflict (id) do update set data = excluded.data`, [JSON.stringify(CONTENT)]);
  W_A = (await call(ADMIN, "bol_window_save", { p_id: null, p_name: "Jujuy · Ventanilla 1", p_boleteria: SS, p_active: true })).id;
  W_B = (await call(ADMIN, "bol_window_save", { p_id: null, p_name: "Jujuy · Ventanilla 2", p_boleteria: SS, p_active: true })).id;
  W_T = (await call(ADMIN, "bol_window_save", { p_id: null, p_name: "Tilcara · Ventanilla 1", p_boleteria: "Tilcara", p_active: true })).id;
  for (const [w, u] of [[W_A, ANA], [W_B, BETO], [W_T, TITO]]) { await call(ADMIN, "bol_window_assign", { p_window: w, p_user: u, p_on: true }); await call(u, "bol_cash_open", { p_window: w, p_float: 0 }); }
});

test("cada boletero ve solo su ventanilla y su caja; la administración ve todas", async () => {
  await sell(ANA, 0, 3, "1"); await sell(ANA, 0, 1, "2", "mp_local");
  await sell(BETO, 0, 3, "3");
  await sell(TITO, 1, 2, "4");
  const hA = await call(ANA, "bol_history", {}), hB = await call(BETO, "bol_history", {}), hT = await call(TITO, "bol_history", {});
  assert.deepEqual([hA.length, hB.length, hT.length], [2, 1, 1]);
  assert.ok(hA.every((t) => t.window === "Jujuy · Ventanilla 1"));
  assert.equal((await call(ANA, "bol_cash_list", {})).length, 1, "Ana ve solo su caja");
  await assert.rejects(call(ANA, "bol_cash_detail", { p_session: (await call(BETO, "bol_cash_current")).id }), err(/otra persona/));
  assert.equal((await call(ADMIN, "bol_history", {})).length, 4);
  assert.equal((await call(ADMIN, "bol_cash_list", {})).length, 3);
  // los nombres de las ventanillas los ve quien ve cobros o finanzas; un boletero no
  assert.equal((await call(COBRA, "bol_window_names")).length, 3);
  assert.deepEqual(await call(ANA, "bol_window_names"), []);
});

test("todo entra a la facturación general separado por boletería, ventanilla, caja y forma de pago", async () => {
  const pays = (await q(`select * from payments where paid_at = $1::date`, [TODAY])).map((p) => ({ ...p, amount: +p.amount, paid_at: String(TODAY) }));
  assert.equal(pays.length, 4); assert.ok(pays.every((p) => p.window_id && p.cash_session_id && p.boleteria));
  const wins = new Map((await call(COBRA, "bol_window_names")).map((w) => [w.id, w]));
  const rows = cashByChannel(pays, TODAY, TODAY, wins);
  const pick = (w) => rows.find((r) => r.window === w);
  assert.deepEqual(pick("Jujuy · Ventanilla 1").by, { efectivo: 27000, mercadopago: 9000 });
  assert.equal(pick("Jujuy · Ventanilla 2").total, 27000);
  assert.equal(pick("Tilcara · Ventanilla 1").total, 4500); assert.equal(pick("Tilcara · Ventanilla 1").label, "Boletería Tilcara");
  assert.equal(rows.reduce((a, r) => a + r.total, 0), cashIn(pays, TODAY, TODAY).total, "la suma por ventanilla es el total general");
  // y cada caja da lo mismo que sus cobros en la facturación general
  for (const u of [ANA, BETO, TITO]) {
    const c = await call(u, "bol_cash_current"), mine = pays.filter((p) => p.cash_session_id === c.id);
    for (const [m, v] of Object.entries(c.totals.by_method || {})) {
      const net = mine.filter((p) => p.method === m).reduce((a, p) => a + (p.kind === "devolucion" ? -p.amount : p.amount), 0);
      assert.equal(+v.neto, net, `caja de ${u} · ${m}`);
    }
  }
  assert.equal(channelOf({ provider: "mercadopago" }).label, "Web (pago online)");
  assert.equal(channelOf({ note: "A bordo · Gus", boleteria: "A bordo" }).label, "A bordo");
});

test("un cobro de caja no se borra ni se cambia desde Gestión; se devuelve anulando el boleto", async () => {
  const [p] = await q(`select * from payments where window_id = $1 limit 1`, [W_B]);
  await assert.rejects(as(db, "authenticated", () => db.query(`delete from payments where id = $1`, [p.id]), COBRA), /CAJA:.*no se borra/);
  await assert.rejects(as(db, "authenticated", () => db.query(`update payments set amount = 1 where id = $1`, [p.id]), COBRA), /CAJA:.*no se cambia/);
  await assert.rejects(as(db, "authenticated", () => db.query(`insert into payments(code, kind, amount, method, cash_session_id) values ('PB-X', 'cobro', 10, 'efectivo', $1)`, [p.cash_session_id]), COBRA), /CAJA:/);
  // un cobro registrado a mano en Gestión se sigue pudiendo anular
  const [m] = (await as(db, "authenticated", () => db.query(`insert into payments(code, kind, amount, method) values ($1, 'cobro', 500, 'transferencia') returning id`, [p.code]), COBRA)).rows;
  await as(db, "authenticated", () => db.query(`delete from payments where id = $1`, [m.id]), COBRA);
  // la anulación del boleto deja la devolución en la caja de quien anula
  const t = (await call(BETO, "bol_history", {}))[0];
  await call(BETO, "bol_void", { p_ticket: t.code, p_reason: "el pasajero no viaja" });
  const dev = await q(`select * from payments where code = $1 and kind = 'devolucion'`, [t.sale ?? t.sale_code ?? p.code]);
  assert.equal(dev.length, 1); assert.equal(dev[0].window_id, W_B);
  assert.equal(+(await call(BETO, "bol_cash_current")).totals.cash_net, 0);
});
