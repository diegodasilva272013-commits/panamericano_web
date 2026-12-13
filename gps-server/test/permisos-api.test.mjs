// api/users.js y api/staff.js (los que usan la clave de servicio) contra la base real en memoria: un cliente de Supabase
// de mentira que manda cada consulta a PGlite como "service_role" y guarda los usuarios de Auth en auth.users.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { makeDb, as, rpc } from "./helpers.mjs";
import { handle as users } from "../../api/users.js";
import { handle as staff } from "../../api/staff.js";

const SQL = (f) => fs.readFileSync(new URL("../../supabase/" + f, import.meta.url), "utf8");
const GENERAL = "00000000-0000-0000-0000-0000000000a1", JEFA = "00000000-0000-0000-0000-0000000000a2", ROSA = "00000000-0000-0000-0000-0000000000a3";
let db; const passwords = new Map();

function fakeSupabase(db, { withPerms = true } = {}) {
  const svc = (fn) => as(db, "service_role", fn);
  const wrap = async (fn) => { try { return { data: await fn(), error: null }; } catch (e) { return { data: null, error: { message: e.message, code: e.code } }; } };
  const from = (table) => {
    const q = { table, where: [], op: "select", cols: "*", row: null };
    const run = async (single) => wrap(async () => {
      const w = q.where.length ? " where " + q.where.map(([c], i) => `${c} = $${i + 1}`).join(" and ") : "";
      const vals = q.where.map(([, v]) => v);
      if (q.op === "select") { const r = await svc(() => db.query(`select ${q.cols} from ${table}${w}`, vals)); return single ? r.rows[0] ?? null : r.rows; }
      const keys = Object.keys(q.row), v2 = keys.map((k) => (q.row[k] !== null && typeof q.row[k] === "object" ? JSON.stringify(q.row[k]) : q.row[k]));
      if (q.op === "insert") return (await svc(() => db.query(`insert into ${table}(${keys}) values (${keys.map((_, i) => "$" + (i + 1))})`, v2))).affectedRows;
      const set = keys.map((k, i) => `${k} = $${i + 1}`).join(", ");
      const w2 = " where " + q.where.map(([c], i) => `${c} = $${i + 1 + keys.length}`).join(" and ");
      return (await svc(() => db.query(`update ${table} set ${set}${w2}`, [...v2, ...vals]))).affectedRows;
    });
    const api = {
      select(cols) { q.cols = cols.replace(/[^a-z_, ]/gi, ""); return api; },
      eq(c, v) { q.where.push([c, v]); return api; },
      maybeSingle: () => run(true),
      insert(row) { q.op = "insert"; q.row = row; return run(false); },
      update(row) { q.op = "update"; q.row = row; return api; },
      then: (ok, ko) => run(false).then(ok, ko),
    };
    return api;
  };
  return {
    from,
    rpc: (fn, args) => wrap(async () => {
      if (!withPerms && fn.startsWith("acc_")) throw Object.assign(new Error(`Could not find the function public.${fn}`), { code: "PGRST202" });
      return rpc(db, "service_role")(fn, args);
    }),
    auth: {
      getUser: async (token) => ({ data: { user: token ? { id: token } : null } }),
      admin: {
        createUser: async ({ email, password }) => wrap(async () => {
          if ((await db.query(`select 1 from auth.users where email = $1`, [email])).rows.length) throw new Error("A user with this email address has already been registered");
          const id = randomUUID(); await db.query(`insert into auth.users(id, email) values ($1, $2)`, [id, email]); passwords.set(id, password);
          return { user: { id, email } };
        }),
        deleteUser: async (id) => wrap(() => db.query(`delete from auth.users where id = $1`, [id])),
        getUserById: async (id) => wrap(async () => ({ user: (await db.query(`select id, email from auth.users where id = $1`, [id])).rows[0] ?? null })),
        updateUserById: async (id, attrs) => wrap(async () => {
          if (attrs.password) passwords.set(id, attrs.password);
          if (attrs.ban_duration) await db.query(`update auth.users set banned_until = case when $2 = 'none' then null else now() + interval '100 years' end where id = $1`, [id, attrs.ban_duration]);
          return { user: { id } };
        }),
      },
    },
  };
}

