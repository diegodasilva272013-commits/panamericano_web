// Auditoría (supabase/actualizar-2026-12-13b-auditoria.sql): cada alta, cambio o baja queda registrada con quién, cuándo,
// qué tabla y qué cambió; el registro solo lo lee quien tiene "Ver la auditoría"; y la vuelta atrás deja todo como antes
// sin perder el registro. La base de prueba es igual a la de producción (las mismas actualizaciones pegadas).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { SQL, RESPALDO, replica } from "./replica.mjs";
const ADMIN = "00000000-0000-0000-0000-000000000001", ANA = "00000000-0000-0000-0000-000000000002", PEPE = "00000000-0000-0000-0000-000000000003";
let db;

// Como lo hace Supabase: el rol de la base, los datos de la sesión (request.jwt.claims) y los encabezados del pedido.
async function as(role, { sub = "", headers = {}, path = "" } = {}, fn) {
  const claims = JSON.stringify({ role, ...(sub ? { sub } : {}) });
  await db.query(`select set_config('request.jwt.sub', $1, false), set_config('request.jwt.claims', $2, false),
                         set_config('request.headers', $3, false), set_config('request.path', $4, false)`, [sub, claims, JSON.stringify(headers), path]);
  await db.exec(`set role ${role}`);
  try { return await fn(); } finally {
    await db.exec(`reset role`);
    await db.query(`select set_config('request.jwt.sub', '', false), set_config('request.jwt.claims', '', false), set_config('request.headers', '', false), set_config('request.path', '', false)`);
  }
}
const last = async (tabla) => (await db.query(`select * from audit_log where tabla = $1 order by id desc limit 1`, [tabla])).rows[0];
const count = async () => (await db.query(`select count(*)::int n from audit_log`)).rows[0].n;

const snapshot = async () => ({
  triggers: (await db.query(`select tgrelid::regclass::text t, tgname from pg_trigger where not tgisinternal order by 1, 2`)).rows,
  functions: (await db.query(`select p.oid::regprocedure::text sig, md5(pg_get_functiondef(p.oid)) d, p.proacl::text acl from pg_proc p
                               join pg_namespace n on n.oid = p.pronamespace left join pg_depend x on x.objid = p.oid and x.deptype = 'e'
                               where n.nspname = 'public' and x.objid is null and p.prokind in ('f','p') order by 1`)).rows,
  policies: (await db.query(`select schemaname, tablename, policyname, roles::text, cmd, qual, with_check from pg_policies order by 1, 2, 3`)).rows,
  tables: (await db.query(`select tablename from pg_tables where schemaname = 'public' order by 1`)).rows.map((r) => r.tablename),
  perms: (await db.query(`select key from acc_permissions order by 1`)).rows.map((r) => r.key),
  data: (await db.query(`select md5(string_agg(x, '|' order by x)) h from (
            select row_to_json(r)::text x from reservations r union all select row_to_json(p)::text from payments p union all
            select row_to_json(u)::text from acc_users u union all select row_to_json(k)::text from ticket_keys k) q`)).rows[0].h,
});

before(async () => {
  db = await replica();
  await db.query(`insert into auth.users(id, email) values ($1, 'admin@x')`, [ADMIN]);
  await db.query(`insert into admins(user_id, email) values ($1, 'admin@x')`, [ADMIN]);
  await db.query(`insert into site_content(id, data) values ('main', '{"routes":[]}')`);
  await db.query(`insert into reservations (code, route_id, trip_date, trip_time, from_idx, to_idx, from_name, to_name, seat, passenger_name, fare, status, source)
    values ('PB-AAAAAA', 'jj-hy', '2030-01-15', '08:00', 0, 2, 'A', 'B', '1', 'Laura', 9000, 'confirmada', 'web')`);
  await db.query(`insert into payments (code, amount) values ('PB-AAAAAA', 9000)`);
  // como en Supabase: las personas conectadas y el servidor tienen acceso a las tablas (las reglas RLS deciden qué filas)
  await db.exec(`grant select, insert, update, delete on all tables in schema public to authenticated, service_role`);
  // como en Supabase: toda tabla nueva nace con todos los permisos para las personas y el servidor (la migración los tiene que sacar)
  await db.exec(`alter default privileges in schema public grant all on tables to anon, authenticated, service_role`);
  // producción: se tomó el respaldo y se aplicó usuarios y permisos
  await db.exec(RESPALDO);
  await db.exec(SQL("actualizar-2026-12-13-usuarios-y-permisos.sql"));
  await db.query(`insert into auth.users(id, email, encrypted_password) values ($1, 'ana@x', 'h2'), ($2, 'pepe@x', 'h3')`, [ANA, PEPE]);
  await db.query(`insert into acc_users(user_id, login, name) values ($1, 'ana', 'Ana Gómez'), ($2, 'pepe', 'Pepe')`, [ANA, PEPE]);
  await db.query(`insert into acc_user_roles(user_id, role_id) values ($1, 'cobros-finanzas'), ($2, 'reservas')`, [ANA, PEPE]);
  await db.exec(`grant select, insert, update, delete on all tables in schema public to authenticated, service_role`);
  await db.query(`insert into ticket_keys (id, secret) values (1, 'clave-secreta') on conflict (id) do update set secret = excluded.secret`);
});

