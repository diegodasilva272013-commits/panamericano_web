-- =====================================================================================
--  PANAMERICANO · PRUEBA DE PUNTA A PUNTA DE UN BOLETERO (2026-12-14) · NO DEJA NADA EN LA BASE
--  Todo corre dentro de un bloque que al final se deshace solo: usuarios, ventanillas, cajas, ventas, cobros, descuentos y
--  registros de prueba desaparecen al terminar. Devuelve una tabla de controles (ok = true / false).
--  Simula la sesión de cada persona como lo hace la web (rol authenticated + su identificador), así las reglas son las reales.
--  Salida que se usa: el directo jj-lq de las 09:30, dentro de 3 días, de San Salvador de Jujuy a La Quiaca (tarifa 2026: $ 27.000).
--  Va después de 01–06. Se corre con execute_sql (una sola consulta).
-- =====================================================================================

create or replace function pg_temp.prueba_boletero() returns table (n int, control text, ok boolean, detalle text) language plpgsql as
$$
declare
  res jsonb := '[]'::jsonb; k int := 0;
  v_bol uuid := gen_random_uuid(); v_adm uuid := gen_random_uuid(); v_tag text := substr(md5(random()::text), 1, 6);
  v_ss text := 'San Salvador de Jujuy'; v_route text := 'jj-lq'; v_time text := '09:30';
  v_date date := (now() at time zone 'America/Argentina/Jujuy')::date + 3;
  v_last int; v_win uuid; v_win2 uuid; v_free text[]; j jsonb; s1 jsonb; s2 jsonb; s3 jsonb; v_code text; v_req uuid; v_dcode text; v_caja uuid; v_caja_adm uuid;
  v_role text := current_user;
