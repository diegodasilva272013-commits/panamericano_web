#!/usr/bin/env bash
# Pruebas de simultaneidad en un PostgreSQL real (dos conexiones a la vez). Datos ficticios.
# Uso: PSQL="psql -h /tmp -p 55432 -U postgres -d prueba" bash tools/concurrencia/probar.sh
set -u
PSQL=${PSQL:-"psql -h /tmp -p 55432 -U postgres -d prueba"}
ANA=00000000-0000-0000-0000-000000000002; BETO=00000000-0000-0000-0000-000000000003; AUT=00000000-0000-0000-0000-000000000005
DAY=$(TZ=America/Argentina/Jujuy date -d "+3 days" +%F)
as() { echo "begin; set local role authenticated; set local request.jwt.sub = '$1';"; }
$PSQL -q -v ON_ERROR_STOP=1 <<SQL >/dev/null
insert into auth.users(id, email) values ('00000000-0000-0000-0000-000000000001','admin@x'), ('$ANA','ana@b'), ('$BETO','beto@b'), ('$AUT','aut@x') on conflict do nothing;
insert into admins(user_id, email) values ('00000000-0000-0000-0000-000000000001','admin@x') on conflict do nothing;
insert into staff(user_id, username, name, boleteria, role) values ('$ANA','ana','Ana','San Salvador de Jujuy','boleteria'), ('$BETO','beto','Beto','San Salvador de Jujuy','boleteria') on conflict do nothing;
insert into acc_users(user_id, login, name) values ('$AUT','aut@x','Aurora') on conflict do nothing;
insert into acc_user_overrides(user_id, perm, allow) values ('$AUT','boleteria.descuentos', true), ('$AUT','boleteria.ventas', true) on conflict do nothing;
insert into site_content(id, data) values ('main', '{"booking":{"directOnly":true,"daysAhead":60},"routes":[{"id":"jj-lq","from":"San Salvador de Jujuy","to":"La Quiaca","stops":["Tilcara","La Quiaca"],"times":["09:30"],"direct":["09:30"],"fares":{"Tilcara":5000,"La Quiaca":15000}}]}')
  on conflict (id) do update set data = excluded.data;
insert into bol_windows(id, name, boleteria) values ('aaaaaaaa-0000-0000-0000-00000000000a','Ventanilla A','San Salvador de Jujuy'), ('bbbbbbbb-0000-0000-0000-00000000000b','Ventanilla B','San Salvador de Jujuy') on conflict do nothing;
insert into bol_window_users(window_id, user_id) values ('aaaaaaaa-0000-0000-0000-00000000000a','$ANA'), ('bbbbbbbb-0000-0000-0000-00000000000b','$BETO') on conflict do nothing;
insert into bol_cash_sessions(user_id, window_id, boleteria) select '$ANA','aaaaaaaa-0000-0000-0000-00000000000a','San Salvador de Jujuy' where not exists (select 1 from bol_cash_sessions where user_id='$ANA' and closed_at is null);
insert into bol_cash_sessions(user_id, window_id, boleteria) select '$BETO','bbbbbbbb-0000-0000-0000-00000000000b','San Salvador de Jujuy' where not exists (select 1 from bol_cash_sessions where user_id='$BETO' and closed_at is null);
SQL

echo "== 1) Ventanilla A vende el asiento 7 y la B lo bloquea EN EL MISMO MOMENTO (tramos que se cruzan)"
( { as $ANA; echo "select (bol_sell('jj-lq','$DAY','09:30',0,2,'{7}','[]',null,'efectivo','',null,null))->>'code' as venta_a; select pg_sleep(2); commit;"; } | $PSQL -q -t 2>&1 | sed 's/^/   A: /' ) &
sleep 0.5
( { as $BETO; echo "select bol_block('jj-lq','$DAY','09:30',0,2,'{7}','prueba') as bloqueo_b; commit;"; } | $PSQL -q -t 2>&1 | sed 's/^/   B: /' ) &
wait
$PSQL -t -c "select '   resultado: ' || count(*) || ' operación(es) vivas sobre el asiento 7: ' || string_agg(source, ',') from reservations where trip_date='$DAY' and seat='7' and status<>'cancelada'"

echo "== 2) Dos confirmaciones simultáneas con el mismo código de descuento"
REQ=$({ as $ANA; echo "select (bol_discount_request('jj-lq','$DAY','09:30',0,2,'{11,12}','prueba'))->>'id'; commit;"; } | $PSQL -q -t | tr -d ' ' | grep -v '^$')
CODE=$({ as $AUT; echo "select (bol_discount_decide('$REQ', true, 'monto', 3000, 'ok', 30))->>'code'; commit;"; } | $PSQL -q -t | tr -d ' ' | grep -v '^$')
{ as $ANA; echo "select bol_discount_unlock('$CODE')->>'ok'; commit;"; } | $PSQL -q -t >/dev/null
( { as $ANA; echo "select 'venta 1: total ' || ((bol_sell('jj-lq','$DAY','09:30',0,2,'{11,12}','[]',null,'efectivo','',null,'$REQ'))->>'total'); select pg_sleep(2); commit;"; } | $PSQL -q -t 2>&1 | sed 's/^/   1: /' ) &
sleep 0.5
( { as $ANA; echo "select 'venta 2: total ' || ((bol_sell('jj-lq','$DAY','09:30',0,2,'{11,12}','[]',null,'efectivo','',null,'$REQ'))->>'total'); commit;"; } | $PSQL -q -t 2>&1 | sed 's/^/   2: /' ) &
wait
$PSQL -t -c "select '   resultado: ' || count(*) || ' venta(s) con ese descuento; código ' || (select status from bol_discount_codes where request_id='$REQ') from bol_sale_discounts where request_id='$REQ'"
$PSQL -t -c "select '   huella guardada: ' || left(code_hash, 12) || '…; el código en claro aparece en la base: ' || exists(select 1 from bol_discount_codes c where c.code_hash like '%$CODE%') from bol_discount_codes where request_id='$REQ'"
