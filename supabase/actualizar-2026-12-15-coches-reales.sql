-- 15/12/2026 · Coches reales de la empresa: cada interno con su capacidad y su mapa de asientos.
--
-- Por qué: el catálogo de coches (tabla coaches) estaba vacío, así que toda salida usaba el plano general de 44 asientos.
-- Además la web y el celular del guarda dibujaban siempre ese plano general, aunque la salida tuviera un coche asignado.
--
-- Qué hace (nada destructivo; se vuelve atrás con revertir-2026-12-15-coches-reales.sql):
--   0) respaldo: copia de coaches y de las tres funciones que cambian, en el esquema respaldo_20261215_coches;
--   1) carga los 25 internos de la planilla (pares a la ventanilla, impares al pasillo), validados contra la planilla;
--      si un número ya existe, no lo toca;
--   2) trip_info (la usan la web y el guarda) devuelve también el mapa de asientos de esa salida (sin datos personales):
--      el del coche que asignó la diagramación o, sin coche asignado, el plano general del servicio, como hasta hoy;
--   3) guard_sync_sale (venta a bordo sin señal) valida los asientos contra el coche asignado a esa salida;
--   4) trip_assignment_json informa la capacidad del coche asignado (para las barras de ocupación del ERP).
-- Las ventas ya hechas no cambian: ninguna salida tiene coche asignado todavía, así que todas siguen con su plano actual
-- hasta que la diagramación les ponga un coche (y trip_assign ya avisa si hay asientos vendidos que el coche nuevo no tiene).

-- 0) RESPALDO ------------------------------------------------------------------------------------------------
create schema if not exists respaldo_20261215_coches;
revoke all on schema respaldo_20261215_coches from public, anon, authenticated;
create table if not exists respaldo_20261215_coches.coaches as select * from public.coaches;
create table if not exists respaldo_20261215_coches.funciones as
  select p.oid::regprocedure::text as firma, pg_get_functiondef(p.oid) as definicion, now() as tomado
    from pg_proc p
   where p.oid in ('public.trip_info(text,date,text)'::regprocedure,
                   'public.guard_sync_sale(text,text,date,text,integer,integer,text[],jsonb,numeric,text,text,timestamptz)'::regprocedure,
                   'public.trip_assignment_json(public.trip_assignments)'::regprocedure);

-- 1) LOS 25 COCHES DE LA PLANILLA -------------------------------------------------------------------------------
-- Formato del mapa: pisos con filas; cada fila es [ventanilla izq, pasillo izq, pasillo, pasillo der, ventanilla der].
-- Coches de más de 50 asientos: dos pisos (planta alta y planta baja). En 144 a 147 la planilla dice qué números son
-- cama y cuáles semicama; en el resto no dice cómo se reparten los pisos (queda anotado en la nota de cada coche).
-- Arma un piso: filas de cuatro (pares a la ventanilla, impares al pasillo) entre dos números de asiento.
create or replace function pg_temp.asiento(n int, hasta int) returns jsonb language sql immutable as
$f$ select case when n <= hasta then jsonb_build_object('s', n::text, 'pos', case when n % 2 = 0 then 'ventanilla' else 'pasillo' end) end $f$;
create or replace function pg_temp.piso(p_name text, p_from int, p_to int) returns jsonb language sql immutable as
$f$ select jsonb_build_object('name', p_name, 'rows', jsonb_agg(jsonb_build_array(pg_temp.asiento(s + 1, p_to), pg_temp.asiento(s, p_to), null,
                                                                                   pg_temp.asiento(s + 2, p_to), pg_temp.asiento(s + 3, p_to)) order by s))
      from generate_series(p_from, p_to, 4) s $f$;

