// Usuarios, perfiles y permisos (supabase/actualizar-2026-12-13-usuarios-y-permisos.sql) contra el SQL real del proyecto:
// quién puede ver y hacer qué en cada aplicación, que nadie se dé más poder del que tiene, y que las reglas de la base
// (RLS y funciones) obedezcan a los permisos y no a una lista fija de administradores.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { makeDb, as, rpc } from "./helpers.mjs";

const SQL = (f) => fs.readFileSync(new URL("../../supabase/" + f, import.meta.url), "utf8");
const MIGRATION = "actualizar-2026-12-13-usuarios-y-permisos.sql";
const U = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const GENERAL = U(1), GENERAL2 = U(2), JEFA = U(3), RESERVAS = U(4), COBROS = U(5), FLOTA = U(6), NADIE = U(7), VENDE = U(8), GUARDA = U(9), INACTIVO = U(10), WEB = U(11), NUEVO = U(12);
const ALL = ["avisos.publicar", "avisos.ver", "boleteria.cupos", "boleteria.supervisar", "boleteria.ventas", "cobros.editar", "cobros.ver", "finanzas.ver",
  "flota.alertas", "flota.editar", "flota.ver", "gastos.editar", "gastos.ver", "reservas.borrar", "reservas.editar", "reservas.ver", "salidas.cerrar",
  "usuarios.administrar", "usuarios.ver", "web.editar"];
const DAY = "2030-01-15", TIME = "08:00";
const CONTENT = { booking: { enabled: true, maxSeats: 6, daysAhead: 9999, cutoffMinutes: 30 },
  routes: [{ id: "jj-hy", from: "San Salvador de Jujuy", to: "Humahuaca", stops: ["Tilcara", "Humahuaca"], times: [TIME], fares: { Tilcara: 5000, Humahuaca: 9000 } }] };

let db;
const pg = (a) => "{" + a.map((x) => `"${x}"`).join(",") + "}";
const fix = (args) => Object.fromEntries(Object.entries(args).map(([k, v]) => [k, Array.isArray(v) ? pg(v) : v]));
const call = (who, fn, args = {}) => rpc(db, "authenticated", who)(fn, fix(args));
const count = (who, table) => as(db, "authenticated", async () => +(await db.query(`select count(*) from ${table}`)).rows[0].count, who);
const eff = async (who) => (await db.query(`select public.acc_effective($1) as p`, [who])).rows[0].p;
const perm = (re) => (e) => re.test(e.message);
const setRoles = (who, roles, allow = [], deny = [], name = "Persona") => call(GENERAL, "acc_user_save", { p_user: who, p_name: name, p_roles: roles, p_allow: allow, p_deny: deny, p_note: "" });

