-- =====================================================================================
--  PANAMERICANO · PRUEBA «VENTANILLAS QUE VENDEN PASAJES DE TODAS LAS LOCALIDADES» (2026-12-15c) · NO DEJA NADA EN LA BASE
--  Va después de actualizar-2026-12-15c-boleterias-venden-todo.sql. Todo corre dentro de un bloque que al final se deshace solo.
--  Simula las sesiones como la web (rol authenticated + su identificador), así las reglas son las reales.
--  Busca en la base una salida dentro de 3 días con un tramo que se vende (directos, tarifas y horarios reales) y que sube
--  en otra localidad, no en San Salvador de Jujuy ni en Tilcara.
--  Se corre con execute_sql (una sola consulta). Devuelve una tabla de controles (ok = true / false).
-- =====================================================================================

create or replace function pg_temp.prueba_venden_todo() returns table (n int, control text, ok boolean, detalle text) language plpgsql as
$$
declare
  res jsonb := '[]'::jsonb; k int := 0;
  v_ss_user uuid := gen_random_uuid(); v_ti_user uuid := gen_random_uuid(); v_adm uuid := gen_random_uuid(); v_tag text := substr(md5(random()::text), 1, 6);
  v_ss text := 'San Salvador de Jujuy'; v_ti text := 'Tilcara';
  v_date date := (now() at time zone 'America/Argentina/Jujuy')::date + 3;
  v_route text; v_time text; v_from int; v_to int; v_rj jsonb; v_fare numeric; v_place text;
  v_ss_route text; v_ss_time text; v_ss_to int;
  v_win_ss uuid; v_win_ti uuid; v_free text[]; v_ssfree text[]; j jsonb; v_sale jsonb; t record; v_t text;
