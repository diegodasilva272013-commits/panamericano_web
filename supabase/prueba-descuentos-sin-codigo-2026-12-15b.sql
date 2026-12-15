-- =====================================================================================
--  PANAMERICANO · PRUEBA «DESCUENTOS SIN TOPE Y APROBADOS SIN PASAR CÓDIGOS» (2026-12-15b) · NO DEJA NADA EN LA BASE
--  Va después de actualizar-2026-12-15b-descuentos-sin-codigo.sql. Todo corre dentro de un bloque que al final se deshace solo.
--  Simula las sesiones como la web (rol authenticated + su identificador), así las reglas son las reales.
--  Salida: el directo San Salvador de Jujuy → La Quiaca de las 09:30, dentro de 3 días (servicio y tarifa se leen de la base).
--  Se corre con execute_sql (una sola consulta). Devuelve una tabla de controles (ok = true / false).
-- =====================================================================================

create or replace function pg_temp.prueba_descuentos_b() returns table (n int, control text, ok boolean, detalle text) language plpgsql as
$$
declare
  res jsonb := '[]'::jsonb; k int := 0;
  v_bol uuid := gen_random_uuid(); v_adm uuid := gen_random_uuid(); v_tag text := substr(md5(random()::text), 1, 6);
  v_ss text := 'San Salvador de Jujuy'; v_route text; v_time text := '09:30';
  v_date date := (now() at time zone 'America/Argentina/Jujuy')::date + 3;
  v_last int; v_win uuid; v_free text[]; v_big text[]; v_fare numeric; v_price numeric; j jsonb; v_sale jsonb; v_req uuid; v_req1 uuid; v_dcode text; v_win2 uuid;