before(async () => {
  db = await makeDb();
  await db.exec(`grant all on all tables in schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    alter table auth.users add column created_at timestamptz default now(), add column last_sign_in_at timestamptz, add column banned_until timestamptz;`);
  for (const f of ["boleteria.sql", "actualizar-2026-12-03b-venta-sin-senal.sql", "actualizar-2026-12-13-usuarios-y-permisos.sql"]) await db.exec(SQL(f));
  await db.query(`insert into auth.users(id, email) values ($1, 'general@empresa.com'), ($2, 'jefa@boleteria.panamericano.app'), ($3, 'rosa@boleteria.panamericano.app')`, [GENERAL, JEFA, ROSA]);
  await db.query(`insert into admins(user_id, email) values ($1, 'general@empresa.com')`, [GENERAL]);
  await db.query(`insert into acc_users(user_id, login, name) values ($1, 'jefa', 'Julia'), ($2, 'rosa', 'Rosa')`, [JEFA, ROSA]);
  await rpc(db, "authenticated", GENERAL)("acc_user_save", { p_user: JEFA, p_name: "Julia", p_roles: "{operaciones}", p_allow: "{usuarios.administrar}", p_deny: "{}", p_note: "" });
  await rpc(db, "authenticated", GENERAL)("acc_user_save", { p_user: ROSA, p_name: "Rosa", p_roles: "{reservas}", p_allow: "{}", p_deny: "{}", p_note: "" });
});

test("crear usuario: con usuario o con email; queda la ficha sin permisos y el registro; los datos se validan", async () => {
  const sb = fakeSupabase(db);
  const [s1, r1] = await users({ sb, token: JEFA, body: { action: "create", login: " Marta.G ", name: "Marta  Gómez", password: "clave-segura", note: "caja tarde" } });
  assert.equal(s1, 200);
  assert.deepEqual([r1.login, r1.email], ["marta.g", "marta.g@boleteria.panamericano.app"]);
  const row = (await db.query(`select login, name, active, note from acc_users where user_id = $1`, [r1.user_id])).rows[0];
  assert.deepEqual(row, { login: "marta.g", name: "Marta Gómez", active: true, note: "caja tarde" });
  assert.deepEqual((await db.query(`select public.acc_effective($1) p`, [r1.user_id])).rows[0].p, [], "nace sin permisos: se los da el ERP con acc_user_save");
  assert.equal(passwords.get(r1.user_id), "clave-segura");
  const lg = (await db.query(`select actor_name, action, detail from acc_log where target_user = $1`, [r1.user_id])).rows[0];
  assert.deepEqual([lg.actor_name, lg.action, lg.detail.login], ["Julia", "usuario_alta", "marta.g"]);
  assert.ok(!JSON.stringify(lg).includes("clave-segura"), "la contraseña nunca va al registro");
  const [s2, r2] = await users({ sb, token: JEFA, body: { action: "create", login: "Carla@Empresa.com", name: "Carla", password: "12345678" } });
  assert.deepEqual([s2, r2.email], [200, "carla@empresa.com"]);
  // repetidos y datos malos
  assert.equal((await users({ sb, token: JEFA, body: { action: "create", login: "marta.g", name: "Otra", password: "12345678" } }))[0], 409);
  assert.equal((await users({ sb, token: JEFA, body: { action: "create", login: "general@empresa.com", name: "Otra", password: "12345678" } }))[0], 409);
  assert.equal((await users({ sb, token: JEFA, body: { action: "create", login: "con espacio", name: "Otra", password: "12345678" } }))[0], 400);
  assert.equal((await users({ sb, token: JEFA, body: { action: "create", login: "nuevo", name: "X", password: "12345678" } }))[0], 400);
  assert.equal((await users({ sb, token: JEFA, body: { action: "create", login: "nuevo", name: "Nuevo", password: "corta" } }))[0], 400);
});

test("sin sesión o sin permiso no se hace nada", async () => {
  const sb = fakeSupabase(db);
  assert.equal((await users({ sb, token: "", body: { action: "create", login: "zz1", name: "Zeta", password: "12345678" } }))[0], 401);
  const [s, r] = await users({ sb, token: ROSA, body: { action: "create", login: "zz1", name: "Zeta", password: "12345678" } });
  assert.deepEqual([s, r.error], [403, "permiso"]);
  assert.equal((await db.query(`select count(*) from auth.users where email like 'zz1@%'`)).rows[0].count, 0);
  assert.equal((await users({ sb: null, token: JEFA, body: {} }))[0], 503);
});

