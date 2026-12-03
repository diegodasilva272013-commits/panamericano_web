-- =====================================================================================
--  PANAMERICANO · ACTUALIZACIÓN 2026-12-03b: el guarda vende aunque no haya señal
--  Pegar TODO este archivo en: Supabase > SQL Editor > New query > Run.
--
--  Va DESPUÉS de actualizar-2026-12-03-guardas-y-avisos.sql. Trae SOLO lo nuevo:
--  en la ruta sin cobertura, la app del guarda guarda la venta en el celular y la sube cuando vuelve la señal.
--  Al subirla se emite el boleto real (con su código firmado). Si mientras tanto ese asiento se vendió en otro lado
--  (web o boletería), al pasajero se le asigna otro asiento libre del mismo tramo y el guarda recibe el aviso.
--  Cada venta tiene un número propio del celular: si se sube dos veces (señal que va y viene), se registra UNA sola vez.
--  Se puede volver a ejecutar sin problema: no borra nada.
-- =====================================================================================

-- número de la venta hecha sin señal (lo genera el celular del guarda)
alter table public.reservations add column if not exists offline_ref text;
create index if not exists reservations_offline_ref_idx on public.reservations (offline_ref) where offline_ref is not null;

create or replace function public.guard_sync_sale(
  p_local text, p_route text, p_date date, p_time text, p_from int, p_to int, p_seats text[], p_people jsonb,
  p_price numeric default null, p_method text default 'efectivo', p_ref text default '', p_sold_at timestamptz default null
) returns jsonb language plpgsql security definer set search_path = public as
$$
declare
  v_me jsonb := public.bol_seller(); v_bol text := v_me ->> 'boleteria';
  v_data jsonb; v_route jsonb; v_stops jsonb; v_n int; v_buses jsonb; v_bus jsonb; v_all text[];
  v_now timestamp := public.jujuy_now(); v_dep timestamp; v_sold timestamp; v_end int;
  v_fares jsonb; v_pa numeric; v_pb numeric; v_fare numeric; v_manual boolean := false; v_note text;
  v_code text; v_name text; v_doc text; v_i int; v_try text; v_alt text; v_got text[] := '{}'; v_moved jsonb := '[]'::jsonb;
  v_tickets jsonb := '[]'::jsonb; v_rid uuid; t tickets; v_total numeric;
