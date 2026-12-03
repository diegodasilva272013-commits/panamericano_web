-- =====================================================================================
--  PANAMERICANO · ACTUALIZACIÓN 2026-12-03: guardas a bordo y avisos a pasajeros
--  Pegar TODO este archivo en: Supabase > SQL Editor > New query > Run.
--
--  Va DESPUÉS de actualizar-base.sql (que ya está en la base). Trae SOLO lo nuevo:
--    · guardas: usuarios que venden y controlan a bordo (/guarda), lista de pasajeros, "subió", control de boletos;
--    · avisos a pasajeros: demoras, cortes, desvíos, accidentes, coche averiado o detenido (se ven en /envivo).
--  Se puede volver a ejecutar sin problema: no borra reservas, cobros, boletos, vendedores ni contenido de la web.
--  Los vendedores que ya existen quedan como vendedores de boletería (no cambia nada para ellos).
-- =====================================================================================

-- 1) Guardas y pasajeros a bordo ------------------------------------------------------------------
-- rol: vendedor de mostrador (boletería) o guarda (vende y controla a bordo, en el coche)
alter table public.staff add column if not exists role text not null default 'boleteria';
alter table public.staff drop constraint if exists staff_role_check;
alter table public.staff add constraint staff_role_check check (role in ('boleteria', 'guarda'));
-- el guarda marca a cada pasajero cuando sube al coche
alter table public.reservations add column if not exists boarded_at timestamptz;

-- 2) Funciones de venta actualizadas (el guarda vende desde cualquier parada del viaje en curso; su caja es la suya) --
-- quién vende: un vendedor activo, o un administrador (que puede vender desde cualquier boletería)
create or replace function public.bol_seller(p_boleteria text default null) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare s staff;
begin
  select * into s from staff where user_id = auth.uid() and active;
  if found then return jsonb_build_object('user_id', s.user_id, 'name', s.name, 'boleteria', s.boleteria, 'admin', false, 'role', s.role); end if;
  if public.is_admin() then
    return jsonb_build_object('user_id', auth.uid(), 'name', 'Administración', 'boleteria', coalesce(nullif(btrim(p_boleteria), ''), 'Administración'), 'admin', true, 'role', 'admin');
  end if;
  raise exception 'PERMISO:Tu usuario no tiene permiso para vender. Pedile acceso a la administración.';
end;
$$;

-- 3) VENTA EN BOLETERÍA ----------------------------------------------------------------------------
-- p_people: [{"name": "...", "doc": "..."}] uno por asiento (opcionales).
-- Precio: si el tramo tiene tarifa publicada en el panel (Tarifas por parada), se usa SIEMPRE esa y p_price se ignora.
-- Si todavía no hay tarifa publicada, el vendedor escribe el precio por asiento (p_price): la venta queda marcada como
-- "precio escrito a mano" con el nombre del vendedor y la hora, y se ve así en la caja y en el registro de ventas del ERP.
-- p_method: efectivo · mp_local (cobrado con el QR/link de siempre del local, con su número de operación) · mp_qr (QR de esta venta, se confirma solo).
create or replace function public.bol_sell(
  p_route text, p_date date, p_time text, p_from int, p_to int, p_seats text[], p_people jsonb,
  p_price numeric default null, p_method text default 'efectivo', p_ref text default '', p_boleteria text default null
) returns jsonb language plpgsql security definer set search_path = public as
$$
declare
  v_me jsonb := public.bol_seller(p_boleteria);
  v_bol text := v_me ->> 'boleteria';
  v_guard boolean := (v_me ->> 'role') = 'guarda'; v_end int;
  v_data jsonb; v_route jsonb; v_stops jsonb; v_n int; v_buses jsonb; v_bus jsonb; v_valid text[];
  v_now timestamp := public.jujuy_now(); v_dep timestamp; v_seat text; v_i int;
  v_fares jsonb; v_pa numeric; v_pb numeric; v_fare numeric; v_manual boolean := false;
  v_code text; v_name text; v_doc text; v_total numeric; v_pending boolean := p_method = 'mp_qr';
  v_tickets jsonb := '[]'::jsonb; v_rid uuid; t tickets; v_ahead int; v_mins int;
