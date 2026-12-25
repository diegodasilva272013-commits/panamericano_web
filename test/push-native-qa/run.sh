#!/usr/bin/env bash
set -euo pipefail
D="$(cd "$(dirname "$0")/../.." && pwd)"; W="$(mktemp -d "${TMPDIR:-/tmp}/pan-push-qa.XXXXXXXX")"; chmod 700 "$W"; cd "$D"; echo "Local QA logs: $W"
PG_BIN="$(realpath "${1:?path to PostgreSQL 17 binaries required}")"; test -x "$PG_BIN/initdb"; test -x "$PG_BIN/psql"
export PATH="$PG_BIN:/usr/bin:/bin" PGDATA="$W/pgdata"
unset SUPABASE_ACCESS_TOKEN SUPABASE_SERVICE_ROLE_KEY SUPABASE_URL DATABASE_URL PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE PGSERVICE PGHOSTADDR
/usr/bin/python3 - "$W" <<'PY'
import pathlib,sys,secrets,socket
p=pathlib.Path(sys.argv[1])
(p/'pw').write_text(secrets.token_hex(24))
with socket.socket() as s:s.bind(('127.0.0.1',0));(p/'port').write_text(str(s.getsockname()[1]))
PY
initdb -D "$PGDATA" -U postgres --pwfile="$W/pw" --auth=scram-sha-256 --locale=C --encoding=UTF8 > "$W/init.log" 2>&1
export PGHOST=127.0.0.1 PGPORT="$(cat "$W/port")" PGUSER=postgres PGPASSWORD="$(cat "$W/pw")" PGDATABASE=postgres
pg_ctl -D "$PGDATA" -o "-c listen_addresses=127.0.0.1 -c port=$PGPORT -c unix_socket_directories='' -c ssl=off" -l "$W/server.log" -w start
trap 'pg_ctl -D "$PGDATA" -m fast -w stop >/dev/null || true' EXIT
[ "$(psql -XqAt -c 'show data_directory')" = "$PGDATA" ]
psql -X -v ON_ERROR_STOP=1 > "$W/boot.log" 2>&1 <<'SQL'
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;create schema auth;
create table auth.users(id uuid primary key,email text,created_at timestamptz default now(),last_sign_in_at timestamptz,banned_until timestamptz,phone text,deleted_at timestamptz,encrypted_password text);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.sub',true),'')::uuid $$;
create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),not_after timestamptz);
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
create schema extensions;create extension pgcrypto with schema extensions;
create schema vault;create table vault.decrypted_secrets(name text primary key,decrypted_secret text not null);
grant usage on schema auth to anon,authenticated,service_role;grant execute on function auth.uid() to anon,authenticated,service_role;
SQL
sed '/-- 4) ARCHIVOS/,$d' supabase/schema.sql | psql -X -v ON_ERROR_STOP=1 >> "$W/boot.log" 2>&1
psql -X -v ON_ERROR_STOP=1 >> "$W/boot.log" 2>&1 <<'SQL'
create schema storage;create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
alter table storage.objects enable row level security;
create policy "archivos publicos de la web" on storage.objects for select using (bucket_id in ('site-media','hero-frames'));
create policy "admin sube archivos" on storage.objects for insert to authenticated with check (bucket_id in ('site-media','hero-frames') and public.is_admin());
create policy "admin reemplaza archivos" on storage.objects for update to authenticated using (bucket_id in ('site-media','hero-frames') and public.is_admin()) with check (bucket_id in ('site-media','hero-frames') and public.is_admin());
create policy "admin borra archivos" on storage.objects for delete to authenticated using (bucket_id in ('site-media','hero-frames') and public.is_admin());
grant usage on schema public to anon,authenticated,service_role;
SQL
for f in booking.sql erp.sql pagos.sql flota.sql envivo.sql boleteria.sql actualizar-2026-12-03-guardas-y-avisos.sql actualizar-2026-12-03b-venta-sin-senal.sql actualizar-2026-12-05-plazo-de-pago.sql actualizar-2026-12-05b-intentos-de-pago.sql actualizar-2026-12-13-usuarios-y-permisos.sql actualizar-2026-12-13b-auditoria.sql actualizar-2026-12-14-boleteria-operacion.sql actualizar-2026-12-15-descuentos-libres.sql actualizar-2026-12-15b-descuentos-sin-codigo.sql actualizar-2026-12-15c-boleterias-venden-todo.sql actualizar-2026-12-24-solo-jujuy-venta-todas.sql actualizar-2026-12-24-descuento-admin-directo.sql actualizar-2026-12-24-medios-ventanilla.sql actualizar-2026-12-24-control-subida.sql actualizar-2026-12-24-comisiones-boleteria.sql; do
 if ! psql -X -v ON_ERROR_STOP=1 -f "$D/supabase/$f" >> "$W/boot.log" 2>&1; then echo "ERROR $f";tail -20 "$W/boot.log";exit 1;fi
 echo "ok $f"
done
psql -X -v ON_ERROR_STOP=1 -f "$D/supabase/actualizar-2026-12-24-push-descuentos.sql" >> "$W/boot.log" 2>&1
/usr/bin/python3 "$D/test/push-native-qa/push-sql-test.py" 

psql -X -v ON_ERROR_STOP=1 -f "$D/test/push-native-qa/push-dispatch-stub.sql" >> "$W/boot.log" 2>&1
sed "/^create extension if not exists pg_net;$/d;/^create extension if not exists pg_cron;$/d" "$D/supabase/actualizar-2026-12-24-push-despacho.sql" | psql -X -v ON_ERROR_STOP=1 >> "$W/boot.log" 2>&1
/usr/bin/python3 "$D/test/push-native-qa/push-scheduler-test.py"
