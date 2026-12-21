// Operación diaria de la boletería (supabase/actualizar-2026-12-14-boleteria-operacion.sql) contra una copia de la base de
// producción (replica.mjs + usuarios y permisos + auditoría): las pruebas de aceptación del documento de implementación.
// Todo con datos ficticios. Lo que estas pruebas NO cubren (impresoras reales, corte de internet en una PC real) está en
// docs/BOLETERIA-OPERACION.md.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { replica, SQL } from "./replica.mjs";
import { as, rpc } from "./helpers.mjs";

const U = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const ADMIN = U(1), ANA = U(2), BETO = U(3), PERI = U(4), AUTORIZA = U(5), GUARDA = U(6);
const jujuyToday = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Argentina/Jujuy" }).format(new Date());
const plus = (d, n) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const DAY = plus(jujuyToday(), 3);
const SS = "San Salvador de Jujuy";
const CONTENT = {
  booking: { enabled: true, maxSeats: 6, daysAhead: 60, cutoffMinutes: 30, directOnly: true },
  routes: [
    { id: "jj-lq", from: SS, to: "La Quiaca", stops: ["Tilcara", "Humahuaca", "La Quiaca"], pre: ["Perico"],
      times: ["00:15", "02:15", "09:30", "10:45", "14:15", "20:10"], direct: ["00:15", "02:15", "09:30", "20:10"], retired: ["10:45", "14:15"],
      passes: { "00:15": { Perico: "23:15", Tilcara: "01:45", Humahuaca: "02:15", "La Quiaca": "04:45" }, "02:15": { Perico: "00:15", Tilcara: "03:45", Humahuaca: "04:15", "La Quiaca": "06:50" } },
      fares: { Tilcara: 5000, Humahuaca: 9000, "La Quiaca": 15000 }, pairFares: { Perico: { "La Quiaca": 17000 }, [SS]: { "La Quiaca": 15000 } } },
    { id: "lq-jj", from: "La Quiaca", to: SS, stops: ["Humahuaca", "Tilcara", SS], times: ["14:15", "17:00"], direct: ["14:15"], fares: { [SS]: 15000 } },
  ],
};
let db, W_A, W_B, W_PE;
const pg = (a) => "{" + a.map((x) => `"${x}"`).join(",") + "}";
// listas de texto o uuid van como lista de Postgres; las de objetos (y p_people) como JSON
const isJson = (k, v) => k === "p_people" || v.some((x) => x !== null && typeof x === "object");
const fix = (args) => Object.fromEntries(Object.entries(args).map(([k, v]) => [k, Array.isArray(v) && !isJson(k, v) ? pg(v) : v]));
const call = (who, fn, args = {}) => rpc(db, "authenticated", who)(fn, fix(args));
const sell = (who, args) => call(who, "bol_sell", { p_route: "jj-lq", p_date: DAY, p_time: "09:30", p_from: 0, p_to: 3, p_people: [], p_method: "efectivo", p_ref: "", ...args });
const err = (re) => (e) => { if (!re.test(e.message)) throw new Error(`esperaba ${re}, vino: ${e.message}`); return true; };
const q = async (sql, args = []) => (await db.query(sql, args)).rows;
const setContent = (c) => db.query(`update site_content set data = $1 where id = 'main'`, [JSON.stringify(c)]);

before(async () => {
  db = await replica();
  for (const f of ["actualizar-2026-12-13-usuarios-y-permisos.sql", "actualizar-2026-12-13b-auditoria.sql", "actualizar-2026-12-14-boleteria-operacion.sql"]) await db.exec(SQL(f));
  await db.exec(`grant select on public.reservations, public.payments, public.tickets to authenticated;`);
  const people = [[ADMIN, "admin@x"], [ANA, "ana@boleteria.panamericano.app"], [BETO, "beto@boleteria.panamericano.app"], [PERI, "peri@boleteria.panamericano.app"],
    [AUTORIZA, "aurora@x"], [GUARDA, "gus@boleteria.panamericano.app"]];
  for (const [id, email] of people) await db.query(`insert into auth.users(id, email) values ($1, $2)`, [id, email]);
  await db.query(`insert into admins(user_id, email) values ($1, 'admin@x')`, [ADMIN]);
  await db.query(`insert into staff(user_id, username, name, boleteria, role) values ($1, 'ana', 'Ana', $5, 'boleteria'), ($2, 'beto', 'Beto', $5, 'boleteria'),
    ($3, 'peri', 'Pedro', 'Perico', 'boleteria'), ($4, 'gus', 'Gus', 'A bordo', 'guarda')`, [ANA, BETO, PERI, GUARDA, SS]);
  await db.query(`insert into acc_users(user_id, login, name) values ($1, 'aurora@x', 'Aurora Autoriza')`, [AUTORIZA]);
  await call(ADMIN, "acc_user_save", { p_user: AUTORIZA, p_name: "Aurora Autoriza", p_roles: [], p_allow: ["boleteria.descuentos"], p_deny: [], p_note: "" });
  await db.query(`insert into site_content(id, data) values ('main', $1)`, [JSON.stringify(CONTENT)]);
  // ventanillas: dos en la terminal de Jujuy y una en Perico, las arma la administración
  W_A = (await call(ADMIN, "bol_window_save", { p_id: null, p_name: "Jujuy · Ventanilla 1", p_boleteria: SS, p_active: true })).id;
  W_B = (await call(ADMIN, "bol_window_save", { p_id: null, p_name: "Jujuy · Ventanilla 2", p_boleteria: SS, p_active: true })).id;
  W_PE = (await call(ADMIN, "bol_window_save", { p_id: null, p_name: "Perico · Ventanilla 1", p_boleteria: "Perico", p_active: true })).id;
  for (const [w, u] of [[W_A, ANA], [W_B, BETO], [W_PE, PERI]]) await call(ADMIN, "bol_window_assign", { p_window: w, p_user: u, p_on: true });
});