begin
  if p_method not in ('efectivo', 'mp_local', 'mp_qr') then raise exception 'DATOS:Elegí cómo cobra.'; end if;
  if p_method = 'mp_local' and btrim(coalesce(p_ref, '')) = '' then raise exception 'DATOS:Escribí el número de operación de Mercado Pago.'; end if;
  select data into v_data from site_content where id = 'main';
  select r into v_route from jsonb_array_elements(coalesce(v_data -> 'routes', '[]'::jsonb)) r where r ->> 'id' = p_route limit 1;
  if v_route is null then raise exception 'DATOS:Ese servicio no existe.'; end if;
  if not (coalesce(v_route -> 'times', '[]'::jsonb) ? p_time) then raise exception 'DATOS:Ese horario no existe.'; end if;
  v_stops := jsonb_build_array(v_route ->> 'from') || coalesce(v_route -> 'stops', '[]'::jsonb);
  v_n := jsonb_array_length(v_stops);
  if p_from is null or p_to is null or p_from < 0 or p_to >= v_n or p_from >= p_to then raise exception 'DATOS:El tramo elegido no es válido.'; end if;
  -- cada vendedor vende los pasajes que suben en su boletería
  -- (el guarda vende a bordo: el pasajero sube donde esté el coche, así que no se limita a una boletería)
  if not (v_me ->> 'admin')::boolean and not v_guard and lower(btrim(v_stops ->> p_from)) <> lower(btrim(v_bol)) then
    raise exception 'PERMISO:Desde la boletería de % solo se venden pasajes que suben en %.', v_bol, v_bol;
  end if;
  v_ahead := coalesce((v_data -> 'booking' ->> 'daysAhead')::int, 60);
  v_dep := p_date::timestamp + (p_time || ':00')::interval;
  if p_date < v_now::date - 1 then raise exception 'DATOS:Esa fecha ya pasó.'; end if;
  if p_date > v_now::date + greatest(v_ahead, 60) then raise exception 'DATOS:Todavía no se vende para esa fecha.'; end if;
  -- se vende hasta 15 minutos después de que el coche pasa por la parada donde sube (horario de paso del panel).
  -- si esa parada todavía no tiene horario de paso cargado, se vende mientras el coche no haya llegado a destino (hasta 8 h)
  v_mins := public.stop_offset(v_route, p_time, v_stops ->> p_from, p_from);
  if v_mins = -1 and not v_guard then raise exception 'DATOS:Ese coche no entra en %.', v_stops ->> p_from; end if;
  v_end := public.stop_offset(v_route, p_time, v_stops ->> p_to, p_to);
  if v_end = -1 then raise exception 'DATOS:Ese coche no entra en %.', v_stops ->> p_to; end if;
  if v_guard then
    -- a bordo: solo el viaje en curso (desde 3 h antes de salir hasta 1 h después de la llegada prevista a donde baja)
    if v_now < v_dep - interval '3 hours' or v_now > v_dep + make_interval(mins => coalesce(v_end, 480) + 60) then
      raise exception 'DATOS:Ese viaje no está en curso. A bordo se venden pasajes solo durante el viaje.';
    end if;
  elsif v_now > v_dep + (case when v_mins is not null then make_interval(mins => v_mins + 15) else interval '8 hours' end) then raise exception 'DATOS:Ese coche ya pasó por esa parada.'; end if;
  if (public.trip_info(p_route, p_date, p_time) ->> 'closed')::boolean then raise exception 'CERRADA:Esa salida está cerrada.'; end if;

  v_buses := coalesce(nullif(v_data -> 'buses', '[]'::jsonb), public.default_buses());
  select b into v_bus from jsonb_array_elements(v_buses) b where b ->> 'id' = coalesce(v_route ->> 'busId', (v_buses -> 0) ->> 'id') limit 1;
  if v_bus is null then v_bus := v_buses -> 0; end if;
  select coalesce(array_agg(s), '{}') into v_valid from jsonb_array_elements(v_bus -> 'rows') row_, jsonb_array_elements_text(row_) s where s is not null and s <> '';
  if p_seats is null or cardinality(p_seats) < 1 then raise exception 'DATOS:Elegí al menos un asiento.'; end if;
  if cardinality(p_seats) > 20 then raise exception 'DATOS:Hasta 20 asientos por venta.'; end if;
  if (select count(distinct x) from unnest(p_seats) x) <> cardinality(p_seats) then raise exception 'DATOS:Hay un asiento repetido.'; end if;
  foreach v_seat in array p_seats loop
    if not (v_seat = any (v_valid)) then raise exception 'DATOS:El asiento % no existe en este coche.', v_seat; end if;
  end loop;
  if p_people is not null and (jsonb_typeof(p_people) <> 'array' or jsonb_array_length(p_people) > cardinality(p_seats)) then raise exception 'DATOS:Los datos de pasajeros no coinciden con los asientos.'; end if;

  -- precio: la tarifa publicada en el panel (Tarifas por parada). Sin tarifa publicada, lo escribe el vendedor (queda registrado).
  v_fares := coalesce(v_route -> 'fares', '{}'::jsonb);
  v_pa := case when p_from = 0 then 0 else (v_fares ->> (v_stops ->> p_from))::numeric end;
  v_pb := (v_fares ->> (v_stops ->> p_to))::numeric;
  v_fare := case when v_pb is not null and v_pa is not null and v_pb > v_pa then v_pb - v_pa else null end;
  if v_fare is null then
    if p_price is null or p_price <= 0 or p_price > 10000000 then raise exception 'PRECIO:Este tramo no tiene tarifa publicada: escribí el precio del pasaje.'; end if;
    v_fare := round(p_price, 2); v_manual := true;
  end if;
  v_total := v_fare * cardinality(p_seats);

  perform public.release_expired_holds();
  loop
    v_code := 'PB-' || upper(translate(substr(md5(random()::text || clock_timestamp()::text), 1, 6), '01oil', '23abc'));
    exit when not exists (select 1 from reservations where code = v_code);
  end loop;

  for v_i in 1 .. cardinality(p_seats) loop
    v_name := left(btrim(coalesce(p_people -> (v_i - 1) ->> 'name', '')), 80);
    v_doc  := left(btrim(coalesce(p_people -> (v_i - 1) ->> 'doc', '')), 20);
    if v_doc <> '' and v_doc !~ '^[A-Za-z0-9.-]{5,20}$' then raise exception 'DATOS:Revisá el documento del pasajero %.', v_i; end if;
    begin
      insert into reservations (code, route_id, trip_date, trip_time, from_idx, to_idx, from_name, to_name, seat, passenger_name, passenger_doc, fare, status, source, boleteria, sold_by, hold_expires_at, note)
      values (v_code, p_route, p_date, p_time, p_from, p_to, v_stops ->> p_from, v_stops ->> p_to, p_seats[v_i], coalesce(nullif(v_name, ''), 'Pasajero'), v_doc, v_fare,
              case when v_pending then 'pendiente' else 'confirmada' end, 'boleteria', v_bol, auth.uid(),
              case when v_pending then now() + interval '15 minutes' else null end,
              case when v_manual then 'Precio escrito a mano en boletería por ' || (v_me ->> 'name') else '' end);
    exception when exclusion_violation then
      raise exception 'SEAT_TAKEN:%', p_seats[v_i];  -- revierte todo: no queda ninguna venta a medias
    end;
  end loop;

  if not v_pending then
    insert into payments (code, kind, amount, method, ref, note, boleteria)
    values (v_code, 'cobro', v_total, case when p_method = 'efectivo' then 'efectivo' else 'mercadopago' end, left(btrim(coalesce(p_ref, '')), 60),
            case when v_guard then 'A bordo · ' else 'Boletería ' || v_bol || ' · ' end || (v_me ->> 'name') || case when p_method = 'mp_local' then ' · Mercado Pago del local' else '' end, v_bol);
    for v_rid in select id from reservations where code = v_code order by seat loop
      t := public.ticket_issue(v_rid, v_fare, case when p_method = 'efectivo' then 'efectivo' else 'mercadopago' end, v_bol);
      v_tickets := v_tickets || public.ticket_json(t);
    end loop;
  end if;

  return jsonb_build_object('code', v_code, 'total', v_total, 'fare', v_fare, 'manual_price', v_manual, 'pending', v_pending,
    'expires', case when v_pending then now() + interval '15 minutes' end, 'tickets', v_tickets);
