-- =====================================================================================
--  PANAMERICANO · PRUEBA: UN VENDEDOR NUEVO CREADO COMO EN GESTIÓN VENDE SIN OTRO PASO (2026-12-14) · NO DEJA NADA
--  Va después de 08 (actualizar-2026-12-14c-ventanilla-automatica.sql). Todo se deshace solo al terminar.
--  Hace lo mismo que Gestión → Usuarios y permisos al crear un vendedor: el servidor crea el inicio de sesión y la ficha
--  (auth.users + acc_users, con la clave de servicio) y un administrador elige «Vende en una boletería: Tilcara» (acc_staff_set).
--  Después el vendedor entra, abre su caja en la ventanilla que le tocó sola, vende Tilcara → Humahuaca (tarifa 2026: $ 4.500)
--  y cierra. Devuelve una tabla de controles (ok = true / false). Se corre con execute_sql.
-- =====================================================================================

create or replace function pg_temp.prueba_vendedor_nuevo() returns table (n int, control text, ok boolean, detalle text) language plpgsql as
$$
declare
  res jsonb := '[]'::jsonb; k int := 0;
  v_new uuid := gen_random_uuid(); v_adm uuid := gen_random_uuid(); v_tag text := substr(md5(random()::text), 1, 6);
  v_bol text := 'Tilcara'; v_route text := 'jj-lq'; v_time text := '09:30';
  v_date date := (now() at time zone 'America/Argentina/Jujuy')::date + 3;
  v_from int; v_to int; v_win uuid; v_seat text; j jsonb; v_caja uuid;
begin
  begin
    select id into v_win from bol_windows where active and lower(boleteria) = lower(v_bol) order by name limit 1;
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'existe la ventanilla de ' || v_bol, 'ok', v_win is not null, 'd', (select name from bol_windows where id = v_win));
    select i - 1 into v_from from jsonb_array_elements_text(jsonb_build_array(public.bol_route(v_route) ->> 'from') || (public.bol_route(v_route) -> 'stops')) with ordinality x(s, i) where s = 'Tilcara';
    select i - 1 into v_to from jsonb_array_elements_text(jsonb_build_array(public.bol_route(v_route) ->> 'from') || (public.bol_route(v_route) -> 'stops')) with ordinality x(s, i) where s = 'Humahuaca';
    select s into v_seat from jsonb_array_elements_text(public.bol_seatmap(v_route, v_date, v_time) -> 'seats') s
     where not exists (select 1 from reservations r where r.route_id = v_route and r.trip_date = v_date and r.trip_time = v_time and r.seat = s and r.status <> 'cancelada') limit 1;

    -- lo que hace el servidor al crear el usuario (clave de servicio): inicio de sesión y ficha
    insert into auth.users(id, email) values (v_new, 'prueba-' || v_tag || '@boleteria.panamericano.app'), (v_adm, 'prueba-admin-' || v_tag || '@x.invalid');
    insert into acc_users(user_id, login, name) values (v_new, 'prueba-' || v_tag, 'Vendedor nuevo de prueba');
    insert into admins(user_id, email) values (v_adm, 'prueba-admin-' || v_tag || '@x.invalid');

    -- el administrador elige «Vende en una boletería: Tilcara»
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.sub', v_adm::text, true); perform set_config('request.jwt.claim.sub', v_adm::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
    j := public.acc_staff_set(v_new, 'boleteria', v_bol);
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'Gestión lo deja vendiendo en ' || v_bol, 'ok', j ->> 'boleteria' = v_bol, 'd', j ->> 'mode');
    execute 'reset role';
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'quedó asignado solo a la ventanilla de su boletería', 'ok',
      (select count(*) = 1 and bool_and(u.window_id = v_win) from bol_window_users u where u.user_id = v_new));

    -- el vendedor entra y trabaja
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.sub', v_new::text, true); perform set_config('request.jwt.claim.sub', v_new::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_new, 'role', 'authenticated')::text, true);
    j := public.bol_windows_list();
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 've solo su ventanilla para abrir caja', 'ok', jsonb_array_length(j) = 1 and (j -> 0 ->> 'id')::uuid = v_win, 'd', j -> 0 ->> 'name');
    j := public.bol_cash_open(v_win, 0); v_caja := (j ->> 'id')::uuid;
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'abre su caja', 'ok', (j ->> 'open')::boolean);
    j := public.bol_sell(v_route, v_date, v_time, v_from, v_to, array[v_seat], '[]'::jsonb);
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'vende Tilcara → Humahuaca a la tarifa 2026 ($ 4.500)', 'ok', (j ->> 'total')::numeric = 4500, 'd', j ->> 'total');
    begin perform public.bol_sell(v_route, v_date, v_time, 0, v_to, array[v_seat], '[]'::jsonb); k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'no vende desde otra boletería', 'ok', false);
    exception when others then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'no vende desde otra boletería', 'ok', sqlerrm like 'PERMISO:%' or sqlerrm like 'SEAT_TAKEN:%', 'd', sqlerrm); end;
    j := public.bol_cash_close((public.bol_cash_current() -> 'totals' ->> 'expected_cash')::numeric, 'cierre de prueba');
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'cierra la caja sin diferencia', 'ok', not (j ->> 'open')::boolean and (j ->> 'difference')::numeric = 0, 'd', j ->> 'expected_cash');
    execute 'reset role';
    k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'el cobro está en la facturación general con su ventanilla', 'ok',
      exists (select 1 from payments where cash_session_id = v_caja and window_id = v_win and boleteria = v_bol and amount = 4500));
    raise exception 'PRUEBA_TERMINADA';
  exception when others then
    if sqlerrm <> 'PRUEBA_TERMINADA' then k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'la prueba se cortó en un paso', 'ok', false, 'd', sqlerrm); end if;
  end;
  k := k + 1; res := res || jsonb_build_object('n', k, 'c', 'no quedó nada de la prueba en la base', 'ok',
    not exists (select 1 from auth.users where id in (v_new, v_adm)) and not exists (select 1 from staff where user_id = v_new)
    and not exists (select 1 from bol_window_users where user_id = v_new));
  return query select (e ->> 'n')::int, e ->> 'c', (e ->> 'ok')::boolean, coalesce(e ->> 'd', '') from jsonb_array_elements(res) e order by 1;
end;
$$;

select * from pg_temp.prueba_vendedor_nuevo();