before(async () => {
  db = await makeDb();
  // Lo que Supabase hace solo: las tablas nuevas quedan habilitadas para anon/authenticated y las cuidan las reglas (RLS).
  // Así la prueba ve si la migración cierra de verdad sus propias tablas.
  await db.exec(`grant all on all tables in schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    create schema if not exists storage; create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text);
    alter table storage.objects enable row level security;
    alter table auth.users add column created_at timestamptz default now(), add column last_sign_in_at timestamptz, add column banned_until timestamptz;`);
  for (const f of ["boleteria.sql", "actualizar-2026-12-03b-venta-sin-senal.sql", "actualizar-2026-12-05-plazo-de-pago.sql", "actualizar-2026-12-05b-intentos-de-pago.sql", MIGRATION])
    await db.exec(SQL(f));
  const people = [[GENERAL, "general@x"], [GENERAL2, "general2@x"], [JEFA, "jefa@boleteria.panamericano.app"], [RESERVAS, "rosa@boleteria.panamericano.app"],
    [COBROS, "carla@x"], [FLOTA, "fede@boleteria.panamericano.app"], [NADIE, "nadie@x"], [VENDE, "ana@boleteria.panamericano.app"],
    [GUARDA, "carlos@boleteria.panamericano.app"], [INACTIVO, "ivan@boleteria.panamericano.app"], [WEB, "wanda@x"], [NUEVO, "nico@boleteria.panamericano.app"]];
  for (const [id, email] of people) await db.query(`insert into auth.users(id, email) values ($1, $2)`, [id, email]);
  await db.query(`insert into admins(user_id, email) values ($1, 'general@x'), ($2, 'general2@x')`, [GENERAL, GENERAL2]);
  await db.query(`insert into staff(user_id, username, name, boleteria, role) values ($1, 'ana', 'Ana', 'San Salvador de Jujuy', 'boleteria'), ($2, 'carlos', 'Carlos', 'A bordo', 'guarda')`, [VENDE, GUARDA]);
  await db.query(`insert into site_content(id, data) values ('main', $1)`, [JSON.stringify(CONTENT)]);
  await db.query(`insert into reservations (code, route_id, trip_date, trip_time, from_idx, to_idx, from_name, to_name, seat, passenger_name, passenger_doc, fare, status, source)
    values ('PB-AAAAAA', 'jj-hy', $1, $2, 0, 2, 'San Salvador de Jujuy', 'Humahuaca', '1', 'Laura', '30999888', 9000, 'confirmada', 'web')`, [DAY, TIME]);
  await db.query(`insert into payments (code, amount) values ('PB-AAAAAA', 9000)`);
  await db.query(`insert into expenses (amount, description) values (1500, 'peaje')`);
  // los usuarios de gestión los arma un administrador general, como se haría desde el ERP
  await db.query(`insert into acc_users(user_id, login, name) values ($1, 'jefa', 'Julia Jefa'), ($2, 'rosa', 'Rosa'), ($3, 'carla@x', 'Carla'), ($4, 'fede', 'Fede'), ($5, 'ivan', 'Iván'), ($6, 'wanda@x', 'Wanda')`,
    [JEFA, RESERVAS, COBROS, FLOTA, INACTIVO, WEB]);
  await setRoles(JEFA, ["operaciones"], ["usuarios.administrar"], [], "Julia Jefa");
  await setRoles(RESERVAS, ["reservas"], [], [], "Rosa");
  await setRoles(COBROS, ["cobros-finanzas"], [], [], "Carla");
  await setRoles(FLOTA, ["flota"], [], [], "Fede");
  await setRoles(INACTIVO, ["administracion"], [], [], "Iván");
  await db.query(`update acc_users set active = false where user_id = $1`, [INACTIVO]);
  await setRoles(WEB, ["web"], [], [], "Wanda");
});

test("el catálogo trae 20 permisos y 8 perfiles de arranque; el administrador general (tabla admins) tiene todos", async () => {
  assert.equal((await db.query(`select count(*) from acc_permissions`)).rows[0].count, 20);
  assert.deepEqual((await db.query(`select id from acc_roles order by id`)).rows.map((r) => r.id),
    ["administracion", "cobros-finanzas", "flota", "operaciones", "reservas", "solo-lectura", "supervisor-boleteria", "web"]);
  assert.deepEqual(await eff(GENERAL), ALL);
  const me = await call(GENERAL, "acc_me");
  assert.equal(me.superadmin, true);
  assert.deepEqual(me.apps, { erp: true, web: true, boleteria: true, guarda: true });
});