end;
$$;

-- Anular un boleto: libera el asiento y registra la devolución del dinero en la caja.
-- El vendedor puede anular los de su boletería emitidos hoy, antes de la salida; la administración, siempre.
create or replace function public.bol_void(p_ticket text, p_reason text) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); t tickets; v_now timestamp := public.jujuy_now();
begin
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'DATOS:Escribí el motivo de la anulación.'; end if;
  select * into t from tickets where code = upper(btrim(p_ticket)) for update;
  if not found then raise exception 'DATOS:No existe ese boleto.'; end if;
  if t.voided_at is not null then raise exception 'ESTADO:Ese boleto ya estaba anulado.'; end if;
  if not (v_me ->> 'admin')::boolean then
    if t.boleteria <> v_me ->> 'boleteria' then raise exception 'PERMISO:Ese boleto es de otra boletería.'; end if;
    if (v_me ->> 'role') = 'guarda' and t.issued_by is distinct from auth.uid() then raise exception 'PERMISO:Ese boleto lo vendió otra persona. Pedíselo a la administración.'; end if;
    if (t.issued_at at time zone 'America/Argentina/Jujuy')::date <> v_now::date then raise exception 'PERMISO:Solo se anulan en boletería los boletos emitidos hoy. Pedíselo a la administración.'; end if;
    if (v_me ->> 'role') <> 'guarda' and v_now > t.trip_date::timestamp + (t.trip_time || ':00')::interval then raise exception 'PERMISO:Ese coche ya salió. Pedíselo a la administración.'; end if;
  end if;
  update tickets set voided_at = now(), voided_by = auth.uid(), void_reason = btrim(p_reason) where id = t.id;
  update reservations set status = 'cancelada' where id = t.reservation_id;
  if coalesce(t.price, 0) > 0 then
    insert into payments (code, kind, amount, method, note, boleteria)
    values (t.sale_code, 'devolucion', t.price, t.method, 'Anulación del boleto ' || t.code || ' (asiento ' || t.seat || '): ' || btrim(p_reason), t.boleteria);
  end if;
  select * into t from tickets where id = t.id;
  return public.ticket_json(t);
