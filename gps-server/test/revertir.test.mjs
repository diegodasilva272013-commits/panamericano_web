// Volver atrás la actualización de usuarios y permisos (supabase/revertir-2026-12-13-usuarios-y-permisos.sql):
// se arma una base igual a la de producción antes de la actualización, se toma el mismo respaldo que se tomó en producción,
// se aplica la actualización y se vuelve atrás. Las reglas, las funciones y los datos tienen que quedar idénticos a antes.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { SQL, RESPALDO, replica } from "./replica.mjs";

let db;

const snapshot = async () => ({
  policies: (await db.query(`select schemaname, tablename, policyname, permissive, roles::text, cmd, qual, with_check from pg_policies
                              where schemaname in ('public','storage') order by 1, 2, 3`)).rows,
  functions: (await db.query(`select p.oid::regprocedure::text sig, md5(pg_get_functiondef(p.oid)) d, p.proacl::text acl
                               from pg_proc p join pg_namespace n on n.oid = p.pronamespace left join pg_depend x on x.objid = p.oid and x.deptype = 'e'
                               where n.nspname = 'public' and x.objid is null and p.prokind in ('f','p') order by 1`)).rows,
  tables: (await db.query(`select tablename from pg_tables where schemaname = 'public' order by 1`)).rows.map((r) => r.tablename),
  data: (await db.query(`select md5(string_agg(x::text, '|' order by x::text)) h from (
            select row_to_json(r)::text x from reservations r union all select row_to_json(a)::text from admins a union all
            select row_to_json(s)::text from site_content s union all select row_to_json(p)::text from payments p) q`)).rows[0].h,
});

before(async () => {
  db = await replica();
  await db.query(`insert into auth.users(id, email) values ('00000000-0000-0000-0000-000000000001', 'admin@x')`);
  await db.query(`insert into admins(user_id, email) values ('00000000-0000-0000-0000-000000000001', 'admin@x')`);
  await db.query(`insert into site_content(id, data) values ('main', '{"routes":[]}')`);
  await db.query(`insert into reservations (code, route_id, trip_date, trip_time, from_idx, to_idx, from_name, to_name, seat, passenger_name, fare, status, source)
    values ('PB-AAAAAA', 'jj-hy', '2030-01-15', '08:00', 0, 2, 'A', 'B', '1', 'Laura', 9000, 'confirmada', 'web')`);
  await db.query(`insert into payments (code, amount) values ('PB-AAAAAA', 9000)`);
});

test("aplicar la actualización y volver atrás deja reglas, funciones, tablas y datos exactamente como antes; y se puede volver a aplicar", async () => {
  const antes = await snapshot();
  await db.exec(RESPALDO);
  await db.exec(SQL("actualizar-2026-12-13-usuarios-y-permisos.sql"));
  const durante = await snapshot();
  assert.notDeepEqual(durante.policies, antes.policies, "la actualización cambia las reglas");
  assert.ok(durante.tables.includes("acc_users"));
  await db.query(`insert into acc_users(user_id, login, name) values ('00000000-0000-0000-0000-000000000001', 'admin', 'Admin')`);

  await db.exec(SQL("revertir-2026-12-13-usuarios-y-permisos.sql"));
  const despues = await snapshot();
  assert.deepEqual(despues.policies, antes.policies);
  assert.deepEqual(despues.functions, antes.functions);
  assert.deepEqual(despues.tables, antes.tables);
  assert.equal(despues.data, antes.data);
  // lo cargado en las tablas nuevas quedó guardado
  assert.equal((await db.query(`select count(*)::int n from respaldo_20261213.revertido_acc_users`)).rows[0].n, 1);

  // y se puede volver a aplicar después de volver atrás
  await db.exec(SQL("actualizar-2026-12-13-usuarios-y-permisos.sql"));
  assert.deepEqual((await snapshot()).policies, durante.policies);
});