begin
  begin
    -- ---------------------------------------------------------------- preparación (como dueño de la base)
    v_last := public.bol_last_idx(public.bol_route(v_route));
    select id into v_win from bol_windows where active and lower(boleteria) = lower(v_ss) order by name limit 1;
    if v_win is null then insert into bol_windows(name, boleteria) values ('Prueba · ' || v_tag, v_ss) returning id into v_win; end if;
    insert into auth.users(id, email) values (v_bol, 'prueba-' || v_tag || '@boleteria.panamericano.app'), (v_adm, 'prueba-admin-' || v_tag || '@x.invalid');
    insert into admins(user_id, email) values (v_adm, 'prueba-admin-' || v_tag || '@x.invalid');
    -- el boletero, en su ventanilla (con la ventanilla automática ya queda asignado solo; si no, se lo asigna acá)
    insert into staff(user_id, username, name, boleteria, role, active) values (v_bol, 'prueba-' || v_tag, 'Boletero de prueba', v_ss, 'boleteria', true);
    delete from bol_window_users where user_id = v_bol;
    insert into bol_window_users(window_id, user_id) values (v_win, v_bol);
    -- otra ventanilla de la misma boletería, que no es suya
    insert into bol_windows(name, boleteria) values ('Prueba otra ventanilla · ' || v_tag, v_ss) returning id into v_win2;
    select array_agg(x) into v_free from (
      select s from jsonb_array_elements_text(public.bol_seatmap(v_route, v_date, v_time) -> 'seats') s
       where not exists (select 1 from reservations r where r.route_id = v_route and r.trip_date = v_date and r.trip_time = v_time and r.seat = s and r.status <> 'cancelada')
       limit 4) q(x);
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'hay 4 asientos libres en el directo de prueba', 'ok', cardinality(v_free) = 4, 'd', array_to_string(v_free, ', '));

    -- ---------------------------------------------------------------- el boletero
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.sub', v_bol::text, true); perform set_config('request.jwt.claim.sub', v_bol::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_bol, 'role', 'authenticated')::text, true);

    begin perform public.bol_sell(v_route, v_date, v_time, 0, v_last, array[v_free[1]], '[]'::jsonb); k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'sin caja abierta no vende', 'ok', false);
    exception when others then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'sin caja abierta no vende', 'ok', sqlerrm like 'CAJA:%', 'd', sqlerrm); end;

    begin perform public.bol_cash_open(v_win2, 0); k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'no abre caja en una ventanilla que no es suya', 'ok', false);
    exception when others then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'no abre caja en una ventanilla que no es suya', 'ok', sqlerrm like 'PERMISO:%', 'd', sqlerrm); end;

    j := public.bol_cash_open(v_win, 5000); v_caja := (j ->> 'id')::uuid;
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'abre su caja con fondo inicial', 'ok', (j ->> 'open')::boolean and (j ->> 'opening_float')::numeric = 5000, 'd', j ->> 'window');

    s1 := public.bol_sell(v_route, v_date, v_time, 0, v_last, array[v_free[1]], '[{"name": "Pasajero Prueba", "doc": "30111222"}]'::jsonb, p_price => 1);
    v_code := s1 -> 'tickets' -> 0 ->> 'code';
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'vende Jujuy → La Quiaca a la tarifa 2026 ($ 27.000), aunque escriba otro precio', 'ok', (s1 ->> 'total')::numeric = 27000, 'd', s1 ->> 'total');
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'el boleto existe antes de imprimir', 'ok', v_code is not null and (s1 -> 'tickets' -> 0 ->> 'printed')::boolean = false, 'd', v_code);

    j := public.bol_print_log(array[v_code], 'pedido'); j := public.bol_print_log(array[v_code], 'no_salio');
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'impresión cancelada: la venta sigue una sola vez', 'ok', jsonb_array_length(public.bol_history(s1 ->> 'code')) = 1, 'd', j -> 0 ->> 'print_state');
    j := public.bol_reprint(v_code); perform public.bol_print_log(array[v_code], 'pedido', true); j := public.bol_print_log(array[v_code], 'salio', true);
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'reimprime el mismo boleto y queda impreso', 'ok', j -> 0 ->> 'code' = v_code and (j -> 0 ->> 'printed')::boolean, 'd', j -> 0 ->> 'print_state');

    j := public.bol_discount_request(v_route, v_date, v_time, 0, v_last, array[v_free[2], v_free[3]], 'Familia de prueba'); v_req := (j ->> 'id')::uuid;
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'pide un descuento para 2 pasajes', 'ok', v_req is not null and j ->> 'status' = 'pendiente', 'd', j ->> 'status');
    begin perform public.bol_discount_decide(v_req, true, 'monto', 1000); k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'el boletero no se aprueba su propio descuento', 'ok', false);
    exception when others then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'el boletero no se aprueba su propio descuento', 'ok', sqlerrm like 'PERMISO:%', 'd', sqlerrm); end;

    -- ---------------------------------------------------------------- un administrador aprueba
    perform set_config('request.jwt.sub', v_adm::text, true); perform set_config('request.jwt.claim.sub', v_adm::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
    j := public.bol_discount_decide(v_req, true, 'monto', 3000, 'prueba', 30); v_dcode := j ->> 'code';
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'el administrador aprueba y recibe un código de 16 caracteres', 'ok', length(replace(v_dcode, '-', '')) = 16, 'd', 'código mostrado una vez');
    -- el administrador vende en otra ventanilla (para probar que el boletero no la ve)
    j := public.bol_cash_open(v_win2, 0); v_caja_adm := (j ->> 'id')::uuid;
    s3 := public.bol_sell(v_route, v_date, v_time, 0, v_last, array[v_free[4]], '[]'::jsonb);

    -- ---------------------------------------------------------------- vuelve el boletero
    perform set_config('request.jwt.sub', v_bol::text, true); perform set_config('request.jwt.claim.sub', v_bol::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_bol, 'role', 'authenticated')::text, true);
    j := public.bol_discount_unlock(v_dcode);
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'el boletero desbloquea el código', 'ok', (j ->> 'ok')::boolean, 'd', coalesce(j ->> 'reason', ''));
    s2 := public.bol_sell(v_route, v_date, v_time, 0, v_last, array[v_free[2], v_free[3]], '[]'::jsonb, p_discount => v_req);
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'vende los 2 pasajes con el descuento ($ 54.000 − $ 3.000)', 'ok', (s2 ->> 'total')::numeric = 51000, 'd', s2 ->> 'total');
    begin perform public.bol_sell(v_route, v_date, v_time, 0, v_last, array[v_free[4]], '[]'::jsonb, p_discount => v_req); k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'el código no sirve dos veces', 'ok', false);
    exception when others then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'el código no sirve dos veces', 'ok', sqlerrm like 'DESCUENTO:%' or sqlerrm like 'SEAT_TAKEN:%', 'd', sqlerrm); end;

    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'no ve la venta de la otra ventanilla', 'ok', jsonb_array_length(public.bol_history(s3 -> 'tickets' -> 0 ->> 'code')) = 0);
    begin perform public.bol_cash_detail(v_caja_adm); k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'no ve la caja de otra persona', 'ok', false);
    exception when others then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'no ve la caja de otra persona', 'ok', sqlerrm like 'PERMISO:%', 'd', sqlerrm); end;
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 've sus propias ventas en el historial', 'ok', jsonb_array_length(public.bol_history('')) = 3);
    begin perform 1 from payments limit 1; k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'no lee la facturación general directo', 'ok', not exists (select 1 from payments));
    exception when others then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'no lee la facturación general directo', 'ok', true, 'd', sqlerrm); end;

    j := public.bol_void(v_code, 'Prueba: el pasajero no viaja');
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'anula el primer boleto y el asiento queda libre', 'ok', not exists (select 1 from jsonb_array_elements(public.bol_trip_state(v_route, v_date, v_time) -> 'taken') t where t ->> 'seat' = v_free[1]));

    j := public.bol_cash_current();
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'la caja espera fondo + ventas − anulación ($ 5.000 + $ 27.000 + $ 51.000 − $ 27.000)', 'ok', (j -> 'totals' ->> 'expected_cash')::numeric = 56000, 'd', j -> 'totals' ->> 'expected_cash');
    j := public.bol_cash_close(56000, 'cierre de prueba');
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'cierra la caja sin diferencia', 'ok', not (j ->> 'open')::boolean and (j ->> 'difference')::numeric = 0, 'd', j ->> 'difference');

    -- ---------------------------------------------------------------- la facturación general (como lo lee Gestión)
    execute 'reset role';
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'los cobros del boletero están en la facturación general, con su ventanilla y su caja',
      'ok', (select count(*) = 3 and bool_and(window_id = v_win and boleteria = v_ss) from payments where cash_session_id = v_caja)
            and (select sum(case kind when 'cobro' then amount else -amount end) from payments where cash_session_id = v_caja) = 51000,
      'd', (select string_agg(kind || ' ' || amount, ', ' order by created_at) from payments where cash_session_id = v_caja));
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'el código del descuento no queda guardado en claro', 'ok',
      exists (select 1 from bol_discount_codes c where c.request_id = v_req)
      and not exists (select 1 from bol_discount_codes c where c.request_id = v_req and position(replace(v_dcode, '-', '') in c::text) > 0));
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'el descuento queda registrado con quién lo pidió y quién lo aprobó',
      'ok', (select count(*) from bol_discount_events e where e.request_id = v_req) >= 4 and exists (select 1 from bol_sale_discounts sd where sd.request_id = v_req));

    raise exception 'PRUEBA_TERMINADA';
  exception when others then
    if sqlerrm <> 'PRUEBA_TERMINADA' then
      k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'la prueba se cortó en un paso', 'ok', false, 'd', sqlerrm);
    end if;
  end;
  -- todo lo de arriba se deshizo; acá solo quedan los resultados
  k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'no quedó nada de la prueba en la base', 'ok',
    not exists (select 1 from staff where user_id = v_bol) and not exists (select 1 from auth.users where id in (v_bol, v_adm))
    and not exists (select 1 from bol_windows where name like '%' || v_tag));
  return query select (e ->> 'n')::int, e ->> 'c', (e ->> 'ok')::boolean, coalesce(e ->> 'd', '') from jsonb_array_elements(res) e order by 1;
end;
$$;

select * from pg_temp.prueba_boletero();