end;
$$;

-- Caja del día de la boletería: boletos emitidos, anulados y lo cobrado por medio de pago.
create or replace function public.bol_day(p_date date default null, p_boleteria text default null) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(p_boleteria); v_d date := coalesce(p_date, public.jujuy_now()::date); v_bol text := v_me ->> 'boleteria';
begin
  if (v_me ->> 'role') = 'guarda' then
    return jsonb_build_object(
      'date', v_d, 'boleteria', v_bol, 'guard', true,
      'tickets', coalesce((select jsonb_agg(public.ticket_json(t) order by t.issued_at desc) from tickets t
                            where t.issued_by = auth.uid() and (t.issued_at at time zone 'America/Argentina/Jujuy')::date = v_d), '[]'::jsonb),
      'cash', coalesce((select jsonb_object_agg(method, total) from (
                 select method, sum(price) as total from tickets
                  where issued_by = auth.uid() and voided_at is null and (issued_at at time zone 'America/Argentina/Jujuy')::date = v_d group by method) x), '{}'::jsonb));
  end if;
  return jsonb_build_object(
    'date', v_d, 'boleteria', v_bol,
    'tickets', coalesce((select jsonb_agg(public.ticket_json(t) order by t.issued_at desc) from tickets t
                          where t.boleteria = v_bol and (t.issued_at at time zone 'America/Argentina/Jujuy')::date = v_d), '[]'::jsonb),
    'cash', coalesce((select jsonb_object_agg(method, total) from (
               select method, sum(case kind when 'cobro' then amount else -amount end) as total from payments
                where boleteria = v_bol and (created_at at time zone 'America/Argentina/Jujuy')::date = v_d group by method) x), '{}'::jsonb));
end;
$$;