test("cada perfil da exactamente sus permisos, y acc_me dice a qué aplicaciones entra cada uno", async () => {
  assert.deepEqual(await eff(RESERVAS), ["avisos.ver", "reservas.editar", "reservas.ver"]);
  assert.deepEqual(await eff(FLOTA), ["flota.alertas", "flota.editar", "flota.ver"]);
  assert.deepEqual((await call(RESERVAS, "acc_me")).apps, { erp: true, web: false, boleteria: false, guarda: false });
  assert.deepEqual((await call(WEB, "acc_me")).apps, { erp: false, web: true, boleteria: false, guarda: false });
  assert.deepEqual((await call(VENDE, "acc_me")).apps, { erp: false, web: false, boleteria: true, guarda: false });
  assert.deepEqual((await call(GUARDA, "acc_me")).apps, { erp: false, web: false, boleteria: false, guarda: true });
  assert.deepEqual((await call(NADIE, "acc_me")).apps, { erp: false, web: false, boleteria: false, guarda: false });
  await assert.rejects(call("", "acc_me"), perm(/^SESION:/));
});

test("un usuario inactivo no tiene ningún permiso aunque su perfil sea Administración completa", async () => {
  assert.deepEqual(await eff(INACTIVO), []);
  assert.equal(await count(INACTIVO, "reservations"), 0);
  assert.equal(await count(INACTIVO, "payments"), 0);
});

test("las reglas de la base (RLS) siguen a los permisos: cada uno ve solo lo suyo", async () => {
  // Reservas ve reservas pero no cobros ni gastos; Cobros ve las tres; Flota y alguien sin permisos no ven nada
  assert.deepEqual([await count(RESERVAS, "reservations"), await count(RESERVAS, "payments"), await count(RESERVAS, "expenses")], [1, 0, 0]);
  assert.deepEqual([await count(COBROS, "reservations"), await count(COBROS, "payments"), await count(COBROS, "expenses")], [1, 1, 1]);
  assert.deepEqual([await count(FLOTA, "reservations"), await count(FLOTA, "payments"), await count(FLOTA, "expenses")], [0, 0, 0]);
  assert.deepEqual([await count(NADIE, "reservations"), await count(NADIE, "payments"), await count(NADIE, "expenses")], [0, 0, 0]);
  assert.deepEqual([await count(GENERAL, "reservations"), await count(GENERAL, "payments"), await count(GENERAL, "expenses")], [1, 1, 1]);
  // escribir: Reservas cambia una reserva pero no carga cobros; Cobros carga cobros pero no borra reservas
  const upd = (who, sql) => as(db, "authenticated", async () => (await db.query(sql)).affectedRows, who);
  assert.equal(await upd(RESERVAS, `update reservations set note = 'llamó' where code = 'PB-AAAAAA'`), 1);
  await assert.rejects(upd(RESERVAS, `insert into payments (code, amount) values ('PB-AAAAAA', 10)`), /row-level security/);
  assert.equal(await upd(COBROS, `insert into payments (code, amount) values ('PB-AAAAAA', 10)`), 1);
  assert.equal(await upd(COBROS, `delete from reservations where code = 'PB-AAAAAA'`), 0);
  assert.equal(await upd(COBROS, `update reservations set note = 'x'`), 0);
  // la web: solo con "Editar la web"
  assert.equal(await upd(WEB, `update site_content set data = data where id = 'main'`), 1);
  assert.equal(await upd(RESERVAS, `update site_content set data = data where id = 'main'`), 0);
  // las tablas de permisos no se leen ni se escriben directo: solo con las funciones
  await assert.rejects(as(db, "authenticated", () => db.query(`select * from acc_users`), GENERAL), /permission denied/);
  await assert.rejects(as(db, "authenticated", () => db.query(`insert into acc_user_overrides values ($1, 'web.editar', true)`, [RESERVAS]), RESERVAS), /permission denied/);
  await assert.rejects(as(db, "anon", () => db.query(`select * from acc_log`)), /permission denied/);
  // ni se espían los permisos de otro: las funciones internas solo las usa la base (y el servidor)
  for (const role of ["anon", "authenticated"]) {
    await assert.rejects(rpc(db, role, RESERVAS)("acc_effective", { p_uid: GENERAL }), /permission denied/);
    await assert.rejects(rpc(db, role, RESERVAS)("acc_can_manage", { p_actor: GENERAL, p_target: RESERVAS }), /permission denied/);
    await assert.rejects(rpc(db, role, RESERVAS)("acc_notice_actor", { p_perm: "avisos.ver" }), /permission denied/);
  }
  await assert.rejects(rpc(db, "anon")("acc_me"), /permission denied/);
  assert.equal(await rpc(db, "service_role")("acc_user_has_perm", { p_uid: JEFA, p_perm: "usuarios.administrar" }), true);
});

