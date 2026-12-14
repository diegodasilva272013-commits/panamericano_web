# Prueba de volver atrás en un PostgreSQL 16 real: base antes de la actualización → respaldo → actualización → datos ficticios → revertir.
# Arma /tmp/cotejo/antes.sql con tools/concurrencia/armar-base.mjs (cortando antes de la actualización 2026-12-14). Ver docs/BOLETERIA-OPERACION.md.
set -e
P="psql -h /tmp -p 55432 -v ON_ERROR_STOP=1 -q"
R=/home/user/panamericano_web/supabase
$P -c "drop database if exists rev" -c "create database rev"
$P -d rev -f /tmp/cotejo/antes.sql > /dev/null
huella() { $P -d rev -Atc "select md5(string_agg(p.oid::regprocedure::text||md5(pg_get_functiondef(p.oid))||(select string_agg(e.grantee::text||e.privilege_type, ',' order by e.grantee::text) from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) e), ',' order by p.oid::regprocedure::text)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f' and not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e')"; }
cons() { $P -d rev -Atc "select string_agg(conname||':'||pg_get_constraintdef(oid), ' | ' order by conname) from pg_constraint where conrelid='public.reservations'::regclass and contype='c'"; }
A=$(huella); CA=$(cons); TA=$($P -d rev -Atc "select count(*) from pg_tables where schemaname='public'")
echo "antes: funciones $A, tablas $TA"
$P -d rev -f $R/respaldar-2026-12-14-antes-de-boleteria.sql
$P -d rev -f $R/actualizar-2026-12-14-boleteria-operacion.sql > /dev/null
echo "respaldo tomado dos veces? (tiene que fallar):"; $P -d rev -f $R/respaldar-2026-12-14-antes-de-boleteria.sql 2>&1 | grep -o "ya está aplicada" || true
# datos de prueba ficticios en lo nuevo: un bloqueo, una ventanilla, un coche
$P -d rev <<'SQL'
insert into public.bol_windows (name, boleteria) values ('Ventanilla 1 (prueba)', 'San Salvador de Jujuy');
insert into public.coaches (number, floors, layout) values ('PRUEBA-1', 1, '[]'::jsonb);
insert into public.reservations (code, route_id, trip_date, trip_time, from_idx, to_idx, from_name, to_name, seat, passenger_name, source, status)
  values ('BLQ-PRUEBA', 'jj-lq', current_date + 5, '09:30', 0, 6, 'San Salvador de Jujuy', 'La Quiaca', '7', 'Bloqueo', 'bloqueo', 'confirmada');
insert into public.reservations (code, route_id, trip_date, trip_time, from_idx, to_idx, from_name, to_name, seat, passenger_name, source, status)
  values ('VTA-PRUEBA', 'jj-lq', current_date + 5, '09:30', 0, 6, 'San Salvador de Jujuy', 'La Quiaca', '8', 'Pasajero ficticio', 'boleteria', 'confirmada');
SQL
D=$(huella); echo "con la actualización: funciones $D"
$P -d rev -f $R/revertir-2026-12-14-boleteria-operacion.sql
B=$(huella); CB=$(cons); TB=$($P -d rev -Atc "select count(*) from pg_tables where schemaname='public'")
echo "después de volver atrás: funciones $B, tablas $TB"
[ "$A" = "$B" ] && echo "FUNCIONES Y PERMISOS: IGUALES A ANTES" || echo "FUNCIONES: DISTINTAS"
[ "$CA" = "$CB" ] && echo "REGLAS DE RESERVAS: IGUALES A ANTES" || { echo "REGLAS DE RESERVAS: queda la regla de canales nueva porque hubo un bloqueo (esperado: el bloqueo liberado sigue registrado como tal)"; echo "  antes:   $CA"; echo "  después: $CB"; }
[ "$TA" = "$TB" ] && echo "TABLAS DE PUBLIC: IGUALES A ANTES ($TB)" || echo "TABLAS: $TA vs $TB"
$P -d rev -c "select code, source, status, note from public.reservations where code like '%-PRUEBA' order by code"
$P -d rev -Atc "select string_agg(c.relname, ', ' order by c.relname) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='respaldo_20261214' and c.relname like 'revertido_%' and c.relname similar to 'revertido_(bol_windows|coaches|reservas_liberadas)%'"
$P -d rev -Atc "select 'permisos nuevos que quedan: '||count(*) from public.acc_permissions where key in ('boleteria.descuentos','boleteria.contingencia','servicios.coches','servicios.diagrama')"