create temp table planilla_coches on commit drop as
  select * from (values
    ('117', 1, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('', 1, 50))), 50, 'Pares a la ventanilla, impares al pasillo.'),
    ('118', 1, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('', 1, 42))), 42, 'Pares a la ventanilla, impares al pasillo.'),
    ('119', 1, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('', 1, 42))), 42, 'Pares a la ventanilla, impares al pasillo.'),
    ('120', 2, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('Planta alta', 1, 50), pg_temp.piso('Planta baja', 51, 62))), 62, 'Pares a la ventanilla, impares al pasillo. La planilla no dice cómo se reparten los pisos: se tomó planta alta del 1 al 50 y planta baja del 51 al 62.'),
    ('121', 1, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('', 1, 42))), 42, 'Pares a la ventanilla, impares al pasillo.'),
    ('122', 2, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('Planta alta', 1, 48), pg_temp.piso('Planta baja', 49, 60))), 60, 'Pares a la ventanilla, impares al pasillo. La planilla no dice cómo se reparten los pisos: se tomó planta alta del 1 al 48 y planta baja del 49 al 60.'),
    ('123', 2, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('Planta alta', 1, 48), pg_temp.piso('Planta baja', 49, 60))), 60, 'Pares a la ventanilla, impares al pasillo. La planilla no dice cómo se reparten los pisos: se tomó planta alta del 1 al 48 y planta baja del 49 al 60.'),
    ('124', 2, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('Planta alta', 1, 48), pg_temp.piso('Planta baja', 49, 60))), 60, 'Pares a la ventanilla, impares al pasillo. La planilla no dice cómo se reparten los pisos: se tomó planta alta del 1 al 48 y planta baja del 49 al 60.'),
    ('125', 2, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('Planta alta', 1, 48), pg_temp.piso('Planta baja', 49, 60))), 60, 'Pares a la ventanilla, impares al pasillo. La planilla no dice cómo se reparten los pisos: se tomó planta alta del 1 al 48 y planta baja del 49 al 60.'),
    ('126', 2, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('Planta alta', 1, 48), pg_temp.piso('Planta baja', 49, 60))), 60, 'Pares a la ventanilla, impares al pasillo. La planilla no dice cómo se reparten los pisos: se tomó planta alta del 1 al 48 y planta baja del 49 al 60.'),
    ('127', 2, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('Planta alta', 1, 48), pg_temp.piso('Planta baja', 49, 60))), 60, 'Pares a la ventanilla, impares al pasillo. La planilla no dice cómo se reparten los pisos: se tomó planta alta del 1 al 48 y planta baja del 49 al 60.'),
    ('128', 2, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('Planta alta', 1, 48), pg_temp.piso('Planta baja', 49, 60))), 60, 'Pares a la ventanilla, impares al pasillo. La planilla no dice cómo se reparten los pisos: se tomó planta alta del 1 al 48 y planta baja del 49 al 60.'),
    ('129', 2, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('Planta alta', 1, 48), pg_temp.piso('Planta baja', 49, 60))), 60, 'Pares a la ventanilla, impares al pasillo. La planilla no dice cómo se reparten los pisos: se tomó planta alta del 1 al 48 y planta baja del 49 al 60.'),
    ('132', 1, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('', 1, 40))), 40, 'Pares a la ventanilla, impares al pasillo.'),
    ('133', 1, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('', 1, 36))), 36, 'Pares a la ventanilla, impares al pasillo.'),
    ('134', 2, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('Planta alta', 1, 50), pg_temp.piso('Planta baja', 51, 62))), 62, 'Pares a la ventanilla, impares al pasillo. La planilla no dice cómo se reparten los pisos: se tomó planta alta del 1 al 50 y planta baja del 51 al 62.'),
    ('135', 2, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('Planta alta', 1, 50), pg_temp.piso('Planta baja', 51, 62))), 62, 'Pares a la ventanilla, impares al pasillo. La planilla no dice cómo se reparten los pisos: se tomó planta alta del 1 al 50 y planta baja del 51 al 62.'),
    ('136', 2, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('Planta alta', 1, 50), pg_temp.piso('Planta baja', 51, 62))), 62, 'Pares a la ventanilla, impares al pasillo. La planilla no dice cómo se reparten los pisos: se tomó planta alta del 1 al 50 y planta baja del 51 al 62.'),
    ('137', 1, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('', 1, 42))), 42, 'Coche cama. Pares a la ventanilla, impares al pasillo.'),
    ('139', 1, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('', 1, 39))), 39, 'Pares a la ventanilla, impares al pasillo.'),
    ('140', 1, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('', 1, 39))), 39, 'Pares a la ventanilla, impares al pasillo.'),
    ('144', 2, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('Planta alta · semicama', 1, 50), pg_temp.piso('Planta baja · cama', 51, 60))), 60, 'Del 1 al 50 semicama y del 51 al 60 cama (planilla). Pares a la ventanilla, impares al pasillo.'),
    ('145', 2, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('Planta alta · semicama', 1, 48), pg_temp.piso('Planta baja · cama', 49, 60))), 60, 'Del 1 al 48 semicama y del 49 al 60 cama (planilla). Pares a la ventanilla, impares al pasillo.'),
    ('146', 2, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('Planta alta · semicama', 1, 48), pg_temp.piso('Planta baja · cama', 49, 60))), 60, 'Del 1 al 48 semicama y del 49 al 60 cama (planilla). Pares a la ventanilla, impares al pasillo.'),
    ('147', 2, jsonb_build_object('floors', jsonb_build_array(pg_temp.piso('Planta alta · semicama', 1, 48), pg_temp.piso('Planta baja · cama', 49, 60))), 60, 'Del 1 al 48 semicama y del 49 al 60 cama (planilla). Pares a la ventanilla, impares al pasillo.')
  ) x(number, floors, layout, capacity, note);