test("permisos sueltos: dar uno trae los que necesita; quitar uno saca también los que dependen de él", async () => {
  const r = await setRoles(NUEVO, ["reservas"], ["cobros.editar"], [], "Nico");
  assert.deepEqual(r.allow, ["cobros.editar", "cobros.ver", "reservas.ver"], "cobros.editar trae cobros.ver y reservas.ver");
  assert.ok((await eff(NUEVO)).includes("cobros.editar"));
  // quitar "ver reservas": tampoco puede editarlas ni registrar cobros (que dependen de ver reservas)
  const d = await setRoles(NUEVO, ["reservas"], ["cobros.ver"], ["reservas.ver"], "Nico");
  assert.deepEqual(d.deny, ["boleteria.cupos", "cobros.editar", "reservas.borrar", "reservas.editar", "reservas.ver", "salidas.cerrar"]);
  assert.deepEqual(await eff(NUEVO), ["avisos.ver", "cobros.ver"]);
  assert.equal(await count(NUEVO, "reservations"), 1, "con cobros.ver igual ve la reserva a la que va atado cada cobro");
  await assert.rejects(setRoles(NUEVO, [], ["reservas.ver"], ["reservas.ver"]), perm(/^DATOS:Un mismo permiso/));
  await assert.rejects(setRoles(NUEVO, ["no-existe"]), perm(/^DATOS:No existe el perfil/));
  await assert.rejects(setRoles(NUEVO, [], ["inventado.algo"]), perm(/^DATOS:No existe el permiso/));
});

