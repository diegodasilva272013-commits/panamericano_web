# Ensayo completo del pase a producción en un PostgreSQL 16 real: base de antes + recorridos publicados → respaldo → actualización → horarios y tarifas 2026 → verificación.
set -e
P="psql -h /tmp -p 55432 -v ON_ERROR_STOP=1 -q"
R=/home/user/panamericano_web/supabase
$P -c "drop database if exists pase" -c "create database pase"
$P -d pase -f /tmp/cotejo/antes.sql > /dev/null 2>&1
$P -d pase <<'SQL'
\set snap `cat /home/user/panamericano_web/tools/revertir/recorridos-publicados-2026-12-14.json`
insert into public.site_content(id, data) values ('main', :'snap'::jsonb) on conflict (id) do update set data = excluded.data;
SQL
echo "== 1) respaldo"; $P -d pase -f $R/respaldar-2026-12-14-antes-de-boleteria.sql 2>&1 | grep -v NOTICE
echo "== 2) actualización"; $P -d pase -f $R/actualizar-2026-12-14-boleteria-operacion.sql > /dev/null 2>&1 && echo ok
echo "== 3) horarios y tarifas 2026"; $P -d pase -f $R/cotejo-2026-12-14-horarios-directos.sql 2>&1 | grep -v NOTICE | tail -16
echo "== 4) verificación"; $P -d pase -f $R/verificar-2026-12-14-boleteria.sql