-- cada mapa se valida con la misma regla que usa el ERP al cargar un coche, y tiene que dar la capacidad de la planilla
do $$
declare v_bad text;
begin
  select number into v_bad from planilla_coches where public.coach_check(floors, layout) <> capacity limit 1;
  if v_bad is not null then raise exception 'El mapa del coche % no da la capacidad de la planilla', v_bad; end if;
end $$;

insert into public.coaches (number, floors, layout, capacity, source, note, active, validated, validated_at, created_by, updated_by)
select number, floors, layout, capacity,
       'Planilla de coches de la empresa enviada por Diego el 14/12/2026 (interno, capacidad y ubicación de butacas)',
       note, true, true, now(), null, null
  from planilla_coches
on conflict (number) do nothing;

-- 2) LA WEB Y EL GUARDA RECIBEN EL MAPA DE LA SALIDA -------------------------------------------------------------
create or replace function public.trip_info(p_route text, p_date date, p_time text)
returns jsonb language sql security definer set search_path = public stable as
$$
  select jsonb_build_object(
    'closed', exists (select 1 from closed_trips c where c.route_id = p_route and c.trip_date = p_date and (c.trip_time is null or c.trip_time = p_time)),
    'taken', coalesce((select jsonb_agg(jsonb_build_object('seat', r.seat, 'from', r.from_idx, 'to', r.to_idx))
                         from reservations r
                        where r.route_id = p_route and r.trip_date = p_date and r.trip_time = p_time and r.status <> 'cancelada'
                          and not (r.status = 'pendiente' and r.hold_expires_at is not null and r.hold_expires_at < now())), '[]'::jsonb),
    -- mapa de asientos de esta salida (status asignado, provisorio o pendiente). Solo números de asiento: nada personal.
    'map', (select jsonb_build_object(
                     'status', m ->> 'status', 'coach', m -> 'coach', 'reason', m -> 'reason',
                     'capacity', coalesce((m ->> 'capacity')::int, jsonb_array_length(coalesce(m -> 'seats', '[]'::jsonb))),
                     'floors', coalesce(m -> 'floors', '[]'::jsonb), 'seats', coalesce(m -> 'seats', '[]'::jsonb), 'pos', coalesce(m -> 'pos', '{}'::jsonb))
              from public.bol_seatmap(p_route, p_date, p_time) m)
  );
$$;
grant execute on function public.trip_info(text, date, text) to anon, authenticated;

-- 3) VENTA A BORDO SIN SEÑAL: ASIENTOS DEL COCHE DE ESA SALIDA ----------------------------------------------------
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

  -- asientos del coche de esa salida: el que asignó la diagramación (catálogo de coches) o, sin coche asignado, el plano
  -- general del servicio. Si la salida quedó pendiente de coche, la venta ya se hizo arriba del coche: se acepta con el plano general.
  v_all := public.bol_valid_seats(p_route, p_date, p_time);
  if cardinality(v_all) = 0 then
    v_buses := coalesce(nullif(v_data -> 'buses', '[]'::jsonb), public.default_buses());
    select b into v_bus from jsonb_array_elements(v_buses) b where b ->> 'id' = coalesce(v_route ->> 'busId', (v_buses -> 0) ->> 'id') limit 1;
    if v_bus is null then v_bus := v_buses -> 0; end if;
    select coalesce(array_agg(s order by o), '{}') into v_all
      from (select s, row_number() over () as o from jsonb_array_elements(v_bus -> 'rows') row_, jsonb_array_elements_text(row_) s where s is not null and s <> '') x;
  end if;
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
grant execute on function public.guard_sync_sale(text, text, date, text, int, int, text[], jsonb, numeric, text, text, timestamptz) to authenticated;

-- 4) CAPACIDAD DEL COCHE ASIGNADO EN LA DIAGRAMACIÓN ---------------------------------------------------------------
create or replace function public.trip_assignment_json(a trip_assignments) returns jsonb language sql stable security definer set search_path = public as
$$
  select jsonb_build_object('id', a.id, 'route', a.route_id, 'date', a.trip_date, 'time', a.trip_time, 'coach', nullif(a.coach_number, ''),
    'coach_ok', exists (select 1 from coaches c where c.id = a.coach_id and c.validated and c.active),
    'capacity', (select c.capacity from coaches c where c.id = a.coach_id and c.validated and c.active),
    'driver', a.driver_name, 'guard', a.guard_name, 'message', a.message, 'loaded_by', public.bol_name(a.loaded_by), 'loaded_at', a.loaded_at,
    'replaced_at', a.replaced_at, 'replaced_by', public.bol_name(a.replaced_by), 'conflicts', a.conflicts,
    'conflicts_open', jsonb_array_length(a.conflicts) > 0 and a.conflicts_resolved_at is null,
    'conflicts_resolved_at', a.conflicts_resolved_at, 'conflicts_resolved_by', public.bol_name(a.conflicts_resolved_by), 'conflicts_note', a.conflicts_note);
$$;