test("nadie se da más poder del que tiene", async () => {
  await setRoles(NUEVO, ["reservas"], [], [], "Nico");
  // Julia: Operaciones + administrar usuarios. No ve cobros, así que no los puede dar.
  assert.deepEqual(await eff(JEFA), ["avisos.publicar", "avisos.ver", "boleteria.cupos", "flota.alertas", "flota.ver", "reservas.editar", "reservas.ver", "salidas.cerrar", "usuarios.administrar", "usuarios.ver"]);
  await assert.rejects(call(JEFA, "acc_user_save", { p_user: NUEVO, p_name: "Nico", p_roles: ["reservas"], p_allow: ["cobros.ver"], p_deny: [], p_note: "" }),
    perm(/^PERMISO:No podés dar permisos que vos no tenés: «Ver cobros y pagos online»/));
  // lo que sí tiene, lo puede dar
  const ok = await call(JEFA, "acc_user_save", { p_user: NUEVO, p_name: "Nico", p_roles: ["reservas"], p_allow: ["flota.ver"], p_deny: [], p_note: "turno tarde" });
  assert.deepEqual(ok.effective, ["avisos.ver", "flota.ver", "reservas.editar", "reservas.ver"]);
  // no se cambia a sí misma
  await assert.rejects(call(JEFA, "acc_user_save", { p_user: JEFA, p_name: "Julia", p_roles: ["administracion"], p_allow: [], p_deny: [], p_note: "" }), perm(/^PERMISO:No podés cambiar tus propios permisos/));
  // no toca a quien puede más que ella (Carla ve dinero) ni a un administrador general
  await assert.rejects(call(JEFA, "acc_user_save", { p_user: COBROS, p_name: "Carla", p_roles: [], p_allow: [], p_deny: [], p_note: "" }), perm(/^PERMISO:Esa persona puede hacer cosas que vos no podés/));
  await assert.rejects(call(JEFA, "acc_user_save", { p_user: GENERAL, p_name: "General", p_roles: [], p_allow: [], p_deny: [], p_note: "" }), perm(/^PERMISO:/));
  // no arma perfiles con permisos que no tiene, ni cambia perfiles que tienen más que ella
  await assert.rejects(call(JEFA, "acc_role_save", { p_id: "caja", p_name: "Caja", p_description: "", p_perms: ["cobros.editar"], p_create: true }), perm(/^PERMISO:No podés armar un perfil/));
  await assert.rejects(call(JEFA, "acc_role_save", { p_id: "cobros-finanzas", p_name: "Cobros", p_description: "", p_perms: ["reservas.ver"], p_create: false }), perm(/^PERMISO:Este perfil tiene permisos que vos no tenés/));
  await assert.rejects(call(JEFA, "acc_role_delete", { p_id: "administracion" }), perm(/^PERMISO:/));
  // solo un administrador general nombra administradores generales
  await assert.rejects(call(JEFA, "acc_superadmin_set", { p_user: JEFA, p_on: true }), perm(/^PERMISO:Solo un administrador general/));
  // sin "Administrar usuarios" no se cambia nada; sin "Ver usuarios" ni se mira
  await assert.rejects(call(RESERVAS, "acc_user_save", { p_user: NUEVO, p_name: "Nico", p_roles: [], p_allow: [], p_deny: [], p_note: "" }), perm(/^PERMISO:Tu usuario no tiene permiso para administrar usuarios/));
  await assert.rejects(call(RESERVAS, "acc_overview"), perm(/^PERMISO:/));
  // el servidor (api/users.js) pregunta lo mismo
  const can = async (a, t) => (await db.query(`select public.acc_can_manage($1, $2) as c`, [a, t])).rows[0].c;
  assert.deepEqual([await can(JEFA, NUEVO), await can(JEFA, COBROS), await can(JEFA, GENERAL), await can(JEFA, JEFA), await can(GENERAL, JEFA), await can(GENERAL, GENERAL2)], [true, false, false, false, true, true]);
});

test("administradores generales: los nombra y los saca otro general, nunca a sí mismo", async () => {
  await call(GENERAL, "acc_superadmin_set", { p_user: WEB, p_on: true });
  assert.deepEqual(await eff(WEB), ALL);
  await call(GENERAL, "acc_superadmin_set", { p_user: WEB, p_on: false });
  assert.deepEqual(await eff(WEB), ["web.editar"], "vuelve a lo que le da su perfil");
  await assert.rejects(call(GENERAL, "acc_superadmin_set", { p_user: GENERAL, p_on: false }), perm(/^PERMISO:No te podés sacar a vos mismo/));
});

test("cambiar un perfil cambia a todos los que lo tienen; borrarlo se lo saca", async () => {
  await call(GENERAL, "acc_role_save", { p_id: "caja", p_name: "Caja", p_description: "Cobra en el mostrador", p_perms: ["cobros.editar"], p_create: true });
  assert.deepEqual((await db.query(`select array_agg(perm order by perm) p from acc_role_permissions where role_id = 'caja'`)).rows[0].p, ["cobros.editar", "cobros.ver", "reservas.ver"]);
  await assert.rejects(call(GENERAL, "acc_role_save", { p_id: "caja", p_name: "Caja", p_description: "", p_perms: [], p_create: true }), perm(/^DATOS:Ya hay un perfil/));
  await setRoles(FLOTA, ["flota", "caja"], [], [], "Fede");
  assert.ok((await eff(FLOTA)).includes("cobros.editar"));
  await call(GENERAL, "acc_role_save", { p_id: "caja", p_name: "Caja", p_description: "", p_perms: ["gastos.ver"], p_create: false });
  assert.deepEqual(await eff(FLOTA), ["flota.alertas", "flota.editar", "flota.ver", "gastos.ver"]);
  const del = await call(GENERAL, "acc_role_delete", { p_id: "caja" });
  assert.equal(del.users, 1);
  assert.deepEqual(await eff(FLOTA), ["flota.alertas", "flota.editar", "flota.ver"]);
});