// ------------------------------------------------------------------------------------------ cajas
test("sin caja abierta no se vende; cada uno abre su caja en una ventanilla asignada (no en otra)", async () => {
  await assert.rejects(sell(ANA, { p_seats: ["1"] }), err(/^CAJA:/));
  await assert.rejects(call(ANA, "bol_cash_open", { p_window: W_B, p_float: 1000 }), err(/PERMISO:No estás asignado/));
  const c = await call(ANA, "bol_cash_open", { p_window: W_A, p_float: 1000 });
  assert.equal(c.window, "Jujuy · Ventanilla 1"); assert.equal(+c.opening_float, 1000); assert.equal(c.open, true);
  await assert.rejects(call(ANA, "bol_cash_open", { p_window: W_A, p_float: 0 }), err(/Ya tenés una caja abierta/));
  await call(BETO, "bol_cash_open", { p_window: W_B, p_float: 500 });
  await call(PERI, "bol_cash_open", { p_window: W_PE, p_float: 0 });
  const me = await call(ANA, "bol_me");
  assert.equal(me.window, "Jujuy · Ventanilla 1"); assert.ok(me.caja);
});

// ------------------------------------------------------------------------------------- venta e impresión
test("venta con impresión cancelada o impresora desconectada: el boleto queda emitido y cobrado una sola vez; reimprimir da el mismo número", async () => {
  const r = await sell(ANA, { p_seats: ["1", "2"], p_people: [{ name: "Juan Prueba", doc: "30111222" }] });
  assert.equal(r.tickets.length, 2); assert.equal(+r.total, 30000);
  // la venta existe y está cobrada ANTES de cualquier impresión
  const pays = await q(`select * from payments where code = $1`, [r.code]);
  assert.equal(pays.length, 1); assert.equal(+pays[0].amount, 30000); assert.ok(pays[0].cash_session_id, "el cobro está en la caja");
  assert.equal(r.tickets[0].prints, 0); assert.equal(r.tickets[0].printed, false); assert.equal(r.tickets[0].print_state, "sin_pedido");
  // se abrió el diálogo y se canceló / la impresora falló: abrir el diálogo NO lo marca impreso
  const pedido = await call(ANA, "bol_print_log", { p_tickets: r.tickets.map((t) => t.code), p_kind: "pedido" });
  assert.equal(pedido[0].printed, false); assert.equal(pedido[0].print_state, "pedido"); assert.equal(pedido[0].prints, 1);
  await call(ANA, "bol_print_log", { p_tickets: [r.tickets[0].code], p_kind: "no_salio" });
  // desde el historial, con el mismo número, sin otra venta ni otro cobro
  const hist = await call(ANA, "bol_history", { p_q: r.tickets[0].code });
  assert.equal(hist.length, 1); assert.equal(hist[0].print_state, "no_salio");
  const again = await call(ANA, "bol_reprint", { p_ticket: r.tickets[0].code });
  assert.equal(again.code, r.tickets[0].code);
  await call(ANA, "bol_print_log", { p_tickets: [again.code], p_kind: "pedido", p_reprint: true });
  const ok = await call(ANA, "bol_print_log", { p_tickets: [again.code], p_kind: "salio", p_reprint: true });
  assert.equal(ok[0].printed, true);
  assert.equal((await q(`select count(*) from payments where code = $1`, [r.code]))[0].count, 1, "un solo movimiento de caja");
  assert.equal((await q(`select count(*) from tickets where sale_code = $1`, [r.code]))[0].count, 2, "los mismos dos boletos");
  assert.equal((await q(`select count(*) from reservations where code = $1`, [r.code]))[0].count, 2);
});

test("el boletero no puede alterar el precio ni aplicar un descuento sin autorización", async () => {
  const r = await sell(ANA, { p_seats: ["3"], p_price: 1 });
  assert.equal(+r.total, 15000, "con tarifa publicada se ignora el precio escrito");
  const fake = "00000000-0000-0000-0000-0000000000aa";
  await assert.rejects(sell(ANA, { p_seats: ["4"], p_discount: fake }), err(/^DESCUENTO:/));
  // tampoco puede escribir directo en las tablas
  await assert.rejects(as(db, "authenticated", () => db.query(`update payments set amount = 1`), ANA), /permission denied/);
  await assert.rejects(as(db, "authenticated", () => db.query(`insert into bol_discount_requests(ref) values ('x')`), ANA), /permission denied/);
});

test("estadísticas: cuenta asientos por motivo, agrupa variantes y conserva los liberados sin contarlos como ventas", async () => {
  await db.exec(SQL("actualizar-2026-12-18-estadisticas-bloqueos.sql"));
  // Otro viaje para no alterar los asientos usados en los demás ensayos.
  const args = { p_route: "jj-lq", p_date: plus(DAY, 1), p_time: "09:30", p_from: 0, p_to: 3 };
  const block = (p_seats, p_reason) => call(ANA, "bol_block", { ...args, p_seats, p_reason });
  const a = await block(["1", "2"], "ABONO DOCENTE");
  await block(["3"], "abono  docente");
  await block(["4"], "BEGUP");
  await block(["5"], "DISCAPACIDAD");
  await block(["6"], "Equipo técnico");
  await block(["7"], "equipo   técnico");
  await block(["8"], "");
  await block(["9"], "Fuera del rango");
  await call(ANA, "bol_unblock", { p_blocks: [a.blocks[0].id] });
  await q(`update bol_seat_blocks set blocked_at = case when seat = '9'
    then timestamptz '2026-12-18 03:00:00+00' else timestamptz '2026-12-18 02:59:59+00' end
    where trip_date = $1 and trip_time = '09:30' and route_id = 'jj-lq'`, [args.p_date]);
  const dates = { p_from: "2026-12-17", p_to: "2026-12-17" };
  const rows = await call(ADMIN, "bol_block_stats", dates);
  assert.deepEqual(new Map(rows.map((r) => [r.reason?.toUpperCase() ?? null, [r.blocked, r.released]])), new Map([
    ["ABONO DOCENTE", [3, 1]], ["BEGUP", [1, 0]], ["DISCAPACIDAD", [1, 0]], ["EQUIPO TÉCNICO", [2, 0]], [null, [1, 0]],
  ]));
  assert.deepEqual(await call(ADMIN, "bol_block_stats", { p_from: "2026-12-15", p_to: "2026-12-15" }), []);
  await assert.rejects(call(ADMIN, "bol_block_stats", { ...dates, p_to: "2026-12-16" }), err(/^DATOS:/));
  await assert.rejects(call(ANA, "bol_block_stats", dates), err(/^PERMISO:/));
  await assert.rejects(rpc(db, "anon")("bol_block_stats", dates), /permission denied/);
  assert.equal((await q("select count(*) from payments where code = $1", [a.code]))[0].count, 0);
  assert.equal((await q("select count(*) from tickets where sale_code = $1", [a.code]))[0].count, 0);
});

