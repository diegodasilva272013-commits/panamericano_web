// Base de prueba igual a la de producción el 13/12 (antes de usuarios y permisos): storage con sus reglas, las columnas de
// las cuentas que usa Supabase y todas las actualizaciones ya pegadas. RESPALDO es el mismo respaldo que se tomó en producción.
import fs from "node:fs";
import { makeDb } from "./native-helpers.mjs";

export const SQL = (f) => fs.readFileSync(new URL("../../supabase/" + f, import.meta.url), "utf8");

export const RESPALDO = `
create schema if not exists respaldo_20261213;
do $$ declare r record; begin
  for r in select tablename from pg_tables where schemaname='public' order by 1 loop
    execute format('create table respaldo_20261213.%I as table public.%I', r.tablename, r.tablename);
  end loop;
end $$;
create table respaldo_20261213._policies as
  select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check from pg_policies where schemaname in ('public','storage');
create table respaldo_20261213._functions as
  select p.oid::regprocedure::text as signature, p.proname, pg_get_function_identity_arguments(p.oid) as args,
         pg_get_functiondef(p.oid) as definition, p.proacl::text as acl
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  left join pg_depend d on d.objid=p.oid and d.deptype='e'
  where n.nspname='public' and d.objid is null and p.prokind in ('f','p');`;

export async function replica() {
  const db = await makeDb();
  await db.exec(`create schema if not exists storage; create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text);
    alter table storage.objects enable row level security;
    alter table auth.users add column created_at timestamptz default now(), add column last_sign_in_at timestamptz, add column banned_until timestamptz,
      add column phone text, add column deleted_at timestamptz, add column encrypted_password text;
    create policy "archivos publicos de la web" on storage.objects for select using (bucket_id in ('site-media', 'hero-frames'));
    create policy "admin sube archivos" on storage.objects for insert to authenticated with check (bucket_id in ('site-media', 'hero-frames') and public.is_admin());
    create policy "admin reemplaza archivos" on storage.objects for update to authenticated using (bucket_id in ('site-media', 'hero-frames') and public.is_admin()) with check (bucket_id in ('site-media', 'hero-frames') and public.is_admin());
    create policy "admin borra archivos" on storage.objects for delete to authenticated using (bucket_id in ('site-media', 'hero-frames') and public.is_admin());`);
  for (const f of ["boleteria.sql", "actualizar-2026-12-03-guardas-y-avisos.sql", "actualizar-2026-12-03b-venta-sin-senal.sql",
    "actualizar-2026-12-05-plazo-de-pago.sql", "actualizar-2026-12-05b-intentos-de-pago.sql"]) await db.exec(SQL(f));
  return db;
}