test("venta en boletería o a bordo se da y se quita desde la misma pantalla", async () => {
  await call(GENERAL, "acc_staff_set", { p_user: NUEVO, p_mode: "guarda" });
  assert.equal((await call(NUEVO, "bol_me")).role, "guarda");
  assert.equal((await call(NUEVO, "acc_me")).apps.guarda, true);
  await call(GENERAL, "acc_staff_set", { p_user: NUEVO, p_mode: "boleteria", p_boleteria: "Tilcara" });
  const me = await call(NUEVO, "bol_me");
  assert.deepEqual([me.role, me.boleteria], ["boleteria", "Tilcara"]);
  await call(GENERAL, "acc_staff_set", { p_user: NUEVO, p_mode: "ninguna" });
  await assert.rejects(call(NUEVO, "bol_me"), perm(/^PERMISO:/));
  assert.equal((await db.query(`select count(*) from staff where user_id = $1`, [NUEVO])).rows[0].count, 1, "la fila queda: los boletos viejos siguen diciendo quién vendió");
  // quien entra con email no puede vender: necesita un usuario
  await assert.rejects(call(GENERAL, "acc_staff_set", { p_user: COBROS, p_mode: "guarda" }), perm(/^DATOS:Para vender/));
  await assert.rejects(call(GENERAL, "acc_staff_set", { p_user: NUEVO, p_mode: "boleteria", p_boleteria: " " }), perm(/^DATOS:Elegí la boletería/));
});

test("boletería: supervisar, cupos y avisos piden su permiso (antes: solo administradores)", async () => {
  // sin "Supervisar boletería" no vende; con el perfil Supervisor vende desde cualquier boletería
  await assert.rejects(call(RESERVAS, "bol_me"), perm(/^PERMISO:/));
  const sup = U(20);
  await db.query(`insert into auth.users(id, email) values ($1, 'sofi@x')`, [sup]);
  await db.query(`insert into acc_users(user_id, login, name) values ($1, 'sofi@x', 'Sofi')`, [sup]);
  await setRoles(sup, ["supervisor-boleteria"], [], [], "Sofi");
  const me = await call(sup, "bol_me");
  assert.deepEqual([me.admin, me.role], [true, "admin"]);
  // cupos externos: Operaciones sí, Reservas no
  await assert.rejects(call(RESERVAS, "quota_assign", { p_route: "jj-hy", p_date: DAY, p_time: TIME, p_platform: "Plataforma", p_count: 2 }), perm(/^PERMISO:/));
  const q = await call(JEFA, "quota_assign", { p_route: "jj-hy", p_date: DAY, p_time: TIME, p_platform: "Plataforma", p_count: 2 });
  assert.equal(q.seats.length, 2);
  assert.equal((await call(JEFA, "quota_release", { p_code: q.code })).released, 2);
  // avisos: Julia (avisos.publicar, sin ser vendedora) publica; Rosa los ve; alguien sin nada, no
  const n = await call(JEFA, "notice_post", { p_route: "jj-hy", p_date: DAY, p_time: TIME, p_kind: "demora", p_delay: 20 });
  assert.equal(n.kind, "demora");
  assert.ok((await call(RESERVAS, "notice_list")).length >= 1);
  await assert.rejects(call(RESERVAS, "notice_post", { p_route: "jj-hy", p_date: DAY, p_time: TIME, p_kind: "demora", p_delay: 5 }), perm(/^PERMISO:/));
  await assert.rejects(call(NADIE, "notice_list"), perm(/^PERMISO:/));
  // el guarda sigue publicando como antes
  assert.equal((await call(GUARDA, "notice_post", { p_route: "jj-hy", p_date: DAY, p_time: TIME, p_kind: "averia" })).kind, "averia");
});

