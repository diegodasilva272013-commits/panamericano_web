# Corre supabase/cotejo-2026-12-14-horarios-directos.sql dos veces sobre una copia de los recorridos publicados (snap-prod.json, sin ventas) en un PostgreSQL 16 real, con reservas ficticias para el paso 1.
set -e
P="psql -h /tmp -p 55432 -v ON_ERROR_STOP=1 -q"
$P -c "drop database if exists cotejo" -c "create database cotejo"
$P -d cotejo <<'SQL'
create table public.site_content(id text primary key, data jsonb);
create table public.reservations(code text, route_id text, trip_date date, trip_time text, from_name text, to_name text, source text, status text);
insert into public.reservations values
 ('R1','jj-lq', current_date+3, '10:45','San Salvador de Jujuy','La Quiaca','web','pendiente'),
 ('R2','jj-lq', current_date+3, '13:15','San Salvador de Jujuy','La Quiaca','web','pendiente'),
 ('R3','lq-jj', current_date+4, '13:15','La Quiaca','San Salvador de Jujuy','boleteria','confirmada'),
 ('R4','jj-lq', current_date+4, '09:30','San Salvador de Jujuy','Purmamarca','admin','confirmada'),
 ('R5','jj-lq', current_date+4, '09:30','Tilcara','Humahuaca','boleteria','confirmada');
\set snap `cat /home/user/panamericano_web/tools/revertir/recorridos-publicados-2026-12-14.json`
insert into public.site_content values ('main', :'snap'::jsonb);
SQL
for i in 1 2; do echo "=== corrida $i"; $P -d cotejo -f /home/user/panamericano_web/supabase/cotejo-2026-12-14-horarios-directos.sql; done