// --------------------------------------------------------------------------------------------- horarios
test("solo directos: las salidas retiradas no se venden, los tramos sin tarifa en la planilla tampoco (sin planilla, solo terminal a terminal), y la vuelta de las 14:15 sigue", async () => {
  await assert.rejects(sell(ANA, { p_time: "10:45", p_seats: ["5"] }), err(/fue retirada/));
  await assert.rejects(sell(ANA, { p_time: "14:15", p_seats: ["5"] }), err(/fue retirada/));
  await assert.rejects(sell(ANA, { p_to: 1, p_seats: ["5"] }), err(/tramos de la planilla/));
  // la web tampoco
  await assert.rejects(rpc(db, "anon")("book_seats", fix({ p_route: "jj-lq", p_date: DAY, p_time: "10:45", p_from: 0, p_to: 3, p_seats: ["5"], p_people: [{ name: "Ana Web", doc: "12345678" }], p_phone: "3884000000", p_email: "" })), err(/fue retirada/));
  await assert.rejects(rpc(db, "anon")("book_seats", fix({ p_route: "jj-lq", p_date: DAY, p_time: "09:30", p_from: 0, p_to: 1, p_seats: ["5"], p_people: [{ name: "Ana Web", doc: "12345678" }], p_phone: "3884000000", p_email: "" })), err(/tramos de la planilla/));
  // la vuelta no tiene planilla de tarifas por tramo: ahí vale terminal a terminal
  assert.match((await q(`select public.bol_offer_error(public.bol_route('lq-jj'), '14:15', 1, 3, 'boleteria') as e`))[0].e, /terminal a terminal/);
  // la salida de vuelta de La Quiaca de las 14:15 es otro recorrido: no se toca por coincidir con una hora retirada de la ida
  const off = (await q(`select public.bol_offer_error(public.bol_route('lq-jj'), '14:15', 0, 3, 'web') as e`))[0].e;
  assert.equal(off, null, "la vuelta 14:15 se ofrece");
  const off17 = (await q(`select public.bol_offer_error(public.bol_route('lq-jj'), '17:00', 0, 3, 'web') as e`))[0].e;
  assert.match(off17, /no lo es/, "la vuelta 17:00 no es directa");
  // los directos existentes siguen
  for (const t of ["00:15", "02:15", "09:30", "20:10"]) assert.equal((await q(`select public.bol_offer_error(public.bol_route('jj-lq'), $1, 0, 3, 'boleteria') as e`, [t]))[0].e, null, t);
});

test("Perico 23:15 del día anterior y San Salvador 00:15 son el mismo viaje: comparten inventario; Perico 00:15 va con las 02:15", async () => {
  const p = await sell(PERI, { p_time: "00:15", p_from: -1, p_to: 3, p_seats: ["10"], p_people: [{ name: "Pía Perico", doc: "40111222" }] });
  assert.equal(p.tickets[0].from, "Perico"); assert.equal(p.tickets[0].to, "La Quiaca"); assert.equal(+p.total, 17000);
  assert.equal(String(p.tickets[0].date).slice(0, 10), DAY, "el boleto guarda el viaje (fecha y hora del origen en Jujuy)");
  const board = (await q(`select public.bol_offset(public.bol_route('jj-lq'), '00:15', -1) as m`))[0].m;
  assert.equal(board, -60, "sube 60 minutos antes: 23:15 del día anterior");
  assert.equal((await q(`select public.bol_offset(public.bol_route('jj-lq'), '02:15', -1) as m`))[0].m, -120, "00:15 del mismo día (planilla 2026)");
  // desde Jujuy ese asiento ya no está en ese viaje (el tramo se cruza)
  await assert.rejects(sell(ANA, { p_time: "00:15", p_seats: ["10"] }), err(/SEAT_TAKEN:10/));
  // en el viaje de las 02:15 el mismo número de asiento es otro inventario
  const otro = await sell(ANA, { p_time: "02:15", p_seats: ["10"] });
  assert.equal(otro.tickets.length, 1);
  // Jujuy no vende desde Perico ni Perico desde Jujuy
  await assert.rejects(sell(ANA, { p_time: "00:15", p_from: -1, p_seats: ["11"] }), err(/PERMISO:Desde la boletería de San Salvador de Jujuy/));
  await assert.rejects(sell(PERI, { p_time: "09:30", p_from: -1, p_seats: ["11"] }), err(/no sale de Perico/));
});