-- 8) A BORDO: el guarda ve quién viaja, controla boletos y marca a cada pasajero cuando sube ----------------
-- Lista del coche: todos los asientos ocupados de esa salida (web, boletería, a bordo y cupos), por parada donde suben.
create or replace function public.guard_manifest(p_route text, p_date date, p_time text) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller();
begin
  return jsonb_build_object(
    'closed', exists (select 1 from closed_trips c where c.route_id = p_route and c.trip_date = p_date and (c.trip_time is null or c.trip_time = p_time)),
    'passengers', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'seat', r.seat, 'from', r.from_idx, 'to', r.to_idx, 'from_name', r.from_name, 'to_name', r.to_name,
        'name', r.passenger_name, 'doc', r.passenger_doc, 'source', r.source, 'status', r.status, 'sale', r.code, 'channel', r.boleteria,
        'ticket', (select t.code from tickets t where t.reservation_id = r.id and t.voided_at is null limit 1),
        'boarded_at', r.boarded_at)
        order by r.from_idx, nullif(regexp_replace(r.seat, '\D', '', 'g'), '')::int nulls last, r.seat)
      from reservations r
      where r.route_id = p_route and r.trip_date = p_date and r.trip_time = p_time and r.status <> 'cancelada'
        and not (r.status = 'pendiente' and r.hold_expires_at is not null and r.hold_expires_at < now())), '[]'::jsonb));
end;
$$;

-- Marcar (o desmarcar) que el pasajero subió.
create or replace function public.guard_board(p_id uuid, p_on boolean default true) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); r reservations;
begin
  update reservations set boarded_at = case when p_on then coalesce(boarded_at, now()) else null end
   where id = p_id and status = 'confirmada' returning * into r;
  if not found then raise exception 'DATOS:Ese pasajero no tiene el pasaje pago o la reserva no existe.'; end if;
  return jsonb_build_object('id', r.id, 'seat', r.seat, 'boarded_at', r.boarded_at);
end;
$$;

-- Controlar un boleto (código XXXX-XXXX-XXXX del QR) o una reserva de la web (PB-XXXXXX) para el viaje del guarda.
create or replace function public.guard_check(p_code text, p_route text, p_date date, p_time text) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); v_code text := upper(btrim(coalesce(p_code, ''))); t tickets; v_ok boolean; v jsonb;
begin
  -- el QR trae la dirección completa de /verificar (…/verificar?c=CODIGO): se toma solo el código
  if v_code ~ '[?&]C=' then v_code := substring(v_code from '[?&]C=([A-Z0-9-]+)'); end if;
  v_code := regexp_replace(coalesce(v_code, ''), '[^A-Z0-9-]', '', 'g');
  if v_code ~ '^[A-Z0-9]{4}-?[A-Z0-9]{4}-?[A-Z0-9]{4}$' then
    v_code := substr(replace(v_code, '-', ''), 1, 4) || '-' || substr(replace(v_code, '-', ''), 5, 4) || '-' || substr(replace(v_code, '-', ''), 9, 4);
    select * into t from tickets where code = v_code;
    if not found then return jsonb_build_object('kind', 'ticket', 'valid', false, 'reason', 'no_existe', 'code', v_code); end if;
    v_ok := right(t.code, 4) = public.ticket_sig(replace(left(t.code, 9), '-', ''), public.ticket_payload(t));
    select jsonb_build_array(jsonb_build_object('id', r.id, 'seat', r.seat, 'from_name', r.from_name, 'to_name', r.to_name, 'name', r.passenger_name, 'doc', r.passenger_doc, 'status', r.status, 'boarded_at', r.boarded_at))
      into v from reservations r where r.id = t.reservation_id;
    return jsonb_build_object('kind', 'ticket', 'code', t.code,
      'valid', v_ok and t.voided_at is null and t.route_id = p_route and t.trip_date = p_date and t.trip_time = p_time,
      'reason', case when not v_ok then 'firma' when t.voided_at is not null then 'anulado'
                     when t.route_id <> p_route or t.trip_date <> p_date or t.trip_time <> p_time then 'otro_viaje' else 'ok' end,
      'trip', jsonb_build_object('route', t.route_id, 'date', t.trip_date, 'time', t.trip_time), 'seats', coalesce(v, '[]'::jsonb));
  end if;
  if v_code ~ '^PB-[A-Z0-9]{6}$' then
    select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'seat', r.seat, 'from_name', r.from_name, 'to_name', r.to_name, 'name', r.passenger_name, 'doc', r.passenger_doc,
             'status', r.status, 'boarded_at', r.boarded_at) order by r.seat), '[]'::jsonb)
      into v from reservations r where r.code = v_code and r.route_id = p_route and r.trip_date = p_date and r.trip_time = p_time and r.status <> 'cancelada';
    if jsonb_array_length(v) = 0 then
      return jsonb_build_object('kind', 'reserva', 'code', v_code, 'valid', false,
        'reason', case when exists (select 1 from reservations where code = v_code and status <> 'cancelada') then 'otro_viaje' else 'no_existe' end, 'seats', '[]'::jsonb);
    end if;
    return jsonb_build_object('kind', 'reserva', 'code', v_code,
      'valid', not exists (select 1 from jsonb_array_elements(v) x where x ->> 'status' <> 'confirmada'),
      'reason', case when exists (select 1 from jsonb_array_elements(v) x where x ->> 'status' <> 'confirmada') then 'sin_pagar' else 'ok' end, 'seats', v);
  end if;
  return jsonb_build_object('kind', 'desconocido', 'valid', false, 'reason', 'formato', 'code', v_code, 'seats', '[]'::jsonb);
