// Arma, en un archivo SQL, la misma base que usan las pruebas (replica de producción del 13/12 + usuarios y permisos +
// auditoría + operación de boletería), para cargarla en un PostgreSQL real y probar operaciones simultáneas de verdad
// (PGlite usa una sola conexión y no puede probar dos boleterías apretando a la vez).
//   node tools/concurrencia/armar-base.mjs > /tmp/base.sql && psql -f /tmp/base.sql
import fs from "node:fs";
const S = (f) => fs.readFileSync(new URL("../../supabase/" + f, import.meta.url), "utf8");
let schema = S("schema.sql"); schema = schema.slice(0, schema.indexOf("-- 4) ARCHIVOS"));
const out = [
  `create extension if not exists btree_gist;
   do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
   do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
   do $$ begin create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;
   create schema auth; create table auth.users(id uuid primary key, email text, created_at timestamptz default now(), last_sign_in_at timestamptz, banned_until timestamptz, phone text, deleted_at timestamptz, encrypted_password text);
   create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.sub', true), '')::uuid $$;
   grant usage on schema auth to anon, authenticated, service_role; grant execute on function auth.uid() to anon, authenticated, service_role;`,
  schema, S("booking.sql"), S("erp.sql"), S("pagos.sql"), S("flota.sql"), S("envivo.sql"),
  `grant usage on schema public to anon, authenticated, service_role;
   create schema if not exists storage; create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text);
   alter table storage.objects enable row level security;`,
  ...["boleteria.sql", "actualizar-2026-12-03-guardas-y-avisos.sql", "actualizar-2026-12-03b-venta-sin-senal.sql", "actualizar-2026-12-05-plazo-de-pago.sql",
      "actualizar-2026-12-05b-intentos-de-pago.sql", "actualizar-2026-12-13-usuarios-y-permisos.sql", "actualizar-2026-12-13b-auditoria.sql",
      "actualizar-2026-12-14-boleteria-operacion.sql"].map(S),
];
process.stdout.write(out.join("\n;\n"));