let antes, conAuditoria;

test("aplicar la auditoría no cambia datos, reglas ni funciones que ya estaban", async () => {
  antes = await snapshot();
  await db.exec(SQL("actualizar-2026-12-13b-auditoria.sql"));
  conAuditoria = await snapshot();
  assert.equal(conAuditoria.data, antes.data);
  assert.deepEqual(conAuditoria.policies, antes.policies, "no agrega ni cambia reglas");
  const viejas = new Map(antes.functions.map((f) => [f.sig, f]));
  for (const f of conAuditoria.functions) if (viejas.has(f.sig)) assert.deepEqual(f, viejas.get(f.sig), `no toca ${f.sig}`);
  assert.ok(conAuditoria.perms.includes("auditoria.ver"));
  const tablas = (await db.query(`select distinct tabla from audit_log order by 1`)).rows.map((r) => r.tabla);
  assert.deepEqual(tablas.filter((t) => !t.startsWith("acc_")), [], "lo único que registra al aplicarla es el permiso nuevo");
  await db.exec(SQL("actualizar-2026-12-13b-auditoria.sql")); // se puede volver a correr
  assert.deepEqual((await snapshot()).triggers, conAuditoria.triggers);
});

test("audita todas las tablas menos la telemetría de los GPS y la copia del historial de la web, y también las cuentas", async () => {
  const st = (await db.query(`select public.audit_status() s`)).rows[0].s;
  assert.deepEqual(st.sin_auditar, []);
  for (const t of ["reservations", "payments", "payment_orders", "payment_events", "acc_users", "acc_log", "site_content", "expenses", "ticket_keys", "auth.users"])
    assert.ok(st.auditadas.includes(t), t);
  for (const t of ["gps_positions", "vehicle_state", "gps_unknown_devices", "site_content_history"]) assert.ok(!st.auditadas.includes(t), t);
});

test("una persona del ERP que carga un cobro queda registrada; un cambio guarda solo lo que cambió", async () => {
  const n0 = await count();
  await as("authenticated", { sub: ANA }, () => db.query(`insert into payments (code, amount, method) values ('PB-AAAAAA', 500, 'efectivo')`));
  const a = await last("payments");
  assert.equal(a.accion, "alta"); assert.equal(a.actor, ANA); assert.equal(a.via, "usuario");
  assert.equal(+a.despues.amount, 500); assert.equal(a.antes, null);
  assert.equal(await count(), n0 + 1);

  await as("authenticated", { sub: ADMIN }, () => db.query(`update reservations set note = 'llamó' where code = 'PB-AAAAAA'`));
  const c = await last("reservations");
  assert.equal(c.accion, "cambio"); assert.equal(c.actor, ADMIN);
  assert.equal(c.antes.note, ""); assert.equal(c.despues.note, "llamó");
  assert.ok(!("passenger_name" in c.despues), "solo lo que cambió");

  const n1 = await count();
  await as("authenticated", { sub: ADMIN }, () => db.query(`update reservations set note = 'llamó' where code = 'PB-AAAAAA'`));
  assert.equal(await count(), n1, "guardar igual no deja fila");

  await as("authenticated", { sub: ANA }, () => db.query(`delete from payments where amount = 500`));
  const b = await last("payments");
  assert.equal(b.accion, "baja"); assert.equal(+b.antes.amount, 500); assert.equal(b.despues, null);
});

