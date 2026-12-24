-- 24/12/2026 · Confirmación de subida autenticada y atómica.
-- Aplicar solamente después de verificar definiciones actuales y resguardo de producción.
begin;
alter table public.reservations add column if not exists boarded_by uuid;
create or replace function public.guard_check(p_code text, p_route text, p_date date, p_time text) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); v_code text := upper(btrim(coalesce(p_code, ''))); t tickets; v_ok boolean; v jsonb;
begin
  if coalesce(v_me ->> 'role', '') <> 'guarda' and coalesce((v_me ->> 'admin')::boolean, false) is not true then
    raise exception 'PERMISO:Solo choferes, guardas y supervisores autorizados.';
  end if;
  -- el QR trae la dirección completa de /verificar (…/verificar?c=CODIGO): se toma solo el código
  if v_code ~ '[?&]C=' then v_code := substring(v_code from '[?&]C=([A-Z0-9-]+)'); end if;
  v_code := regexp_replace(coalesce(v_code, ''), '[^A-Z0-9-]', '', 'g');
  if v_code ~ '^[A-Z0-9]{4}-?[A-Z0-9]{4}-?[A-Z0-9]{4}$' then
    v_code := substr(replace(v_code, '-', ''), 1, 4) || '-' || substr(replace(v_code, '-', ''), 5, 4) || '-' || substr(replace(v_code, '-', ''), 9, 4);
    select * into t from tickets where code = v_code;
    if not found then return jsonb_build_object('kind', 'ticket', 'valid', false, 'reason', 'no_existe', 'code', v_code); end if;
    v_ok := right(t.code, 4) = public.ticket_sig(replace(left(t.code, 9), '-', ''), public.ticket_payload(t));
    if not coalesce(v_ok,false) or t.voided_at is not null or t.route_id is distinct from p_route or t.trip_date is distinct from p_date or t.trip_time is distinct from p_time then
      return jsonb_build_object('kind','ticket','code',t.code,'valid',false,'reason',case when not coalesce(v_ok,false) then 'firma' when t.voided_at is not null then 'anulado' else 'otro_viaje' end,'seats','[]'::jsonb);
    end if;
    if not exists (select 1 from reservations r where r.id=t.reservation_id and r.status='confirmada' and r.route_id=p_route and r.trip_date=p_date and r.trip_time=p_time and r.seat=t.seat) then
      return jsonb_build_object('kind','ticket','code',t.code,'valid',false,'reason','sin_pagar','seats','[]'::jsonb);
    end if;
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
    if exists (select 1 from jsonb_array_elements(v) x where x ->> 'status' <> 'confirmada') then
      return jsonb_build_object('kind','reserva','code',v_code,'valid',false,'reason','sin_pagar','seats','[]'::jsonb);
    end if;
    -- El grupo no debe mostrar identidad ni anunciar validez si uno de sus
    -- boletos de boletería está adulterado, no coincide o fue anulado.
    if exists (
      select 1 from reservations r
      left join tickets tk on tk.reservation_id=r.id and tk.voided_at is null
      where r.code=v_code and r.route_id=p_route and r.trip_date=p_date and r.trip_time=p_time
        and r.status='confirmada' and (
          (r.source='boleteria' and tk.code is null) or
          (tk.code is not null and (
            right(tk.code,4) is distinct from public.ticket_sig(replace(left(tk.code,9),'-',''),public.ticket_payload(tk))
            or tk.route_id is distinct from r.route_id or tk.trip_date is distinct from r.trip_date
            or tk.trip_time is distinct from r.trip_time or tk.seat is distinct from r.seat
          ))
        )
    ) then
      return jsonb_build_object('kind','reserva','code',v_code,'valid',false,'reason','firma','seats','[]'::jsonb);
    end if;
    return jsonb_build_object('kind','reserva','code',v_code,'valid',true,'reason','ok','seats',v);
  end if;
  return jsonb_build_object('kind', 'desconocido', 'valid', false, 'reason', 'formato', 'code', v_code, 'seats', '[]'::jsonb);
end;
$$;

create or replace function public.guard_manifest(p_route text, p_date date, p_time text) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller();
begin
  if coalesce(v_me ->> 'role', '') <> 'guarda' and coalesce((v_me ->> 'admin')::boolean, false) is not true then
    raise exception 'PERMISO:Solo choferes, guardas y supervisores autorizados.';
  end if;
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