begin
  if (v_me ->> 'role') not in ('guarda', 'admin') then raise exception 'PERMISO:Solo los guardas venden sin señal.'; end if;
  if p_local is null or p_local !~ '^[A-Za-z0-9-]{8,60}$' then raise exception 'DATOS:La venta guardada no tiene número.'; end if;
  -- ya se había subido (la señal fue y vino): se devuelve lo mismo, sin repetir nada
  if exists (select 1 from reservations where offline_ref = p_local) then
    return jsonb_build_object('code', (select min(code) from reservations where offline_ref = p_local), 'already', true, 'moved', '[]'::jsonb,
      'total', (select sum(fare) from reservations where offline_ref = p_local and status <> 'cancelada'),
      'tickets', coalesce((select jsonb_agg(public.ticket_json(t2) order by t2.seat) from tickets t2 join reservations r on r.id = t2.reservation_id
                            where r.offline_ref = p_local and t2.voided_at is null), '[]'::jsonb));
  end if;
  if p_method not in ('efectivo', 'mp_local') then raise exception 'DATOS:Sin señal se cobra en efectivo o con Mercado Pago anotando el número de operación.'; end if;
  if p_method = 'mp_local' and btrim(coalesce(p_ref, '')) = '' then raise exception 'DATOS:Escribí el número de operación de Mercado Pago.'; end if;

  select data into v_data from site_content where id = 'main';
  select r into v_route from jsonb_array_elements(coalesce(v_data -> 'routes', '[]'::jsonb)) r where r ->> 'id' = p_route limit 1;
  if v_route is null then raise exception 'DATOS:Ese servicio no existe.'; end if;
  if not (coalesce(v_route -> 'times', '[]'::jsonb) ? p_time) then raise exception 'DATOS:Ese horario no existe.'; end if;
  v_stops := jsonb_build_array(v_route ->> 'from') || coalesce(v_route -> 'stops', '[]'::jsonb);
  v_n := jsonb_array_length(v_stops);
  if p_from is null or p_to is null or p_from < 0 or p_to >= v_n or p_from >= p_to then raise exception 'DATOS:El tramo elegido no es válido.'; end if;
  v_end := public.stop_offset(v_route, p_time, v_stops ->> p_to, p_to);
  if v_end = -1 then raise exception 'DATOS:Ese coche no entra en %.', v_stops ->> p_to; end if;

  -- la venta se hizo durante el viaje (según la hora del celular, nunca en el futuro) y se sube dentro de los 7 días
  v_dep := p_date::timestamp + (p_time || ':00')::interval;
  v_sold := least(coalesce(p_sold_at at time zone 'America/Argentina/Jujuy', v_now), v_now);
  if v_sold < v_dep - interval '3 hours' or v_sold > v_dep + make_interval(mins => coalesce(v_end, 480) + 60) then
    raise exception 'DATOS:Esa venta no corresponde a un viaje en curso (revisá la fecha y hora del celular).';
  end if;
  if v_now > v_dep + interval '7 days' then raise exception 'DATOS:La venta tiene más de 7 días: cargala desde la administración.'; end if;

  v_buses := coalesce(nullif(v_data -> 'buses', '[]'::jsonb), public.default_buses());
  select b into v_bus from jsonb_array_elements(v_buses) b where b ->> 'id' = coalesce(v_route ->> 'busId', (v_buses -> 0) ->> 'id') limit 1;
  if v_bus is null then v_bus := v_buses -> 0; end if;
  select coalesce(array_agg(s order by o), '{}') into v_all
    from (select s, row_number() over () as o from jsonb_array_elements(v_bus -> 'rows') row_, jsonb_array_elements_text(row_) s where s is not null and s <> '') x;
  if p_seats is null or cardinality(p_seats) < 1 or cardinality(p_seats) > 20 then raise exception 'DATOS:Elegí entre 1 y 20 asientos.'; end if;
  if (select count(distinct x) from unnest(p_seats) x) <> cardinality(p_seats) then raise exception 'DATOS:Hay un asiento repetido.'; end if;
  foreach v_try in array p_seats loop
    if not (v_try = any (v_all)) then raise exception 'DATOS:El asiento % no existe en este coche.', v_try; end if;
  end loop;

  -- precio: la tarifa publicada; sin tarifa, el que escribió el guarda (queda marcado a mano)
  v_fares := coalesce(v_route -> 'fares', '{}'::jsonb);
  v_pa := case when p_from = 0 then 0 else (v_fares ->> (v_stops ->> p_from))::numeric end;
  v_pb := (v_fares ->> (v_stops ->> p_to))::numeric;
  v_fare := case when v_pb is not null and v_pa is not null and v_pb > v_pa then v_pb - v_pa else null end;
  if v_fare is null then
    if p_price is null or p_price <= 0 or p_price > 10000000 then raise exception 'PRECIO:Este tramo no tiene tarifa publicada: falta el precio del pasaje.'; end if;
    v_fare := round(p_price, 2); v_manual := true;
  end if;
  v_total := v_fare * cardinality(p_seats);
  v_note := concat_ws(' · ', case when v_manual then 'Precio escrito a mano en boletería por ' || (v_me ->> 'name') end,
                      'Vendido a bordo sin señal a las ' || to_char(v_sold, 'HH24:MI'));

  perform public.release_expired_holds();
  loop
    v_code := 'PB-' || upper(translate(substr(md5(random()::text || clock_timestamp()::text), 1, 6), '01oil', '23abc'));
    exit when not exists (select 1 from reservations where code = v_code);
  end loop;

  for v_i in 1 .. cardinality(p_seats) loop
    v_name := left(btrim(coalesce(p_people -> (v_i - 1) ->> 'name', '')), 80);
    v_doc  := left(btrim(coalesce(p_people -> (v_i - 1) ->> 'doc', '')), 20);
    if v_doc <> '' and v_doc !~ '^[A-Za-z0-9.-]{5,20}$' then v_doc := ''; end if;  -- sin señal no se puede corregir: se guarda sin DNI
    v_try := p_seats[v_i];
    begin
      insert into reservations (code, route_id, trip_date, trip_time, from_idx, to_idx, from_name, to_name, seat, passenger_name, passenger_doc, fare, status, source, boleteria, sold_by, note, offline_ref)
      values (v_code, p_route, p_date, p_time, p_from, p_to, v_stops ->> p_from, v_stops ->> p_to, v_try, coalesce(nullif(v_name, ''), 'Pasajero'), v_doc, v_fare,
              'confirmada', 'boleteria', v_bol, auth.uid(), v_note, p_local);
    exception when exclusion_violation then v_try := null;
    end;
    -- ese asiento se vendió en otro lado mientras no había señal: el primero libre del mismo tramo
    if v_try is null then
      foreach v_alt in array v_all loop
        continue when v_alt = any (p_seats) or v_alt = any (v_got);
        begin
          insert into reservations (code, route_id, trip_date, trip_time, from_idx, to_idx, from_name, to_name, seat, passenger_name, passenger_doc, fare, status, source, boleteria, sold_by, note, offline_ref)
          values (v_code, p_route, p_date, p_time, p_from, p_to, v_stops ->> p_from, v_stops ->> p_to, v_alt, coalesce(nullif(v_name, ''), 'Pasajero'), v_doc, v_fare,
                  'confirmada', 'boleteria', v_bol, auth.uid(), v_note, p_local);
          v_try := v_alt;
        exception when exclusion_violation then null;
        end;
        exit when v_try is not null;
      end loop;
      if v_try is null then raise exception 'SIN_LUGAR:El asiento % se vendió en otro lado y no queda otro libre en ese tramo. Avisá a la administración.', p_seats[v_i]; end if;
      v_moved := v_moved || jsonb_build_object('from', p_seats[v_i], 'to', v_try, 'name', coalesce(nullif(v_name, ''), 'Pasajero'));
    end if;
    v_got := v_got || v_try;
  end loop;

  insert into payments (code, kind, amount, method, ref, note, boleteria)
  values (v_code, 'cobro', v_total, case when p_method = 'efectivo' then 'efectivo' else 'mercadopago' end, left(btrim(coalesce(p_ref, '')), 60),
          'A bordo · ' || (v_me ->> 'name') || ' · sin señal (' || to_char(v_sold, 'HH24:MI') || ')' || case when p_method = 'mp_local' then ' · Mercado Pago' else '' end, v_bol);
  for v_rid in select id from reservations where code = v_code order by seat loop
    t := public.ticket_issue(v_rid, v_fare, case when p_method = 'efectivo' then 'efectivo' else 'mercadopago' end, v_bol);
    v_tickets := v_tickets || public.ticket_json(t);
  end loop;
  return jsonb_build_object('code', v_code, 'total', v_total, 'fare', v_fare, 'manual_price', v_manual, 'moved', v_moved, 'already', false, 'tickets', v_tickets);
end;
$$;

revoke all on function public.guard_sync_sale(text, text, date, text, int, int, text[], jsonb, numeric, text, text, timestamptz) from public, anon;
grant execute on function public.guard_sync_sale(text, text, date, text, int, int, text[], jsonb, numeric, text, text, timestamptz) to authenticated;