test("el servidor dice quién fue (x-actor) y solo se le cree al servidor, nunca al navegador", async () => {
  await as("service_role", { headers: { "x-actor": ADMIN }, path: "/acc_users" }, () => db.query(`update acc_users set active = false where user_id = $1`, [PEPE]));
  const s = await last("acc_users");
  assert.equal(s.actor, ADMIN); assert.equal(s.via, "servidor"); assert.equal(s.origen, "/acc_users");

  await as("service_role", { path: "/rpc/pay_register" }, () => db.query(`update payments set ref = 'mp-1' where code = 'PB-AAAAAA'`));
  const p = await last("payments");
  assert.equal(p.actor, null); assert.equal(p.via, "servidor"); assert.equal(p.origen, "/rpc/pay_register");

  await as("authenticated", { sub: ANA, headers: { "x-actor": ADMIN } }, () => db.query(`update payments set note = 'x' where code = 'PB-AAAAAA'`));
  assert.equal((await last("payments")).actor, ANA);

  await as("anon", { headers: { "x-actor": ADMIN } }, () => db.query(`select 1`));
  const viaWeb = (await db.query(`select set_config('request.jwt.claims', '{"role":"anon"}', true), set_config('request.headers', '{"x-actor":"${ADMIN}"}', true), (public.audit_who()).*`)).rows[0];
  assert.equal(viaWeb.actor, null); assert.equal(viaWeb.via, "web");
});

test("la clave secreta de los boletos no se copia al registro", async () => {
  await db.query(`update ticket_keys set secret = 'otra-clave'`);
  const k = await last("ticket_keys");
  assert.ok(k, "se registra el cambio");
  assert.equal(k.antes.secret, "(oculto)"); assert.equal(k.despues.secret, "(oculto)");
  assert.ok(!JSON.stringify(k).includes("otra-clave") && !JSON.stringify(k).includes("clave-secreta"));
});

test("cuentas: alta, inicio de sesión, contraseña, sin guardar nunca la contraseña", async () => {
  await db.query(`insert into auth.users(id, email, encrypted_password) values ('00000000-0000-0000-0000-000000000009', 'nueva@x', 'hash-secreto')`);
  let u = await last("auth.users");
  assert.equal(u.accion, "alta"); assert.equal(u.despues.email, "nueva@x");
  await db.query(`update auth.users set last_sign_in_at = now() where email = 'nueva@x'`);
  u = await last("auth.users");
  assert.equal(u.actor, "00000000-0000-0000-0000-000000000009", "el inicio de sesión lo hace la persona");
  await db.query(`update auth.users set encrypted_password = 'hash-nuevo' where email = 'nueva@x'`);
  u = await last("auth.users");
  assert.equal(u.despues.contrasena, "cambiada");
  const all = JSON.stringify((await db.query(`select antes, despues from audit_log where tabla = 'auth.users'`)).rows);
  assert.ok(!all.includes("hash-"), "nunca la contraseña");
});