create or replace function public.guard_board(p_id uuid, p_on boolean default true) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); r reservations; v_code text;
begin
  if coalesce(v_me ->> 'role', '') <> 'guarda' and coalesce((v_me ->> 'admin')::boolean, false) is not true then
    raise exception 'PERMISO:Solo choferes, guardas y supervisores autorizados.';
  end if;
  if p_on is null then raise exception 'DATOS:Indicá la operación de subida.'; end if;
  -- El marcado manual del manifiesto conserva su flujo, pero también exige
  -- un pasaje confirmado y auténtico. No se bloquea reserva antes del boleto.
  if p_on then
    select * into r from reservations where id=p_id and status='confirmada';
    if not found then raise exception 'DATOS:Ese pasajero no tiene el pasaje pago o la reserva no existe.'; end if;
    select tk.code into v_code from tickets tk where tk.reservation_id=r.id and tk.voided_at is null;
    return public.guard_confirm_board(coalesce(v_code,r.code),r.route_id,r.trip_date,r.trip_time,r.id);
  end if;
  update reservations set boarded_at=null, boarded_by=null
   where id = p_id and status = 'confirmada' returning * into r;
  if not found then raise exception 'DATOS:Ese pasajero no tiene el pasaje pago o la reserva no existe.'; end if;
  return jsonb_build_object('id', r.id, 'seat', r.seat, 'boarded_at', r.boarded_at);
end;
$$;

create or replace function public.guard_confirm_board(p_code text, p_route text, p_date date, p_time text, p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); r reservations; t tickets; v jsonb; was_registered boolean;
begin
  if coalesce(v_me ->> 'role', '') <> 'guarda' and coalesce((v_me ->> 'admin')::boolean, false) is not true then
    raise exception 'PERMISO:Solo choferes, guardas y supervisores autorizados.';
  end if;
  -- Bloqueo en el mismo orden que bol_void (boleto, luego reserva).
  select tk.* into t from tickets tk where tk.reservation_id=p_id and tk.voided_at is null for update;
  select * into r from reservations where id=p_id for update;
  if not found or r.route_id is distinct from p_route or r.trip_date is distinct from p_date or r.trip_time is distinct from p_time or r.status <> 'confirmada' then
    raise exception 'DATOS:El asiento no está confirmado en este viaje.';
  end if;
  -- Una venta de boletería exige su boleto vigente y la firma real, incluso usando el código de venta.
  if r.source = 'boleteria' and t.code is null then
    raise exception 'DATOS:El asiento no tiene boleto vigente.';
  end if;
  if t.code is not null and (right(t.code,4) is distinct from public.ticket_sig(replace(left(t.code,9),'-',''),public.ticket_payload(t)) or t.route_id is distinct from r.route_id or t.trip_date is distinct from r.trip_date or t.trip_time is distinct from r.trip_time or t.seat is distinct from r.seat) then
    raise exception 'DATOS:El boleto no coincide con el asiento registrado.';
  end if;
  v := public.guard_check(p_code,p_route,p_date,p_time);
  if not coalesce((v->>'valid')::boolean,false) or not exists (select 1 from jsonb_array_elements(coalesce(v->'seats','[]'::jsonb)) x where (x->>'id')::uuid=p_id and x->>'status'='confirmada') then
    raise exception 'DATOS:El código no es válido para este asiento.';
  end if;
  was_registered := r.boarded_at is not null;
  if not was_registered then
    update reservations set boarded_at=now(), boarded_by=auth.uid() where id=p_id returning * into r;
  end if;
  return jsonb_build_object('id',r.id,'seat',r.seat,'boarded_at',r.boarded_at,'already_registered',was_registered);
end;
$$;
revoke all on function public.guard_confirm_board(text,text,date,text,uuid) from public, anon, authenticated;
grant execute on function public.guard_confirm_board(text,text,date,text,uuid) to authenticated;
revoke all on function public.guard_check(text,text,date,text), public.guard_manifest(text,date,text), public.guard_board(uuid,boolean) from public, anon, authenticated;
grant execute on function public.guard_check(text,text,date,text), public.guard_manifest(text,date,text), public.guard_board(uuid,boolean) to authenticated;
commit;