begin
  begin
    -- ---------------------------------------------------------------- preparación (como dueño de la base)
    -- un tramo que se vende y que sube en otra localidad (no San Salvador ni Tilcara)
    <<buscar>>
    for v_rj in select r from site_content c, jsonb_array_elements(c.data -> 'routes') r where c.id = 'main' loop
      for v_t in select jsonb_array_elements_text(coalesce(v_rj -> 'times', '[]'::jsonb)) loop
        for f in -public.bol_pre_count(v_rj) .. public.bol_last_idx(v_rj) - 1 loop   -- (la variable de un for vive solo adentro del for)
          v_place := public.bol_place(v_rj, f);
          continue when v_place is null or lower(btrim(v_place)) in (lower(v_ss), lower(v_ti));
          for i in f + 1 .. public.bol_last_idx(v_rj) loop
            if public.bol_offer_error(v_rj, v_t, f, i, 'boleteria') is null and public.bol_fare(v_rj, f, i) is not null
               and coalesce(public.bol_offset(v_rj, v_t, f), 0) <> -1 and coalesce(public.bol_offset(v_rj, v_t, i), 0) <> -1 then
              v_route := v_rj ->> 'id'; v_time := v_t; v_from := f; v_to := i; exit buscar;
            end if;
          end loop;
        end loop;
      end loop;
    end loop;
    v_rj := public.bol_route(v_route); v_fare := public.bol_fare(v_rj, v_from, v_to); v_place := public.bol_place(v_rj, v_from);
    -- y un tramo de siempre, que sube en San Salvador
    select r ->> 'id', tm, public.bol_last_idx(r) into v_ss_route, v_ss_time, v_ss_to
      from site_content c, jsonb_array_elements(c.data -> 'routes') r, jsonb_array_elements_text(r -> 'times') tm
     where c.id = 'main' and r ->> 'from' = v_ss and public.bol_offer_error(r, tm, 0, public.bol_last_idx(r), 'boleteria') is null
       and public.bol_fare(r, 0, public.bol_last_idx(r)) is not null limit 1;
    select array_agg(x) into v_free from (
      select s from jsonb_array_elements_text(public.bol_seatmap(v_route, v_date, v_time) -> 'seats') s
       where not exists (select 1 from reservations r where r.route_id = v_route and r.trip_date = v_date and r.trip_time = v_time and r.seat = s and r.status <> 'cancelada')
         and not exists (select 1 from bol_seat_blocks b where b.route_id = v_route and b.trip_date = v_date and b.trip_time = v_time and b.seat = s)
       limit 4) q(x);
    select array_agg(x) into v_ssfree from (
      select s from jsonb_array_elements_text(public.bol_seatmap(v_ss_route, v_date, v_ss_time) -> 'seats') s
       where not exists (select 1 from reservations r where r.route_id = v_ss_route and r.trip_date = v_date and r.trip_time = v_ss_time and r.seat = s and r.status <> 'cancelada')
         and (v_ss_route <> v_route or v_ss_time <> v_time or not (s = any (v_free)))
       limit 1) q(x);
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'hay un pasaje a la venta que sube en otra localidad (leído de la base)', 'ok',
      v_route is not null and v_fare > 0 and cardinality(v_free) = 4 and cardinality(v_ssfree) = 1,
      'd', coalesce(v_place || ' → ' || public.bol_place(v_rj, v_to) || ' · ' || v_time || ' · $ ' || v_fare, 'no encontrado'));

    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'las ventanillas activas de San Salvador de Jujuy tienen prendido «vende todas las localidades»; las otras no', 'ok',
      not exists (select 1 from bol_windows where active and lower(btrim(boleteria)) = lower(v_ss) and not sells_all)
      and not exists (select 1 from bol_windows where lower(btrim(boleteria)) <> lower(v_ss) and sells_all),
      'd', (select string_agg(name || ': ' || case when sells_all then 'todas' else 'solo la suya' end, ' · ' order by boleteria) from bol_windows where active));

    insert into auth.users(id, email) values (v_ss_user, 'prueba-ss-' || v_tag || '@boleteria.panamericano.app'), (v_ti_user, 'prueba-ti-' || v_tag || '@boleteria.panamericano.app'),
      (v_adm, 'prueba-admin-' || v_tag || '@x.invalid');
    insert into admins(user_id, email) values (v_adm, 'prueba-admin-' || v_tag || '@x.invalid');
    insert into staff(user_id, username, name, boleteria, role, active) values (v_ss_user, 'prueba-ss-' || v_tag, 'Boletero San Salvador de prueba', v_ss, 'boleteria', true),
      (v_ti_user, 'prueba-ti-' || v_tag, 'Boletero Tilcara de prueba', v_ti, 'boleteria', true);

    -- ---------------------------------------------------------------- la administración crea las ventanillas desde Gestión
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.sub', v_adm::text, true); perform set_config('request.jwt.claim.sub', v_adm::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
    j := public.bol_window_save(null, 'Prueba San Salvador · ' || v_tag, v_ss, true, true); v_win_ss := (j ->> 'id')::uuid;
    j := public.bol_window_save(null, 'Prueba Tilcara · ' || v_tag, v_ti, true); v_win_ti := (j ->> 'id')::uuid;
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'Gestión crea una ventanilla con la opción prendida y otra sin tocarla (queda apagada)', 'ok',
      (j ->> 'sells_all') = 'false' and (select (x ->> 'sells_all')::boolean from jsonb_array_elements(public.bol_windows_list()) x where x ->> 'id' = v_win_ss::text));
    j := (select x from jsonb_array_elements(public.bol_windows_list()) x where x ->> 'id' = v_win_ss::text);
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'la lista de ventanillas muestra la opción', 'ok', (j ->> 'sells_all')::boolean);
    perform public.bol_window_assign(v_win_ss, v_ss_user, true);
    perform public.bol_window_assign(v_win_ti, v_ti_user, true);

    -- ---------------------------------------------------------------- el boletero de San Salvador
    perform set_config('request.jwt.sub', v_ss_user::text, true); perform set_config('request.jwt.claim.sub', v_ss_user::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_ss_user, 'role', 'authenticated')::text, true);
    perform public.bol_cash_open(v_win_ss, 0);
    j := public.bol_me();
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'la pantalla sabe que su ventanilla vende todas las localidades', 'ok', (j ->> 'sells_all')::boolean and j ->> 'boleteria' = v_ss);
    v_sale := public.bol_sell(v_route, v_date, v_time, v_from, v_to, v_free[1:2], '[]'::jsonb);
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'San Salvador vende 2 pasajes que suben en otra localidad, a la tarifa publicada', 'ok',
      (v_sale ->> 'total')::numeric = v_fare * 2 and jsonb_array_length(v_sale -> 'tickets') = 2, 'd', '$ ' || (v_sale ->> 'total') || ' · ' || (v_sale -> 'tickets' -> 0 ->> 'from') || ' → ' || (v_sale -> 'tickets' -> 0 ->> 'to'));
    execute 'reset role';
    select count(*) filter (where window_id = v_win_ss and boleteria = v_ss and cash_session_id is not null and from_name = v_place and issued_by = v_ss_user) ok_n, count(*) n
      into t from tickets where code in (select x ->> 'code' from jsonb_array_elements(v_sale -> 'tickets') x);
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'los boletos quedan en la ventanilla, la boletería y la caja de San Salvador (facturación de esa ventanilla)', 'ok', t.ok_n = 2 and t.n = 2, 'd', t.ok_n || ' de ' || t.n);
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'el cobro entra en la caja de San Salvador', 'ok',
      exists (select 1 from payments p where p.window_id = v_win_ss and p.cash_session_id is not null and p.amount = v_fare * 2));
    perform set_config('role', 'authenticated', true);
    v_sale := public.bol_sell(v_ss_route, v_date, v_ss_time, 0, v_ss_to, v_ssfree, '[]'::jsonb);
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'y sigue vendiendo los pasajes que suben en San Salvador', 'ok', jsonb_array_length(v_sale -> 'tickets') = 1,
      'd', (v_sale -> 'tickets' -> 0 ->> 'from') || ' → ' || (v_sale -> 'tickets' -> 0 ->> 'to'));
    j := public.bol_discount_request(v_route, v_date, v_time, v_from, v_to, array[v_free[3]], 'Prueba otra localidad', null);
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'puede pedir un descuento para un pasaje que sube en otra localidad', 'ok', j ->> 'status' = 'pendiente', 'd', j ->> 'from');

    -- ---------------------------------------------------------------- el boletero de Tilcara (opción apagada): nada cambia
    perform set_config('request.jwt.sub', v_ti_user::text, true); perform set_config('request.jwt.claim.sub', v_ti_user::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_ti_user, 'role', 'authenticated')::text, true);
    perform public.bol_cash_open(v_win_ti, 0);
    begin perform public.bol_sell(v_route, v_date, v_time, v_from, v_to, array[v_free[4]], '[]'::jsonb); k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'Tilcara (opción apagada) sigue sin poder vender pasajes que suben en otra localidad', 'ok', false);
    exception when others then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'Tilcara (opción apagada) sigue sin poder vender pasajes que suben en otra localidad', 'ok', sqlerrm like 'PERMISO:Desde la boletería de Tilcara%', 'd', sqlerrm); end;
    begin perform public.bol_discount_request(v_route, v_date, v_time, v_from, v_to, array[v_free[4]], 'Prueba Tilcara', null); k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'ni pedir descuentos para esos pasajes', 'ok', false);
    exception when others then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'ni pedir descuentos para esos pasajes', 'ok', sqlerrm like 'PERMISO:%', 'd', sqlerrm); end;
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'Tilcara no ve las ventas de San Salvador en su historial', 'ok',
      not exists (select 1 from jsonb_array_elements(public.bol_history('', v_date - 10, v_date + 1)) x where x ->> 'window' like 'Prueba San Salvador%'));

    -- ---------------------------------------------------------------- la administración apaga la opción: corta al instante
    perform set_config('request.jwt.sub', v_adm::text, true); perform set_config('request.jwt.claim.sub', v_adm::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
    j := public.bol_window_save(v_win_ss, 'Prueba San Salvador · ' || v_tag, v_ss, true);   -- sin mandar la opción: queda como estaba
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'guardar la ventanilla sin la opción (pantalla vieja) no la cambia', 'ok', (j ->> 'sells_all')::boolean);
    perform public.bol_window_save(v_win_ss, 'Prueba San Salvador · ' || v_tag, v_ss, true, false);
    perform set_config('request.jwt.sub', v_ss_user::text, true); perform set_config('request.jwt.claim.sub', v_ss_user::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_ss_user, 'role', 'authenticated')::text, true);
    begin perform public.bol_sell(v_route, v_date, v_time, v_from, v_to, array[v_free[4]], '[]'::jsonb); k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'con la opción apagada, San Salvador vuelve a vender solo lo que sube ahí (sin cerrar la caja)', 'ok', false);
    exception when others then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'con la opción apagada, San Salvador vuelve a vender solo lo que sube ahí (sin cerrar la caja)', 'ok', sqlerrm like 'PERMISO:%', 'd', sqlerrm); end;

    -- ---------------------------------------------------------------- registro
    execute 'reset role';
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'el cambio de la opción queda en el registro de Usuarios y permisos y en la auditoría', 'ok',
      exists (select 1 from acc_log where action = 'ventanilla' and actor = v_adm and (detail -> 'antes' ->> 'sells_all')::boolean and not (detail -> 'despues' ->> 'sells_all')::boolean)
      and exists (select 1 from audit_log where tabla = 'bol_windows' and fila = v_win_ss::text and actor = v_adm and accion = 'cambio' and not (despues ->> 'sells_all')::boolean),
      'd', (select count(*) || ' filas de auditoría de la ventanilla' from audit_log where tabla = 'bol_windows' and fila = v_win_ss::text));
    raise exception 'PRUEBA_TERMINADA';
  exception when others then
    if sqlerrm <> 'PRUEBA_TERMINADA' then
      k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'la prueba se cortó en un paso', 'ok', false, 'd', sqlerrm);
    end if;
  end;
  execute 'reset role';
  k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'no quedó nada de la prueba en la base', 'ok',
    not exists (select 1 from staff where user_id in (v_ss_user, v_ti_user)) and not exists (select 1 from auth.users where id in (v_ss_user, v_ti_user, v_adm))
    and not exists (select 1 from bol_windows where name like '%' || v_tag) and not exists (select 1 from bol_discount_requests where reason like 'Prueba otra localidad%'));
  return query select (e ->> 'n')::int, e ->> 'c', (e ->> 'ok')::boolean, coalesce(e ->> 'd', '') from jsonb_array_elements(res) e order by 1;
end;
$$;

select * from pg_temp.prueba_venden_todo();