test("el registro solo lo lee quien tiene «Ver la auditoría», con filtros; nadie lo escribe ni lo borra", async () => {
  const r = await as("authenticated", { sub: ADMIN }, async () => (await db.query(`select audit_list() r`)).rows[0].r);
  assert.ok(r.total > 0 && r.filas.length === Math.min(r.total, 200));
  assert.ok(r.por_tabla.some((x) => x.tabla === "payments"));
  assert.equal(r.por_persona.find((x) => x.actor === ANA).nombre, "Ana Gómez");
  const solo = await as("authenticated", { sub: ADMIN }, async () => (await db.query(`select audit_list(p_tabla => 'payments', p_accion => 'baja') r`)).rows[0].r);
  assert.ok(solo.filas.length >= 1 && solo.filas.every((f) => f.tabla === "payments" && f.accion === "baja"));
  const pag = await as("authenticated", { sub: ADMIN }, async () => (await db.query(`select audit_list(p_limite => 2) r`)).rows[0].r);
  assert.equal(pag.filas.length, 2); assert.equal(pag.mas, true);
  const sig = await as("authenticated", { sub: ADMIN }, async () => (await db.query(`select audit_list(p_limite => 2, p_antes_de => $1) r`, [pag.filas[1].id])).rows[0].r);
  assert.ok(sig.filas[0].id < pag.filas[1].id);

  await db.query(`update acc_users set active = true where user_id = $1`, [PEPE]);
  await assert.rejects(as("authenticated", { sub: PEPE }, () => db.query(`select audit_list()`)), /PERMISO/);
  await assert.rejects(as("authenticated", { sub: ANA }, () => db.query(`select audit_list()`)), /PERMISO/);
  await db.query(`insert into acc_user_overrides(user_id, perm, allow) values ($1, 'auditoria.ver', true)`, [ANA]);
  await as("authenticated", { sub: ANA }, () => db.query(`select audit_list()`));
  assert.equal((await db.query(`select count(*)::int n from acc_role_permissions where role_id = 'administracion' and perm = 'auditoria.ver'`)).rows[0].n, 1);

  for (const role of ["authenticated", "anon"]) {
    await assert.rejects(as(role, { sub: ADMIN }, () => db.query(`select * from audit_log`)), /permission denied/);
    await assert.rejects(as(role, { sub: ADMIN }, () => db.query(`delete from audit_log`)), /permission denied/);
    await assert.rejects(as(role, { sub: ADMIN }, () => db.query(`insert into audit_log(tabla, accion, via) values ('x', 'alta', 'web')`)), /permission denied/);
  }
  await assert.rejects(as("anon", {}, () => db.query(`select audit_list()`)), /permission denied/);
  // el servidor (clave de servicio) lo puede leer pero no cambiar ni borrar
  await as("service_role", {}, () => db.query(`select count(*) from audit_log`));
  await assert.rejects(as("service_role", {}, () => db.query(`delete from audit_log`)), /permission denied/);
  await assert.rejects(as("service_role", {}, () => db.query(`update audit_log set actor = null`)), /permission denied/);
});

test("volver atrás deja todo como antes, guarda el registro aparte, y se puede volver a aplicar", async () => {
  const filas = await count();
  await db.exec(SQL("revertir-2026-12-13b-auditoria.sql"));
  const despues = await snapshot();
  assert.deepEqual(despues.triggers, antes.triggers);
  assert.deepEqual(despues.functions, antes.functions);
  assert.deepEqual(despues.policies, antes.policies);
  assert.deepEqual(despues.tables, antes.tables);
  assert.deepEqual(despues.perms, antes.perms);
  const guardado = (await db.query(`select tablename from pg_tables where schemaname = 'respaldo_20261213' and tablename like 'audit_log_%'`)).rows;
  assert.equal(guardado.length, 1);
  assert.equal((await db.query(`select count(*)::int n from respaldo_20261213.${guardado[0].tablename}`)).rows[0].n, filas, "el registro no se pierde");
  const copia = (await db.query(`select tablename from pg_tables where schemaname = 'respaldo_20261213' and tablename like 'revertido_auditoria_permiso_%'`)).rows[0].tablename;
  assert.equal((await db.query(`select count(*)::int n from respaldo_20261213.${copia}`)).rows[0].n, 2, "a quién estaba dado (perfil y Ana)");

  await db.exec(SQL("actualizar-2026-12-13b-auditoria.sql"));
  assert.deepEqual((await snapshot()).triggers, conAuditoria.triggers);
  assert.ok(!(await db.query(`select 1 from audit_log where tabla = 'payments'`)).rows.length);
});

test("con la auditoría puesta, volver atrás las dos (primero la auditoría) deja la base sin usuarios y permisos", async () => {
  await db.exec(SQL("revertir-2026-12-13b-auditoria.sql"));
  await db.exec(SQL("revertir-2026-12-13-usuarios-y-permisos.sql"));
  assert.equal((await db.query(`select count(*)::int n from pg_policies where policyname like 'permiso:%'`)).rows[0].n, 0);
  assert.equal((await db.query(`select count(*)::int n from pg_tables where schemaname = 'public' and (tablename like 'acc_%' or tablename = 'audit_log')`)).rows[0].n, 0);
  assert.equal((await db.query(`select count(*)::int n from pg_trigger where tgname = 'auditoria'`)).rows[0].n, 0);
});
