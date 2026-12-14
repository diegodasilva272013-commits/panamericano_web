// Puesta en marcha (supabase/puesta-en-marcha-2026-12-14-ventanillas.sql): una ventanilla por boletería con directos (Perico incluida,
// Iruya no) y el administrador general vende en cualquiera sin estar asignado.
import { test } from "node:test";
import assert from "node:assert/strict";
import { replica, SQL } from "./replica.mjs";
import { rpc } from "./helpers.mjs";
import fs from "node:fs";
test("el administrador general vende en cualquier ventanilla sin asignación", async () => {
  const db = await replica();
  for (const f of ["actualizar-2026-12-13-usuarios-y-permisos.sql", "actualizar-2026-12-13b-auditoria.sql", "actualizar-2026-12-14-boleteria-operacion.sql", "actualizar-2026-12-14b-facturacion-por-ventanilla.sql"]) await db.exec(SQL(f));
  const C = JSON.parse(fs.readFileSync(new URL("./fixtures/cotejo-2026-12-14.json", import.meta.url), "utf8"));
  C.boleterias = [{ name: "San Salvador de Jujuy" }, { name: "Tilcara" }, { name: "Humahuaca" }, { name: "Abra Pampa" }, { name: "La Quiaca" }, { name: "Iruya" }];
  await db.query(`insert into site_content(id, data) values ('main', $1) on conflict (id) do update set data = excluded.data`, [JSON.stringify(C)]);
  await db.exec(SQL("puesta-en-marcha-2026-12-14-ventanillas.sql")); await db.exec(SQL("puesta-en-marcha-2026-12-14-ventanillas.sql"));
  const A = "00000000-0000-0000-0000-000000000001";
  await db.query(`insert into auth.users(id, email) values ($1, 'adm@x')`, [A]); await db.query(`insert into admins(user_id, email) values ($1, 'adm@x')`, [A]);
  const ws = (await db.query(`select id, boleteria from bol_windows order by boleteria`)).rows;
  assert.deepEqual(ws.map((w) => w.boleteria), ["Abra Pampa", "Humahuaca", "La Quiaca", "Perico", "San Salvador de Jujuy", "Tilcara"]);
  const call = (fn, args) => rpc(db, "authenticated", A)(fn, args);
  const per = ws.find((w) => w.boleteria === "Perico");
  await call("bol_cash_open", { p_window: per.id, p_float: 0 });
  const d = new Date(Date.now() + 4 * 864e5).toISOString().slice(0, 10);
  const r = await call("bol_sell", { p_route: "jj-lq", p_date: d, p_time: "02:15", p_from: -1, p_to: 6, p_seats: '{"9"}', p_people: [], p_method: "efectivo", p_ref: "", p_price: null });
  assert.equal(+r.total, 30000);
  assert.equal((await call("bol_me", {})).window, "Perico · Ventanilla 1");
});