// ---------------------------------------------------------------------------------------------- bloqueos
test("un boletero de turno bloquea sin ser administrador: queda registrado, deja de ofrecerse, sin boleto, venta ni caja", async () => {
  const before = (await call(ANA, "bol_cash_current")).totals;
  const b = await call(ANA, "bol_block", { p_route: "jj-lq", p_date: DAY, p_time: "09:30", p_from: 0, p_to: 3, p_seats: ["20", "21"], p_reason: "Pasajero con movilidad reducida" });
  assert.equal(b.blocks.length, 2);
  const after = (await call(ANA, "bol_cash_current")).totals;
  assert.deepEqual(after, before, "la caja no cambia");
  assert.equal((await q(`select count(*) from tickets t join reservations r on r.id = t.reservation_id where r.code = $1`, [b.code]))[0].count, 0);
  assert.equal((await q(`select count(*) from payments where code = $1`, [b.code]))[0].count, 0);
  // otra ventanilla lo ve bloqueado (sin datos de quién), no lo puede vender ni bloquear; la web tampoco
  const st = await call(BETO, "bol_trip_state", { p_route: "jj-lq", p_date: DAY, p_time: "09:30" });
  const s20 = st.taken.find((t) => t.seat === "20");
  assert.equal(s20.kind, "bloqueado"); assert.equal(s20.block, undefined, "Beto no ve el bloqueo de Ana como propio");
  assert.deepEqual(Object.keys(s20).sort(), ["from", "kind", "seat", "to"], "sin pasajero, importe, caja ni usuario");
  await assert.rejects(sell(BETO, { p_seats: ["20"] }), err(/SEAT_TAKEN:20/));
  await assert.rejects(call(BETO, "bol_block", { p_route: "jj-lq", p_date: DAY, p_time: "09:30", p_from: 0, p_to: 3, p_seats: ["21"] }), err(/SEAT_TAKEN:21/));
  // un asiento vendido no pasa a bloqueado
  await assert.rejects(call(BETO, "bol_block", { p_route: "jj-lq", p_date: DAY, p_time: "09:30", p_from: 0, p_to: 3, p_seats: ["1"] }), err(/SEAT_TAKEN:1/));
  // libera quien lo bloqueó (Beto no puede); al liberar vuelve a estar disponible
  const mine = (await call(ANA, "bol_trip_state", { p_route: "jj-lq", p_date: DAY, p_time: "09:30" })).taken.find((t) => t.seat === "20");
  assert.equal(mine.mine, true);
  await assert.rejects(call(BETO, "bol_unblock", { p_blocks: [mine.block] }), err(/lo bloqueó otra persona/));
  assert.equal((await call(ANA, "bol_unblock", { p_blocks: [mine.block], p_note: "llegó el pasajero" })).released, 1);
  const s = await sell(BETO, { p_seats: ["20"] });
  assert.equal(s.tickets[0].seat, "20");
  const log = (await q(`select * from bol_seat_blocks where id = $1`, [mine.block]))[0];
  assert.equal(log.blocked_by, ANA); assert.equal(log.released_by, ANA); assert.ok(log.released_at); assert.equal(log.boleteria, SS); assert.equal(log.window_id, W_A);
});

// ------------------------------------------------------------------------------------------- ventanillas
test("la ventanilla B no ve ni opera ventas, cajas ni reportes de la A, aunque tenga el número", async () => {
  const a = await sell(ANA, { p_seats: ["30"], p_people: [{ name: "Privado Uno", doc: "22333444" }] });
  const code = a.tickets[0].code;
  assert.equal((await call(BETO, "bol_history", { p_q: code })).length, 0);
  assert.equal((await call(BETO, "bol_history", { p_q: "Privado" })).length, 0);
  await assert.rejects(call(BETO, "bol_reprint", { p_ticket: code }), err(/No existe ese boleto en tu ventanilla/));
  await assert.rejects(call(BETO, "bol_void", { p_ticket: code, p_reason: "prueba" }), err(/otra ventanilla/));
  await assert.rejects(call(BETO, "bol_print_log", { p_tickets: [code], p_kind: "salio" }), err(/otra ventanilla/));
  const cajaA = (await call(ANA, "bol_cash_current")).id;
  await assert.rejects(call(BETO, "bol_cash_detail", { p_session: cajaA }), err(/otra persona/));
  const day = await call(BETO, "bol_day", {});
  assert.ok(!day.tickets.some((t) => t.code === code), "la caja del día de B no trae boletos de A");
  // B ve que el asiento no está disponible, sin datos
  const st = await call(BETO, "bol_trip_state", { p_route: "jj-lq", p_date: DAY, p_time: "09:30" });
  assert.equal(st.taken.find((t) => t.seat === "30").kind, "vendido");
  assert.ok(!JSON.stringify(st).includes("Privado"));
  // el administrador ve todo y filtra por ventanilla
  assert.equal((await call(ADMIN, "bol_history", { p_q: code })).length, 1);
  assert.ok((await call(ADMIN, "bol_history", { p_window: W_B })).every((t) => t.window === "Jujuy · Ventanilla 2"));
});

test("dos usuarios en turnos que se superponen: cerrar una caja no afecta la otra; el turno nuevo no arrastra nada", async () => {
  const a = await call(ANA, "bol_cash_current"), b = await call(BETO, "bol_cash_current");
  const beforeB = b.totals;
  const closed = await call(ANA, "bol_cash_close", { p_counted: +a.totals.expected_cash - 100, p_note: "faltan 100" });
  assert.equal(closed.open, false); assert.equal(+closed.difference, -100);
  assert.equal(+closed.expected_cash, 1000 + Number(a.totals.cash_net));
  assert.ok(closed.totals.by_method.efectivo, "totales por medio de pago");
  assert.deepEqual((await call(BETO, "bol_cash_current")).totals, beforeB, "la caja de Beto sigue igual");
  await sell(BETO, { p_seats: ["31"] });
  // Ana sin caja no vende; abre otro turno y la caja nueva empieza vacía
  await assert.rejects(sell(ANA, { p_seats: ["32"] }), err(/^CAJA:/));
  const nueva = await call(ANA, "bol_cash_open", { p_window: W_A, p_float: 200 });
  assert.notEqual(nueva.id, a.id);
  assert.equal(nueva.totals.tickets, 0); assert.equal(+nueva.totals.cash_net, 0); assert.equal(+nueva.totals.expected_cash, 200);
  // la caja cerrada se puede consultar y no recibe ventas
  const old = await call(ANA, "bol_cash_detail", { p_session: a.id });
  assert.equal(old.open, false); assert.ok(old.tickets.length >= 3);
  await sell(ANA, { p_seats: ["32"] });
  assert.equal((await call(ANA, "bol_cash_detail", { p_session: a.id })).tickets.length, old.tickets.length);
  // el administrador consulta cajas por usuario
  const list = await call(ADMIN, "bol_cash_list", { p_user: ANA });
  assert.equal(list.length, 2);
});