test("la pantalla de usuarios trae todo: catálogo, perfiles, personas (con vendedores y generales) y el registro", async () => {
  const o = await call(JEFA, "acc_overview");
  assert.equal(o.permissions.length, 20);
  assert.equal(o.me.can_manage, true);
  const by = Object.fromEntries(o.users.map((u) => [u.user_id, u]));
  assert.equal(by[GENERAL].superadmin, true);
  assert.equal(by[GENERAL].manageable, false, "Julia no maneja a un general");
  assert.equal(by[VENDE].staff.role, "boleteria");
  assert.equal(by[VENDE].manageable, true);
  assert.equal(by[INACTIVO].active, false);
  assert.deepEqual(by[RESERVAS].roles, ["reservas"]);
  assert.ok(o.roles.find((r) => r.id === "reservas").users >= 1);
  const actions = new Set(o.log.map((l) => l.action));
  for (const a of ["usuario_alta", "usuario_cambio", "perfil_alta", "perfil_cambio", "perfil_baja", "general_alta", "general_baja", "venta"]) assert.ok(actions.has(a), a);
  const cambio = o.log.find((l) => l.action === "usuario_cambio" && l.target === "Nico" && l.actor === "Julia Jefa");
  assert.ok(cambio, "queda quién cambió a quién");
  assert.ok(cambio.detail.antes && cambio.detail.despues);
});

test("la migración se puede volver a correr: no pisa perfiles editados ni usuarios", async () => {
  await call(GENERAL, "acc_role_save", { p_id: "reservas", p_name: "Reservas", p_description: "", p_perms: ["reservas.ver"], p_create: false });
  const before = await eff(JEFA);
  await db.exec(SQL(MIGRATION));
  assert.deepEqual((await db.query(`select array_agg(perm order by perm) p from acc_role_permissions where role_id = 'reservas'`)).rows[0].p, ["reservas.ver"]);
  assert.deepEqual(await eff(JEFA), before);
  assert.deepEqual(await eff(RESERVAS), ["reservas.ver"]);
  assert.equal((await db.query(`select count(*) from pg_policies where qual like '%is_admin%' or with_check like '%is_admin%'`)).rows[0].count, 0, "ninguna regla depende ya de la lista fija de administradores");
});

test("la cuenta que muestra la pantalla mientras se edita (src/erp/perm-model.js) da lo mismo que la base en 300 combinaciones", async () => {
  const { model, appsOf } = await import("../../src/erp/perm-model.js");
  const O = await call(GENERAL, "acc_overview");
  const M = model(O.permissions);
  let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const pick = (list, max) => { const out = new Set(); const k = rnd(max + 1); for (let i = 0; i < k; i++) out.add(list[rnd(list.length)]); return [...out]; };
  const keys = O.permissions.map((p) => p.key);
  for (let i = 0; i < 300; i++) {
    const roles = O.roles.filter((r) => pick(O.roles.map((x) => x.id), 3).includes(r.id));
    const deny = pick(keys, 3), gone = M.withDeps(deny);
    const allow = pick(keys, 4).filter((k) => !gone.has(k)); // lo mismo que hace la pantalla antes de guardar
    await setRoles(NUEVO, roles.map((r) => r.id), allow, deny, "Nico");
    const want = await eff(NUEVO), got = [...M.effective(roles, allow, deny).all].sort();
    assert.deepEqual(got, want, `perfiles ${roles.map((r) => r.id)} dar ${allow} quitar ${deny}`);
    const apps = (await call(NUEVO, "acc_me")).apps, mine = appsOf(new Set(got), null, false);
    assert.equal(mine.erp, apps.erp); assert.equal(mine.web, apps.web); assert.equal(!!mine.boleteria, apps.boleteria);
  }
  await setRoles(NUEVO, [], [], [], "Nico");
});