test("contraseña y bloqueo: solo a quien uno puede manejar; bloquear deja sin permisos y sin venta", async () => {
  const sb = fakeSupabase(db);
  assert.equal((await users({ sb, token: JEFA, body: { action: "password", user_id: ROSA, password: "nueva-clave" } }))[0], 200);
  assert.equal(passwords.get(ROSA), "nueva-clave");
  // a un general, a sí misma o a alguien que puede más, no
  assert.equal((await users({ sb, token: JEFA, body: { action: "password", user_id: GENERAL, password: "nueva-clave" } }))[0], 403);
  assert.equal((await users({ sb, token: JEFA, body: { action: "active", user_id: JEFA, active: false } }))[0], 403);
  // un vendedor creado por api/staff.js
  const [s1, v] = await staff({ sb, token: JEFA, body: { action: "create", username: "pedro", password: "12345678", name: "Pedro", boleteria: "Tilcara", role: "boleteria" } });
  assert.equal(s1, 200);
  assert.equal((await rpc(db, "authenticated", v.user_id)("bol_me")).boleteria, "Tilcara");
  const [s2] = await users({ sb, token: JEFA, body: { action: "active", user_id: v.user_id, active: false } });
  assert.equal(s2, 200);
  assert.ok((await db.query(`select banned_until from auth.users where id = $1`, [v.user_id])).rows[0].banned_until, "no puede iniciar sesión");
  await assert.rejects(rpc(db, "authenticated", v.user_id)("bol_me"), /^error: PERMISO|PERMISO:/, "aunque tenga una sesión abierta, no vende");
  assert.equal((await rpc(db, "authenticated", v.user_id)("acc_me")).apps.boleteria, false);
  await users({ sb, token: JEFA, body: { action: "active", user_id: ROSA, active: false } });
  assert.deepEqual((await db.query(`select public.acc_effective($1) p`, [ROSA])).rows[0].p, []);
  // habilitar devuelve todo como estaba
  await users({ sb, token: JEFA, body: { action: "active", user_id: v.user_id, active: true } });
  await users({ sb, token: JEFA, body: { action: "active", user_id: ROSA, active: true } });
  assert.equal((await rpc(db, "authenticated", v.user_id)("bol_me")).name, "Pedro");
  assert.deepEqual((await db.query(`select public.acc_effective($1) p`, [ROSA])).rows[0].p, ["avisos.ver", "reservas.editar", "reservas.ver"]);
  const acts = (await db.query(`select action from acc_log where target_user in ($1, $2) order by id`, [v.user_id, ROSA])).rows.map((r) => r.action);
  for (const a of ["usuario_alta", "contrasena", "acceso_bloqueado", "acceso_habilitado"]) assert.ok(acts.includes(a), a);
  assert.equal((await users({ sb, token: JEFA, body: { action: "active", user_id: "no-es-un-id" } }))[0], 400);
});

test("api/staff.js: con la base sin migrar sigue valiendo la regla vieja (solo la tabla admins)", async () => {
  const old = fakeSupabase(db, { withPerms: false });
  assert.equal((await staff({ sb: old, token: JEFA, body: { action: "create", username: "lucia", password: "12345678", name: "Lucía", boleteria: "Tilcara" } }))[0], 403);
  assert.equal((await staff({ sb: old, token: GENERAL, body: { action: "create", username: "lucia", password: "12345678", name: "Lucía", boleteria: "Tilcara" } }))[0], 200);
  // con la base migrada, quien tenga "Administrar usuarios" crea vendedores; quien no, no
  const sb = fakeSupabase(db);
  assert.equal((await staff({ sb, token: ROSA, body: { action: "create", username: "mario", password: "12345678", name: "Mario", boleteria: "Tilcara" } }))[0], 403);
  assert.equal((await staff({ sb, token: JEFA, body: { action: "create", username: "mario", password: "12345678", name: "Mario", boleteria: "Tilcara" } }))[0], 200);
});