// --------------------------------------------------------------------------------------------- descuentos
test("descuento de 3 pasajes: el boletero lo pide, un administrador lo aprueba y el código habilita solo eso; historial completo", async () => {
  const seats = ["40", "41", "42"];
  const req = await call(ANA, "bol_discount_request", { p_route: "jj-lq", p_date: DAY, p_time: "09:30", p_from: 0, p_to: 3, p_seats: seats, p_reason: "Contingente escolar" });
  assert.equal(req.status, "pendiente"); assert.equal(req.pax, 3); assert.equal(+req.original_total, 45000);
  // sin aprobar no se confirma con descuento, pero sí sin descuento
  await assert.rejects(sell(ANA, { p_seats: seats, p_discount: req.id }), err(/^DESCUENTO:/));
  await assert.rejects(call(ANA, "bol_discount_decide", { p_id: req.id, p_approve: true, p_kind: "porcentaje", p_value: 10 }), err(/^PERMISO:/));
  await assert.rejects(call(BETO, "bol_discount_decide", { p_id: req.id, p_approve: true, p_kind: "porcentaje", p_value: 10 }), err(/^PERMISO:/));
  const dec = await call(AUTORIZA, "bol_discount_decide", { p_id: req.id, p_approve: true, p_kind: "porcentaje", p_value: 10, p_note: "ok", p_minutes: 30 });
  assert.match(dec.code, /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  assert.equal(+dec.request.discount_amount, 4500);
  // en la base no está el código: solo su huella
  const dump = JSON.stringify(await q(`select * from bol_discount_codes`)) + JSON.stringify(await q(`select * from bol_discount_events`)) + JSON.stringify(await q(`select * from bol_discount_requests`));
  assert.ok(!dump.includes(dec.code.replace(/-/g, "")) && !dump.includes(dec.code), "el código no se guarda en claro");
  // en otra ventanilla o caja no sirve
  const otra = await call(BETO, "bol_discount_unlock", { p_code: dec.code });
  assert.equal(otra.ok, false); assert.match(otra.reason, /otra ventanilla/);
  // canjear y vender: exactamente lo aprobado
  const un = await call(ANA, "bol_discount_unlock", { p_code: dec.code.toLowerCase().replace(/-/g, " ") });
  assert.equal(un.ok, true);
  await assert.rejects(sell(ANA, { p_seats: ["40", "41"], p_discount: req.id }), err(/La venta cambió/));
  const v = await sell(ANA, { p_seats: seats, p_discount: req.id, p_people: [{ name: "Alumno Uno", doc: "50111222" }] });
  assert.equal(+v.total, 40500); assert.equal(+v.discount, 4500); assert.equal(+v.original_total, 45000);
  assert.equal(v.tickets.reduce((a, t) => a + Number(t.price), 0), 40500);
  assert.equal(v.tickets.reduce((a, t) => a + Number(t.discount), 0), 4500);
  assert.equal(+(await q(`select amount from payments where code = $1`, [v.code]))[0].amount, 40500);
  // no se puede reutilizar
  await assert.rejects(sell(ANA, { p_seats: ["37", "38", "39"], p_discount: req.id }), err(/ya se usó/));
  assert.equal((await call(ANA, "bol_discount_unlock", { p_code: dec.code })).ok, false);
  // historial: quién pidió, quién autorizó, quién aplicó, importes; la referencia, nunca el código
  const h = (await call(AUTORIZA, "bol_discount_list", {})).find((x) => x.id === req.id);
  assert.equal(h.requested_by, "Ana"); assert.equal(h.decided_by, "Aurora Autoriza"); assert.equal(h.applied.applied_by, "Ana");
  assert.equal(h.window, "Jujuy · Ventanilla 1"); assert.equal(h.sale, v.code); assert.equal(+h.applied.final_total, 40500);
  assert.match(h.ref, /^DS-/); assert.ok(!JSON.stringify(h).includes(dec.code));
  assert.deepEqual(h.events.map((e) => e.action), ["solicitud", "aprobacion", "emision", "intento_fallido", "canje", "uso", "intento_fallido"]);
  // reversión: anular un boleto registra la reversión y no reactiva el código
  await call(ANA, "bol_void", { p_ticket: v.tickets[0].code, p_reason: "no viaja" });
  const h2 = (await call(AUTORIZA, "bol_discount_list", {})).find((x) => x.id === req.id);
  assert.ok(h2.applied.reverted_at); assert.equal(h2.applied.revert_reason, "no viaja"); assert.equal(h2.status, "usada");
});

test("el código no sirve vencido, revocado o reemplazado; dos ventas con el mismo código: como máximo una; los intentos se limitan", async () => {
  const mk = async (seats) => call(ANA, "bol_discount_request", { p_route: "jj-lq", p_date: DAY, p_time: "20:10", p_from: 0, p_to: 3, p_seats: seats, p_reason: "Familia" });
  // vencido
  const r1 = await mk(["1", "2"]);
  const d1 = await call(AUTORIZA, "bol_discount_decide", { p_id: r1.id, p_approve: true, p_kind: "monto", p_value: 1000 });
  await db.query(`update bol_discount_codes set expires_at = now() - interval '1 minute' where request_id = $1`, [r1.id]);
  await db.query(`update bol_discount_requests set expires_at = now() - interval '1 minute' where id = $1`, [r1.id]);
  const v1 = await call(ANA, "bol_discount_unlock", { p_code: d1.code });
  assert.equal(v1.ok, false); assert.match(v1.reason, /venció|no está vigente/);
  // revocado
  const r2 = await mk(["3", "4"]);
  const d2 = await call(AUTORIZA, "bol_discount_decide", { p_id: r2.id, p_approve: true, p_kind: "monto", p_value: 1000 });
  await call(AUTORIZA, "bol_discount_revoke", { p_id: r2.id, p_note: "error" });
  assert.match((await call(ANA, "bol_discount_unlock", { p_code: d2.code })).reason, /revocado/);
  // reemplazado: el viejo deja de servir, el nuevo sirve
  const r3 = await mk(["5", "6"]);
  const d3 = await call(AUTORIZA, "bol_discount_decide", { p_id: r3.id, p_approve: true, p_kind: "monto", p_value: 2000 });
  const d3b = await call(AUTORIZA, "bol_discount_reissue", { p_id: r3.id });
  assert.notEqual(d3b.code, d3.code);
  assert.match((await call(ANA, "bol_discount_unlock", { p_code: d3.code })).reason, /reemplazado/);
  assert.equal((await call(ANA, "bol_discount_unlock", { p_code: d3b.code })).ok, true);
  // dos confirmaciones con la misma autorización: la primera usa el descuento, la segunda se rechaza y no queda venta a medias
  const ok = await sell(ANA, { p_time: "20:10", p_seats: ["5", "6"], p_discount: r3.id });
  assert.equal(+ok.discount, 2000);
  const n = (await q(`select count(*) from reservations where trip_time = '20:10' and status <> 'cancelada'`))[0].count;
  await assert.rejects(sell(ANA, { p_time: "20:10", p_seats: ["5", "6"], p_discount: r3.id }), err(/ya se usó|SEAT_TAKEN/));
  assert.equal((await q(`select count(*) from reservations where trip_time = '20:10' and status <> 'cancelada'`))[0].count, n);
  assert.equal((await q(`select count(*) from bol_sale_discounts where request_id = $1`, [r3.id]))[0].count, 1);
  // si la venta falla, el código no se consume
  const r4 = await mk(["7", "8"]);
  const d4 = await call(AUTORIZA, "bol_discount_decide", { p_id: r4.id, p_approve: true, p_kind: "monto", p_value: 500 });
  await call(ANA, "bol_discount_unlock", { p_code: d4.code });
  await call(BETO, "bol_block", { p_route: "jj-lq", p_date: DAY, p_time: "20:10", p_from: 0, p_to: 3, p_seats: ["8"] });
  await assert.rejects(sell(ANA, { p_time: "20:10", p_seats: ["7", "8"], p_discount: r4.id }), err(/SEAT_TAKEN:8/));
  assert.equal((await q(`select status from bol_discount_requests where id = $1`, [r4.id]))[0].status, "aprobada");
  // límite de intentos: después de 5 errores en 15 minutos no se prueba más
  for (let i = 0; i < 6; i++) await call(BETO, "bol_discount_unlock", { p_code: "ZZZZ-ZZZZ-ZZZZ-ZZZ" + i });
  const last = await call(BETO, "bol_discount_unlock", { p_code: d4.code });
  assert.equal(last.ok, false); assert.match(last.reason, /Demasiados intentos/);
  // la aprobación no puede hacerla quien la pidió, y solo 2 a 5 pasajes
  await assert.rejects(call(ANA, "bol_discount_request", { p_route: "jj-lq", p_date: DAY, p_time: "20:10", p_from: 0, p_to: 3, p_seats: ["9"], p_reason: "uno solo" }), err(/2, 3, 4 o 5/));
});

// ------------------------------------------------------------------------------------------ desactivar
test("el administrador desactiva a un usuario con la sesión abierta: el servidor rechaza sus operaciones y conserva sus registros", async () => {
  const before = (await q(`select count(*) from tickets where issued_by = $1`, [BETO]))[0].count;
  await db.query(`update staff set active = false where user_id = $1`, [BETO]);
  await assert.rejects(sell(BETO, { p_seats: ["35"] }), err(/^PERMISO:/));
  await assert.rejects(call(BETO, "bol_history", {}), err(/^PERMISO:/));
  assert.equal((await q(`select count(*) from tickets where issued_by = $1`, [BETO]))[0].count, before);
  await db.query(`update staff set active = true where user_id = $1`, [BETO]);
  // quitarle la ventanilla también corta la operación aunque tenga la caja abierta
  await call(ADMIN, "bol_window_assign", { p_window: W_B, p_user: BETO, p_on: false });
  await assert.rejects(sell(BETO, { p_seats: ["35"] }), err(/Ya no estás asignado/));
  await call(ADMIN, "bol_window_assign", { p_window: W_B, p_user: BETO, p_on: true });
  const log = await q(`select action, detail from acc_log where action = 'ventanilla' order by id`);
  assert.ok(log.length >= 5, "cada alta y cambio de ventanilla queda en el registro de cambios");
});

// ---------------------------------------------------------------------------------------------- coches
const FLOOR = (name, n, start = 1) => ({ name, rows: Array.from({ length: n }, (_, i) => {
  const b = start + i * 4; return [{ s: String(b), pos: "ventanilla" }, { s: String(b + 1), pos: "pasillo" }, null, { s: String(b + 2), pos: "pasillo" }, { s: String(b + 3), pos: "ventanilla" }];
}) });
test("coche doble del catálogo: todas las boleterías ven sus pisos y posiciones; la hora no cambia; uno simple no muestra piso alto", async () => {
  await assert.rejects(call(ANA, "coach_save", { p_number: "101", p_floors: 2, p_layout: { floors: [FLOOR("Planta baja", 3), FLOOR("Planta alta", 10, 13)] }, p_source: "planilla" }), err(/^PERMISO:/));
  const c = await call(ADMIN, "coach_save", { p_number: "101", p_floors: 2, p_layout: { floors: [FLOOR("Planta baja", 3), FLOOR("Planta alta", 10, 13)] }, p_source: "Planilla de coches (prueba ficticia)" });
  assert.equal(c.capacity, 52); assert.equal(c.validated, false);
  await assert.rejects(call(ADMIN, "coach_save", { p_number: "X", p_floors: 2, p_layout: { floors: [FLOOR("", 2)] }, p_source: "planilla" }), err(/piso/));
  await assert.rejects(call(ADMIN, "coach_save", { p_number: "X", p_floors: 1, p_layout: { floors: [{ name: "", rows: [[{ s: "1", pos: "ventanilla" }, { s: "1", pos: "pasillo" }]] }] }, p_source: "planilla" }), err(/repetido/));
  // asignado pero sin validar: pendiente, no se ofrecen asientos inventados
  await call(ADMIN, "trip_assign", { p_route: "jj-lq", p_date: DAY, p_time: "02:15", p_coach: "101", p_driver: "Chofer Ficticio", p_guard: "Guarda Ficticio", p_message: "Coche 101 a las 2:15", p_force: true });
  const pend = await call(ANA, "bol_trip_state", { p_route: "jj-lq", p_date: DAY, p_time: "02:15" });
  assert.equal(pend.map.status, "pendiente"); assert.deepEqual(pend.map.seats, []);
  await assert.rejects(sell(ANA, { p_time: "02:15", p_seats: ["11"] }), err(/^COCHE:/));
  await call(ADMIN, "coach_validate", { p_number: "101", p_on: true });
  const st = await call(PERI, "bol_trip_state", { p_route: "jj-lq", p_date: DAY, p_time: "02:15" });
  assert.equal(st.map.status, "asignado"); assert.equal(st.map.coach, "101"); assert.equal(st.map.floors.length, 2);
  assert.deepEqual(st.map.floors.map((f) => f.name), ["Planta baja", "Planta alta"]);
  assert.equal(st.map.pos["13"], "ventanilla"); assert.equal(st.map.pos["14"], "pasillo"); assert.equal(st.map.floor["50"], "Planta alta");
  const r = await sell(ANA, { p_time: "02:15", p_seats: ["50"] });
  assert.equal(r.tickets[0].time, "02:15", "la hora del servicio no cambia");
  // coche simple: un solo piso
  await call(ADMIN, "coach_save", { p_number: "55", p_floors: 1, p_layout: { floors: [FLOOR("", 11)] }, p_source: "Planilla de coches (prueba ficticia)" });
  await call(ADMIN, "coach_validate", { p_number: "55", p_on: true });
  await call(ADMIN, "trip_assign", { p_route: "jj-lq", p_date: DAY, p_time: "20:10", p_coach: "55" });
  const simple = await call(BETO, "bol_trip_state", { p_route: "jj-lq", p_date: DAY, p_time: "20:10" });
  assert.equal(simple.map.floors.length, 1); assert.equal(simple.map.floors[0].name, "");
});

test("reemplazar un coche con pasajes vendidos o bloqueados: no se pierde ni se libera nada; el conflicto se revisa", async () => {
  // a las 02:15 está vendido el 50 y el 10 (piso alto del 101). El 55 tiene 44 asientos: el 50 no existe ahí.
  await assert.rejects(call(ADMIN, "trip_assign", { p_route: "jj-lq", p_date: DAY, p_time: "02:15", p_coach: "55" }), err(/^CONFLICTO:.*50/));
  const cur = (await call(ADMIN, "trip_assignments_list", { p_from: DAY, p_to: DAY })).find((a) => a.time === "02:15");
  assert.equal(cur.coach, "101", "no cambió nada");
  const forced = await call(ADMIN, "trip_assign", { p_route: "jj-lq", p_date: DAY, p_time: "02:15", p_coach: "55", p_force: true });
  assert.equal(forced.assignment.conflicts_open, true);
  assert.ok(forced.assignment.conflicts.some((c) => c.seat === "50"));
  assert.equal(forced.capacity_before, 52); assert.equal(forced.capacity_after, 44);
  assert.equal((await q(`select count(*) from reservations where trip_time = '02:15' and seat = '50' and status = 'confirmada'`))[0].count, 1, "la venta sigue");
  const hist = (await call(ADMIN, "trip_assignments_list", { p_from: DAY, p_to: DAY, p_all: true })).filter((a) => a.time === "02:15");
  assert.equal(hist.length, 2); assert.ok(hist.some((a) => a.replaced_at && a.coach === "101"));
  const res = await call(ADMIN, "trip_assign_resolve", { p_id: forced.assignment.id, p_note: "Pasajera del 50 reubicada en el 30 por teléfono" });
  assert.equal(res.conflicts_open, false);
});

test("con coche obligatorio (booking.requireCoach), una salida sin asignar no ofrece asientos", async () => {
  await setContent({ ...CONTENT, booking: { ...CONTENT.booking, requireCoach: true } });
  const st = await call(ANA, "bol_trip_state", { p_route: "jj-lq", p_date: DAY, p_time: "00:15" });
  assert.equal(st.map.status, "pendiente");
  await assert.rejects(sell(ANA, { p_time: "00:15", p_seats: ["12"] }), err(/^COCHE:/));
  await setContent(CONTENT);
});

// ------------------------------------------------------------------------------------- sin internet
test("venta sin internet: cupos exclusivos por equipo, sincronización sin duplicar, revisión si no concilia, conciliación", async () => {
  const DEV_A = "aaaaaaaa-0000-4000-8000-000000000001", DEV_B = "bbbbbbbb-0000-4000-8000-000000000002";
  await call(ANA, "bol_device_register", { p_device: DEV_A, p_name: "PC mostrador 1" });
  await call(BETO, "bol_device_register", { p_device: DEV_B, p_name: "PC mostrador 2" });
  // apagado hasta aprobar la prueba real
  await assert.rejects(call(ADMIN, "bol_offline_assign", { p_device: DEV_A, p_route: "jj-lq", p_date: DAY, p_time: "00:15", p_seats: ["14", "15"] }), err(/todavía no está habilitada/));
  await setContent({ ...CONTENT, booking: { ...CONTENT.booking, offlineEnabled: true } });
  const qa = await call(ADMIN, "bol_offline_assign", { p_device: DEV_A, p_route: "jj-lq", p_date: DAY, p_time: "00:15", p_seats: ["14", "15"] });
  const qb = await call(ADMIN, "bol_offline_assign", { p_device: DEV_B, p_route: "jj-lq", p_date: DAY, p_time: "00:15", p_seats: ["16"] });
  // ni la web, ni otra ventanilla, ni otro cupo pueden usar esos asientos
  await assert.rejects(call(ADMIN, "bol_offline_assign", { p_device: DEV_B, p_route: "jj-lq", p_date: DAY, p_time: "00:15", p_seats: ["14"] }), err(/SEAT_TAKEN:14/));
  await assert.rejects(sell(BETO, { p_time: "00:15", p_seats: ["14"] }), err(/SEAT_TAKEN:14/));
  await assert.rejects(sell(PERI, { p_time: "00:15", p_from: -1, p_seats: ["15"] }), err(/SEAT_TAKEN:15/), "tampoco desde Perico en el mismo viaje");
  await assert.rejects(rpc(db, "anon")("book_seats", fix({ p_route: "jj-lq", p_date: DAY, p_time: "00:15", p_from: 0, p_to: 3, p_seats: ["14"], p_people: [{ name: "Ana Web", doc: "12345678" }], p_phone: "3884000000", p_email: "" })), err(/SEAT_TAKEN:14/));
  const pkg = await call(ANA, "bol_offline_package", { p_device: DEV_A });
  assert.equal(pkg.quotas.length, 1); assert.deepEqual(pkg.quotas[0].seats, ["14", "15"]); assert.equal(+pkg.quotas[0].fare, 15000);
  assert.deepEqual(pkg.methods, ["efectivo"]);
  await assert.rejects(call(BETO, "bol_offline_package", { p_device: DEV_A }), err(/no está registrado en tu ventanilla/));
  // vendió sin internet el 14 (impresora desconectada: se guardó igual), y se sube dos veces
  const sale = { id: "5a1e0000-0000-4000-8000-000000000001", local_ref: "OF-A1-0001", quota: qa.id, seat: "14", name: "Sin Señal", doc: "33444555",
    method: "efectivo", price: 15000, sold_at: new Date().toISOString(), seller: ANA, caja: pkg.caja };
  const s1 = await call(ANA, "bol_offline_sync", { p_device: DEV_A, p_sales: [sale] });
  assert.equal(s1[0].status, "registrada"); assert.match(s1[0].ticket, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  const s2 = await call(ANA, "bol_offline_sync", { p_device: DEV_A, p_sales: [sale] });
  assert.equal(s2[0].again, true); assert.equal(s2[0].ticket, s1[0].ticket);
  assert.equal((await q(`select count(*) from tickets where local_ref = 'OF-A1-0001'`))[0].count, 1, "un solo boleto");
  assert.equal((await q(`select count(*) from payments where code = $1`, [s1[0].sale]))[0].count, 1, "un solo movimiento de caja");
  const pay = (await q(`select * from payments where code = $1`, [s1[0].sale]))[0];
  assert.equal(pay.cash_session_id, pkg.caja, "en la caja de quien vendió");
  // lo que no concilia queda para revisar: asiento de otro cupo, precio distinto, medio no admitido
  const bad = await call(BETO, "bol_offline_sync", { p_device: DEV_B, p_sales: [
    { ...sale, id: "5a1e0000-0000-4000-8000-000000000002", local_ref: "OF-B-1", quota: qb.id, seat: "15", seller: BETO, caja: (await call(BETO, "bol_cash_current")).id },
    { ...sale, id: "5a1e0000-0000-4000-8000-000000000003", local_ref: "OF-B-2", quota: qb.id, seat: "16", price: 9999, seller: BETO, caja: (await call(BETO, "bol_cash_current")).id }] });
  assert.deepEqual(bad.map((x) => x.status), ["revision", "revision"]);
  assert.match(bad[0].reason, /no estaba en el cupo/); assert.match(bad[1].reason, /precio/);
  assert.equal((await q(`select count(*) from reservations where code = $1 and source = 'contingencia' and status = 'confirmada'`, [qb.code]))[0].count, 1, "el 16 sigue apartado, sin moverse");
  // cerrar la caja con un cupo sin conciliar no se puede; conciliar libera lo que no se vendió
  await assert.rejects(call(ANA, "bol_cash_close", { p_counted: 0 }), err(/no se concilian/));
  await assert.rejects(call(ANA, "bol_offline_reconcile", { p_quota: qa.id, p_sales: ["5a1e0000-0000-4000-8000-0000000000ff"] }), err(/Faltan subir/));
  const rec = await call(ANA, "bol_offline_reconcile", { p_quota: qa.id, p_sales: [sale.id] });
  assert.equal(rec.status, "conciliado"); assert.deepEqual(rec.released_seats, ["15"]);
  const ok15 = await sell(PERI, { p_time: "00:15", p_from: -1, p_seats: ["15"] });
  assert.equal(ok15.tickets[0].seat, "15", "el asiento liberado vuelve a la venta");
  // un equipo que no vuelve: el cupo no vence solo; lo resuelve un responsable
  const ov = await call(ADMIN, "bol_offline_overview");
  assert.ok(ov.quotas.some((x) => x.id === qb.id && x.status === "activo"));
  assert.equal(ov.review.length, 2);
  await call(ADMIN, "bol_offline_resolve", { p_quota: qb.id, p_note: "La PC 2 se rompió; las dos ventas en revisión se verificaron a mano" });
  await setContent(CONTENT);
});

test("la migración se puede volver a correr sin perder nada", async () => {
  const before = (await q(`select (select count(*) from reservations) r, (select count(*) from tickets) t, (select count(*) from payments) p, (select count(*) from bol_cash_sessions) c, (select count(*) from bol_discount_requests) d`))[0];
  await db.exec(SQL("actualizar-2026-12-14-boleteria-operacion.sql"));
  const after = (await q(`select (select count(*) from reservations) r, (select count(*) from tickets) t, (select count(*) from payments) p, (select count(*) from bol_cash_sessions) c, (select count(*) from bol_discount_requests) d`))[0];
  assert.deepEqual(after, before);
});

test("el mismo horario habilita mañana pero hoy se corta al minuto publicado, sin asientos ni cobros", async () => {
  const hora = (await q(`select to_char(now() at time zone 'America/Argentina/Jujuy','HH24:MI') as h`))[0].h;
  const hoy = jujuyToday();
  const cfg = structuredClone(CONTENT);
  const ida = cfg.routes[0];
  ida.times = [...new Set([...ida.times, hora])];
  ida.direct = [...new Set([...ida.direct, hora])];
  ida.retired = ida.retired.filter(t => t !== hora);
  await setContent(cfg);
  const venta = { p_time: hora, p_seats: ["14"] };
  const nVentas = async () => Number((await q(`select count(*) from payments`))[0].count);
  const antes = await nVentas();
  try {
    const aplica = SQL("actualizar-2026-12-20-hora-embarque.sql");
    await db.exec(aplica); await db.exec(aplica);
    await assert.rejects(sell(ANA, { ...venta, p_date: hoy }), err(/ya pasó por esa parada/));
    assert.equal(await nVentas(), antes);
    const res = await sell(ANA, { ...venta, p_date: plus(hoy, 1) });
    assert.equal(res.tickets[0].date, plus(hoy, 1));
    assert.equal(await nVentas(), antes + 1);
    const volver = SQL("revertir-2026-12-20-hora-embarque.sql");
    await db.exec(volver); await db.exec(volver);
    const fn = (await q(`select pg_get_functiondef('public.bol_sell(text,date,text,integer,integer,text[],jsonb,numeric,text,text,text,uuid)'::regprocedure) as f`))[0].f;
    assert.match(fn, /v_mins \+ 15/);
  } finally { await setContent(CONTENT); }
});