begin
  begin
    -- ---------------------------------------------------------------- preparación (como dueño de la base)
    select r ->> 'id' into v_route from site_content c, jsonb_array_elements(c.data -> 'routes') r
     where c.id = 'main' and r ->> 'from' = v_ss and r ->> 'to' = 'La Quiaca' and r -> 'times' ? v_time and not coalesce(r -> 'retired', '[]'::jsonb) ? v_time limit 1;
    v_last := public.bol_last_idx(public.bol_route(v_route));
    v_fare := public.bol_fare(public.bol_route(v_route), 0, v_last);
    v_price := round(v_fare * 0.6, 0);      -- el precio especial que pide la ventanilla (60 % de la tarifa)
    insert into bol_windows(name, boleteria) values ('Prueba descuentos · ' || v_tag, v_ss) returning id into v_win;
    insert into bol_windows(name, boleteria) values ('Prueba otra ventanilla · ' || v_tag, v_ss) returning id into v_win2;
    insert into auth.users(id, email) values (v_bol, 'prueba-' || v_tag || '@boleteria.panamericano.app'), (v_adm, 'prueba-admin-' || v_tag || '@x.invalid');
    insert into staff(user_id, username, name, boleteria, role, active) values (v_bol, 'prueba-' || v_tag, 'Boletero de prueba', v_ss, 'boleteria', true);
    insert into admins(user_id, email) values (v_adm, 'prueba-admin-' || v_tag || '@x.invalid');
    insert into bol_window_users(window_id, user_id) values (v_win, v_bol) on conflict do nothing;   -- puede asignarse solo al crear el vendedor
    select array_agg(x) into v_free from (
      select s from jsonb_array_elements_text(public.bol_seatmap(v_route, v_date, v_time) -> 'seats') s
       where not exists (select 1 from reservations r where r.route_id = v_route and r.trip_date = v_date and r.trip_time = v_time and r.seat = s and r.status <> 'cancelada')
         and not exists (select 1 from bol_seat_blocks b where b.route_id = v_route and b.trip_date = v_date and b.trip_time = v_time and b.seat = s)
       limit 26) q(x);
    v_big := v_free[2:26];
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'hay 26 asientos libres en el directo de prueba (tarifa leída de la base)', 'ok', cardinality(v_free) = 26 and v_fare > 0,
      'd', cardinality(v_free) || ' libres · tarifa $ ' || v_fare);

    -- ---------------------------------------------------------------- el boletero
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.sub', v_bol::text, true); perform set_config('request.jwt.claim.sub', v_bol::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_bol, 'role', 'authenticated')::text, true);
    perform public.bol_cash_open(v_win, 0);

    j := public.bol_discount_request(v_route, v_date, v_time, 0, v_last, array[v_free[1]], 'Un solo pasajero', v_price); v_req1 := (j ->> 'id')::uuid;
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'pide descuento para 1 solo pasaje (antes: mínimo 2)', 'ok', j ->> 'status' = 'pendiente', 'd', j ->> 'pax');

    j := public.bol_discount_request(v_route, v_date, v_time, 0, v_last, v_big, 'Contingente: coche completo', v_price); v_req := (j ->> 'id')::uuid;
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'pide descuento para 25 pasajes a su precio (antes: máximo 5)', 'ok',
      j ->> 'status' = 'pendiente' and (j ->> 'pax')::int = 25 and (j ->> 'requested_price')::numeric = v_price and (j ->> 'requested_total')::numeric = v_price * 25,
      'd', (j ->> 'pax') || ' pasajes a $ ' || (j ->> 'requested_price'));

    begin perform public.bol_discount_request(v_route, v_date, v_time, 0, v_last, array[v_free[26]], 'Precio mal', v_fare); k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'no acepta un precio igual o mayor a la tarifa', 'ok', false);
    exception when others then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'no acepta un precio igual o mayor a la tarifa', 'ok', sqlerrm like 'PRECIO:%', 'd', sqlerrm); end;

    begin perform public.bol_sell(v_route, v_date, v_time, 0, v_last, v_free[1:21], '[]'::jsonb); k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'sin autorización sigue el tope de 20 asientos por venta', 'ok', false);
    exception when others then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'sin autorización sigue el tope de 20 asientos por venta', 'ok', sqlerrm like 'DATOS:Hasta 20%', 'd', sqlerrm); end;

    begin perform public.bol_discount_decide(v_req, true, 'precio', v_price); k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'la sucursal no se autoriza sola', 'ok', false);
    exception when others then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'la sucursal no se autoriza sola', 'ok', sqlerrm like 'PERMISO:%', 'd', sqlerrm); end;

    begin perform public.bol_sell(v_route, v_date, v_time, 0, v_last, v_big, '[]'::jsonb, p_discount => v_req); k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'sin aprobación no vende con descuento', 'ok', false);
    exception when others then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'sin aprobación no vende con descuento', 'ok', sqlerrm like 'DESCUENTO:%', 'd', sqlerrm); end;

    -- ---------------------------------------------------------------- el administrador aprueba el precio pedido y genera el código
    perform set_config('request.jwt.sub', v_adm::text, true); perform set_config('request.jwt.claim.sub', v_adm::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
    begin perform public.bol_discount_decide(v_req, true, 'precio', v_fare); k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'el administrador no puede poner un precio igual a la tarifa', 'ok', false);
    exception when others then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'el administrador no puede poner un precio igual a la tarifa', 'ok', sqlerrm like 'DATOS:%', 'd', sqlerrm); end;
    j := public.bol_discount_decide(v_req, true, 'precio', v_price, 'contingente', 30); v_dcode := j ->> 'code';
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'aprueba el precio pedido dentro del sistema, sin código para pasar', 'ok',
      v_dcode is null and (j -> 'request' ->> 'final_total')::numeric = v_price * 25 and j -> 'request' ->> 'code_state' = 'desbloqueada', 'd', 'final $ ' || (j -> 'request' ->> 'final_total'));
    -- el administrador abre caja en otra ventanilla e intenta usar la autorización: no puede
    perform public.bol_cash_open(v_win2, 0);
    begin perform public.bol_sell(v_route, v_date, v_time, 0, v_last, v_big, '[]'::jsonb, p_discount => v_req); k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'otra ventanilla u otra caja no puede usar la autorización', 'ok', false);
    exception when others then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'otra ventanilla u otra caja no puede usar la autorización', 'ok', sqlerrm like 'DESCUENTO:%', 'd', sqlerrm); end;
    j := public.bol_discount_decide(v_req1, true, 'porcentaje', 10);
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'monto y porcentaje siguen andando (10 % a 1 pasaje)', 'ok', (j -> 'request' ->> 'discount_amount')::numeric = round(v_fare * 0.10, 2));

    -- ---------------------------------------------------------------- vuelve el boletero: canjea y vende el coche
    perform set_config('request.jwt.sub', v_bol::text, true); perform set_config('request.jwt.claim.sub', v_bol::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_bol, 'role', 'authenticated')::text, true);
    j := (select x from jsonb_array_elements(public.bol_discount_mine()) x where x ->> 'id' = v_req::text);
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'a la ventanilla le llega el pedido aprobado (sin código)', 'ok',
      j ->> 'status' = 'aprobada' and j ->> 'code_state' = 'desbloqueada' and not (j ? 'code'), 'd', j ->> 'status');
    j := public.bol_discount_unlock('XXXX-XXXX-XXXX-XXXX');
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'un código inventado no sirve', 'ok', not (j ->> 'ok')::boolean, 'd', j ->> 'reason');
    v_sale := public.bol_sell(v_route, v_date, v_time, 0, v_last, v_big, '[]'::jsonb, p_discount => v_req);
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'cobra los 25 pasajes (más de 20) al precio aprobado, sin escribir código', 'ok',
      (v_sale ->> 'total')::numeric = v_price * 25 and jsonb_array_length(v_sale -> 'tickets') = 25, 'd', '$ ' || (v_sale ->> 'total') || ' · ' || jsonb_array_length(v_sale -> 'tickets') || ' boletos');
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'cada boleto sale al precio pedido', 'ok',
      (select bool_and((t ->> 'price')::numeric = v_price) from jsonb_array_elements(v_sale -> 'tickets') t), 'd', (v_sale -> 'tickets' -> 0 ->> 'price'));
    begin perform public.bol_sell(v_route, v_date, v_time, 0, v_last, array[v_free[26]], '[]'::jsonb, p_discount => v_req); k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'el código no sirve dos veces', 'ok', false);
    exception when others then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'el código no sirve dos veces', 'ok', sqlerrm like 'DESCUENTO:%', 'd', sqlerrm); end;

    -- ---------------------------------------------------------------- auditoría
    execute 'reset role';
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'queda quién pidió (con precio), quién aprobó y habilitó, y en qué venta se usó', 'ok',
      exists (select 1 from bol_discount_events where request_id = v_req and action = 'solicitud' and actor = v_bol and (detail ->> 'requested_price')::numeric = v_price)
      and exists (select 1 from bol_discount_events where request_id = v_req and action = 'aprobacion' and actor = v_adm and detail ->> 'kind' = 'precio')
      and exists (select 1 from bol_discount_events where request_id = v_req and action = 'emision' and actor = v_adm and detail ? 'entrega')
      and exists (select 1 from bol_discount_events where request_id = v_req and action = 'uso' and actor = v_bol and detail ->> 'sale' =  v_sale ->> 'code'),
      'd', (select string_agg(action, ' → ' order by at) from bol_discount_events where request_id = v_req));
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'el registro general de auditoría tiene el pedido, el código y la venta con descuento', 'ok',
      exists (select 1 from audit_log where tabla = 'bol_discount_requests' and fila = v_req::text)
      and exists (select 1 from audit_log where tabla = 'bol_discount_codes' and actor = v_adm)
      and exists (select 1 from audit_log where tabla = 'bol_sale_discounts' and actor = v_bol),
      'd', (select count(*) || ' filas' from audit_log where at > now() - interval '1 minute' and tabla like 'bol_discount%' or (tabla = 'bol_sale_discounts' and at > now() - interval '1 minute')));
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'la autorización interna queda solo como huella (no hay código a la vista)', 'ok',
      exists (select 1 from bol_discount_codes c where c.request_id = v_req and length(c.code_hash) = 64));
    raise exception 'PRUEBA_TERMINADA';
  exception when others then
    if sqlerrm <> 'PRUEBA_TERMINADA' then
      k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'la prueba se cortó en un paso', 'ok', false, 'd', sqlerrm);
    end if;
  end;
  k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'no quedó nada de la prueba en la base', 'ok',
    not exists (select 1 from staff where user_id = v_bol) and not exists (select 1 from auth.users where id in (v_bol, v_adm))
    and not exists (select 1 from bol_windows where name like '%' || v_tag) and not exists (select 1 from bol_discount_requests where reason in ('Un solo pasajero', 'Contingente: coche completo')));
  return query select (e ->> 'n')::int, e ->> 'c', (e ->> 'ok')::boolean, coalesce(e ->> 'd', '') from jsonb_array_elements(res) e order by 1;
end;
$$;

select * from pg_temp.prueba_descuentos_b();