end;
$$;

-- 9) AVISOS A PASAJEROS: demoras, desvíos, cortes de ruta, accidentes, coche averiado o detenido ---------------
-- Los publica el guarda desde el coche (para su viaje) o la administración desde el ERP (para un viaje, un servicio o para todos).
-- El público los ve en /envivo. Vencen solos (12 h por defecto) o cuando alguien los da por resueltos.
create table if not exists public.trip_notices (
  id          uuid primary key default gen_random_uuid(),
  route_id    text,                     -- null: aviso para todos los servicios
  trip_date   date,                     -- null: todos los días (mientras esté vigente)
  trip_time   text,                     -- null: todas las salidas de ese servicio
  kind        text not null check (kind in ('demora', 'desvio', 'corte', 'accidente', 'averia', 'detenido', 'otro')),
  delay_min   int check (delay_min between 0 and 1440),
  place       text not null default '',
  message     text not null default '',
  lat         double precision check (lat between -90 and 90),
  lng         double precision check (lng between -180 and 180),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  created_by  uuid,
  author      text not null default '',
  expires_at  timestamptz not null default now() + interval '12 hours',
  resolved_at timestamptz,
  resolved_by uuid
);
create index if not exists trip_notices_vivos_idx on public.trip_notices (expires_at) where resolved_at is null;
alter table public.trip_notices enable row level security;
drop policy if exists "admin ve avisos" on public.trip_notices;
create policy "admin ve avisos" on public.trip_notices for select to authenticated using (public.is_admin());

create or replace function public.notice_json(n trip_notices, p_private boolean default false) returns jsonb language sql stable as
$$
  select jsonb_build_object('id', n.id, 'route', n.route_id, 'date', n.trip_date, 'time', n.trip_time, 'kind', n.kind, 'delay_min', n.delay_min,
    'place', n.place, 'message', n.message, 'lat', n.lat, 'lng', n.lng, 'created_at', n.created_at, 'updated_at', n.updated_at, 'expires_at', n.expires_at)
    || case when p_private then jsonb_build_object('author', n.author, 'resolved_at', n.resolved_at,
         'active', n.resolved_at is null and n.expires_at > now()) else '{}'::jsonb end;
$$;

-- Publicar un aviso. Si ya hay uno vigente del mismo tipo para el mismo viaje, se actualiza (no se repite).
create or replace function public.notice_post(p_route text, p_date date, p_time text, p_kind text, p_delay int default null, p_place text default '',
  p_message text default '', p_lat double precision default null, p_lng double precision default null, p_hours int default 12)
returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); v_route jsonb; n trip_notices; v_place text := left(btrim(coalesce(p_place, '')), 120); v_msg text := left(btrim(coalesce(p_message, '')), 280);
begin
  if p_kind is null or p_kind not in ('demora', 'desvio', 'corte', 'accidente', 'averia', 'detenido', 'otro') then raise exception 'DATOS:Elegí qué pasó.'; end if;
  if p_route is null and not (v_me ->> 'admin')::boolean then raise exception 'PERMISO:Los avisos para todos los servicios los publica la administración.'; end if;
  if (v_me ->> 'role') = 'guarda' and (p_date is null or p_time is null) then raise exception 'DATOS:Elegí el viaje del aviso.'; end if;
  if p_route is not null then
    select r into v_route from site_content c, jsonb_array_elements(coalesce(c.data -> 'routes', '[]'::jsonb)) r where c.id = 'main' and r ->> 'id' = p_route limit 1;
    if v_route is null then raise exception 'DATOS:Ese servicio no existe.'; end if;
    if p_time is not null and not (coalesce(v_route -> 'times', '[]'::jsonb) ? p_time) then raise exception 'DATOS:Ese horario no existe.'; end if;
  end if;
  if p_kind = 'demora' and (p_delay is null or p_delay < 1 or p_delay > 1440) then raise exception 'DATOS:Escribí cuántos minutos de demora.'; end if;
  if p_delay is not null and (p_delay < 0 or p_delay > 1440) then raise exception 'DATOS:La demora va de 0 a 1440 minutos.'; end if;
  if p_kind = 'otro' and v_msg = '' then raise exception 'DATOS:Escribí el aviso.'; end if;
  if (p_lat is null) <> (p_lng is null) or (p_lat is not null and (p_lat not between -90 and 90 or p_lng not between -180 and 180)) then raise exception 'DATOS:La ubicación no es válida.'; end if;
  if p_hours is null or p_hours < 1 or p_hours > 72 then raise exception 'DATOS:El aviso dura entre 1 y 72 horas.'; end if;
  update trip_notices set delay_min = p_delay, place = v_place, message = v_msg, lat = coalesce(p_lat, lat), lng = coalesce(p_lng, lng),
         updated_at = now(), author = v_me ->> 'name', expires_at = now() + make_interval(hours => p_hours)
   where resolved_at is null and expires_at > now() and kind = p_kind
     and route_id is not distinct from p_route and trip_date is not distinct from p_date and trip_time is not distinct from p_time
  returning * into n;
  if not found then
    insert into trip_notices (route_id, trip_date, trip_time, kind, delay_min, place, message, lat, lng, created_by, author, expires_at)
    values (p_route, p_date, p_time, p_kind, p_delay, v_place, v_msg, p_lat, p_lng, auth.uid(), v_me ->> 'name', now() + make_interval(hours => p_hours))
    returning * into n;
  end if;
  return public.notice_json(n, true);
end;
$$;

create or replace function public.notice_resolve(p_id uuid) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); n trip_notices;
begin
  update trip_notices set resolved_at = now(), resolved_by = auth.uid(), updated_at = now() where id = p_id and resolved_at is null returning * into n;
  if not found then raise exception 'DATOS:Ese aviso ya no está vigente.'; end if;
  return public.notice_json(n, true);
end;
$$;

-- Lo que ve el público: solo los avisos vigentes, sin quién los publicó.
create or replace function public.public_notices() returns jsonb language sql stable security definer set search_path = public as
$$
  select coalesce(jsonb_agg(public.notice_json(n) order by n.created_at desc), '[]'::jsonb) from trip_notices n
   where n.resolved_at is null and n.expires_at > now() and (n.trip_date is null or n.trip_date >= public.jujuy_now()::date - 1);
$$;

-- Para el ERP y el guarda: los de los últimos días, vigentes y resueltos, con quién los publicó.
create or replace function public.notice_list(p_days int default 3) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller();
begin
  return coalesce((select jsonb_agg(public.notice_json(n, true) order by (n.resolved_at is null and n.expires_at > now()) desc, n.created_at desc)
    from trip_notices n where n.created_at > now() - make_interval(days => greatest(1, least(coalesce(p_days, 3), 60)))), '[]'::jsonb);
end;
$$;

-- 10) PERMISOS de lo nuevo -----------------------------------------------------------------------------
revoke all on function public.guard_manifest(text, date, text), public.guard_board(uuid, boolean), public.guard_check(text, text, date, text),
  public.notice_post(text, date, text, text, int, text, text, double precision, double precision, int), public.notice_resolve(uuid), public.notice_list(int) from public, anon;
grant execute on function public.guard_manifest(text, date, text), public.guard_board(uuid, boolean), public.guard_check(text, text, date, text),
  public.notice_post(text, date, text, text, int, text, text, double precision, double precision, int), public.notice_resolve(uuid), public.notice_list(int) to authenticated;
revoke all on function public.public_notices() from public;
grant execute on function public.public_notices() to anon, authenticated;
revoke all on public.trip_notices from anon;
