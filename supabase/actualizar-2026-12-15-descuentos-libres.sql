-- =====================================================================================
--  PANAMERICANO · DESCUENTOS SIN TOPE DE PASAJES (2026-12-15)
--  Va después de actualizar-2026-12-14-boleteria-operacion.sql. Se puede volver a correr. No borra ni cambia datos.
--
--  Antes: la ventanilla solo podía pedir descuento para 2 a 5 pasajes y una venta tenía como máximo 20 asientos, así que
--  un coche completo (o un grupo grande) no se podía vender con un precio especial.
--  Ahora:
--   1. El descuento se pide para la cantidad de pasajes que la ventanilla quiera (1 o más; el límite es el coche).
--   2. La ventanilla escribe el precio por pasaje que quiere cobrar (requested_price). El administrador lo ve, lo aprueba
--      tal cual o lo cambia (precio por pasaje, monto fijo o porcentaje) y recién ahí se genera el código.
--   3. El código sigue igual: 16 caracteres al azar (80 bits), un solo uso, ligado a la ventanilla, la caja, la salida,
--      el tramo y los asientos pedidos, con vencimiento (60 minutos por defecto, de 5 a 1440). En la base queda solo su huella.
--   4. Con un descuento autorizado la venta acepta más de 20 asientos (los que aprobó el administrador). Sin autorización
--      sigue el tope de 20 por venta.
--   5. Auditoría: quién pide (y a qué precio), quién aprueba y genera el código, quién lo canjea y en qué venta se usa
--      quedan en bol_discount_events y en el registro general de auditoría (triggers «auditoria» de las tablas de descuento).
--  Volver atrás: revertir-2026-12-15-descuentos-libres.sql.
-- =====================================================================================

begin;

-- 1) CANTIDAD Y PRECIO LIBRES -------------------------------------------------------------------------------
alter table public.bol_discount_requests drop constraint if exists bol_discount_requests_pax_check;
alter table public.bol_discount_requests add constraint bol_discount_requests_pax_check check (pax >= 1);
alter table public.bol_discount_requests add column if not exists requested_price numeric(12, 2);   -- precio por pasaje que pide la ventanilla
alter table public.bol_discount_requests drop constraint if exists bol_discount_requests_requested_price_check;
alter table public.bol_discount_requests add constraint bol_discount_requests_requested_price_check check (requested_price is null or requested_price > 0);
alter table public.bol_discount_requests drop constraint if exists bol_discount_requests_kind_check;
alter table public.bol_discount_requests add constraint bol_discount_requests_kind_check check (kind in ('monto', 'porcentaje', 'precio'));

update public.acc_permissions
   set help = 'Aprueba o rechaza los descuentos que piden las ventanillas (cualquier cantidad de pasajes, al precio que pidan o al que decida), genera el código de un solo uso y lo revoca.'
 where key = 'boleteria.descuentos';

-- 2) FICHA DEL DESCUENTO: suma el precio pedido y la tarifa por pasaje ------------------------------------------
create or replace function public.bol_discount_row(p_request uuid) returns jsonb language sql stable security definer set search_path = public as
$$
  select jsonb_build_object('id', d.id, 'ref', d.ref, 'status', d.status, 'created_at', d.created_at, 'reason', d.reason,
    'requested_by', public.bol_name(d.requested_by), 'window', w.name, 'boleteria', d.boleteria, 'caja', d.cash_session_id,
    'route', d.route_id, 'date', d.trip_date, 'time', d.trip_time, 'from', public.bol_place(public.bol_route(d.route_id), d.from_idx),
    'to', public.bol_place(public.bol_route(d.route_id), d.to_idx), 'seats', to_jsonb(d.seats), 'pax', d.pax,
    'original_total', d.original_total, 'fare', round(d.original_total / d.pax, 2), 'requested_price', d.requested_price,
    'requested_total', case when d.requested_price is not null then d.requested_price * d.pax end,
    'kind', d.kind, 'value', d.value, 'discount_amount', d.discount_amount,
    'final_total', case when d.discount_amount is not null then d.original_total - d.discount_amount end,
    'decided_by', public.bol_name(d.decided_by), 'decided_at', d.decided_at, 'decision_note', d.decision_note, 'expires_at', d.expires_at,
    'used_at', d.used_at, 'used_by', public.bol_name(d.used_by), 'sale', d.used_sale_code,
    'applied', (select jsonb_build_object('original_total', sd.original_total, 'discount_amount', sd.discount_amount, 'final_total', sd.final_total,
                  'applied_by', public.bol_name(sd.applied_by), 'at', sd.created_at, 'reverted_at', sd.reverted_at, 'reverted_by', public.bol_name(sd.reverted_by), 'revert_reason', sd.revert_reason)
                  from bol_sale_discounts sd where sd.request_id = d.id),
    'code_state', (select c.status from bol_discount_codes c where c.request_id = d.id order by c.issued_at desc limit 1),
    'events', (select jsonb_agg(jsonb_build_object('at', e.at, 'action', e.action, 'by', public.bol_name(e.actor), 'detail', e.detail) order by e.at)
                 from bol_discount_events e where e.request_id = d.id))
  from bol_discount_requests d left join bol_windows w on w.id = d.window_id where d.id = p_request;
$$;

-- 3) PEDIDO: cualquier cantidad de pasajes y el precio por pasaje que quiere la ventanilla ------------------------
drop function if exists public.bol_discount_request(text, date, text, int, int, text[], text);
create or replace function public.bol_discount_request(p_route text, p_date date, p_time text, p_from int, p_to int, p_seats text[], p_reason text, p_price numeric default null) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_ctx jsonb := public.bol_ctx(true); v_route jsonb := public.bol_route(p_route); v_err text; v_fare numeric; d bol_discount_requests;
begin
  if (v_ctx ->> 'role') = 'guarda' then raise exception 'PERMISO:Los descuentos se piden desde una ventanilla.'; end if;
  v_err := public.bol_offer_error(v_route, p_time, p_from, p_to, 'boleteria');
  if v_err is not null then raise exception '%', v_err; end if;
  perform public.bol_check_seats(p_route, p_date, p_time, p_seats);   -- al menos un asiento, sin repetidos y que existan en el coche
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'DATOS:Escribí el motivo del descuento.'; end if;
  if lower(btrim(public.bol_place(v_route, p_from))) <> lower(btrim(v_ctx ->> 'boleteria')) and not (v_ctx ->> 'admin')::boolean then
    raise exception 'PERMISO:Desde la boletería de % solo se venden pasajes que suben en %.', v_ctx ->> 'boleteria', v_ctx ->> 'boleteria';
  end if;
  v_fare := public.bol_fare(v_route, p_from, p_to);
  if v_fare is null then raise exception 'PRECIO:Este tramo no tiene tarifa publicada: el descuento se pide sobre la tarifa publicada.'; end if;
  if p_price is not null and (p_price <= 0 or round(p_price, 2) >= v_fare) then
    raise exception 'PRECIO:El precio por pasaje tiene que ser mayor a $ 0 y menor que la tarifa ($ %).', v_fare;
  end if;
  insert into bol_discount_requests (ref, window_id, boleteria, requested_by, cash_session_id, route_id, trip_date, trip_time, from_idx, to_idx, seats, pax, reason, original_total, requested_price)
  values (public.bol_short_code('DS'), (v_ctx ->> 'window_id')::uuid, v_ctx ->> 'boleteria', auth.uid(), (v_ctx ->> 'caja')::uuid, p_route, p_date, p_time, p_from, p_to,
          (select array_agg(x order by x) from unnest(p_seats) x), cardinality(p_seats), btrim(p_reason), v_fare * cardinality(p_seats), round(p_price, 2))
  returning * into d;
  insert into bol_discount_events (request_id, actor, action, detail) values (d.id, auth.uid(), 'solicitud',
    jsonb_build_object('pax', d.pax, 'original_total', d.original_total, 'fare', v_fare, 'requested_price', d.requested_price, 'reason', d.reason));
  return public.bol_discount_row(d.id);
end;
$$;
revoke all on function public.bol_discount_request(text, date, text, int, int, text[], text, numeric) from public, anon;
grant execute on function public.bol_discount_request(text, date, text, int, int, text[], text, numeric) to authenticated;

-- 4) APROBACIÓN: suma «precio» (precio final por pasaje), además de monto y porcentaje ----------------------------
-- Al aprobar se genera el código y se devuelve UNA sola vez: quien aprueba se lo pasa a la ventanilla. En la base queda solo su huella.
create or replace function public.bol_discount_decide(p_id uuid, p_approve boolean, p_kind text default null, p_value numeric default null, p_note text default '', p_minutes int default null) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('boleteria.descuentos'); d bol_discount_requests; v_amount numeric; v_min int; v_cap numeric := (public.bol_cfg() ->> 'discountMaxPct')::numeric; v_code text; v_fare numeric;
begin
  perform public.bol_discount_expire();
  select * into d from bol_discount_requests where id = p_id for update;
  if not found then raise exception 'DATOS:No existe esa solicitud.'; end if;
  if d.status <> 'pendiente' then raise exception 'ESTADO:Esa solicitud ya está %.', d.status; end if;
  if d.requested_by = v_me then raise exception 'PERMISO:No podés autorizar un descuento que pediste vos.'; end if;
  if not coalesce(p_approve, false) then
    update bol_discount_requests set status = 'rechazada', decided_by = v_me, decided_at = now(), decision_note = left(btrim(coalesce(p_note, '')), 300) where id = d.id;
    insert into bol_discount_events (request_id, actor, action, detail) values (d.id, v_me, 'rechazo', jsonb_build_object('note', btrim(coalesce(p_note, ''))));
    return jsonb_build_object('request', public.bol_discount_row(d.id), 'code', null);
  end if;
  if p_kind is null or p_kind not in ('monto', 'porcentaje', 'precio') or p_value is null or p_value <= 0 then
    raise exception 'DATOS:Indicá el descuento: precio por pasaje, monto o porcentaje.';
  end if;
  v_fare := round(d.original_total / d.pax, 2);
  if p_kind = 'porcentaje' then
    if p_value >= 100 then raise exception 'DATOS:El porcentaje tiene que ser menor a 100.'; end if;
    if v_cap is not null and p_value > v_cap then raise exception 'DATOS:El tope de descuento es %%%.', v_cap; end if;
    v_amount := round(d.original_total * p_value / 100, 2);
  elsif p_kind = 'precio' then
    if round(p_value, 2) >= v_fare then raise exception 'DATOS:El precio por pasaje tiene que ser menor que la tarifa ($ %).', v_fare; end if;
    v_amount := d.original_total - round(p_value, 2) * d.pax;
    if v_cap is not null and v_amount > round(d.original_total * v_cap / 100, 2) then raise exception 'DATOS:El tope de descuento es %%% del total.', v_cap; end if;
  else
    v_amount := round(p_value, 2);
    if v_cap is not null and v_amount > round(d.original_total * v_cap / 100, 2) then raise exception 'DATOS:El tope de descuento es %%% del total.', v_cap; end if;
  end if;
  if v_amount <= 0 or v_amount >= d.original_total then raise exception 'DATOS:El descuento tiene que ser mayor a 0 y menor que el total (%).', d.original_total; end if;
  v_min := greatest(5, least(coalesce(p_minutes, (public.bol_cfg() ->> 'discountMinutes')::int, 60), 1440));
  update bol_discount_requests set status = 'aprobada', decided_by = v_me, decided_at = now(), decision_note = left(btrim(coalesce(p_note, '')), 300),
         kind = p_kind, value = round(p_value, 2), discount_amount = v_amount, expires_at = now() + make_interval(mins => v_min) where id = d.id returning * into d;
  v_code := public.bol_discount_newcode(d.id, d.expires_at);
  insert into bol_discount_events (request_id, actor, action, detail) values
    (d.id, v_me, 'aprobacion', jsonb_build_object('kind', p_kind, 'value', round(p_value, 2), 'discount_amount', v_amount, 'final_total', d.original_total - v_amount,
                                                   'requested_price', d.requested_price, 'pax', d.pax, 'minutes', v_min)),
    (d.id, v_me, 'emision', jsonb_build_object('expires_at', d.expires_at));
  return jsonb_build_object('request', public.bol_discount_row(d.id), 'code', v_code);
end;
$$;

-- 5) VENTA: con descuento autorizado, sin el tope de 20 asientos -------------------------------------------------
create or replace function public.bol_sell(
  p_route text, p_date date, p_time text, p_from int, p_to int, p_seats text[], p_people jsonb,
  p_price numeric default null, p_method text default 'efectivo', p_ref text default '', p_boleteria text default null, p_discount uuid default null
) returns jsonb language plpgsql security definer set search_path = public as
$$
declare
  v_ctx jsonb := public.bol_ctx(false, p_boleteria);
  v_guard boolean := (v_ctx ->> 'role') = 'guarda';
  v_bol text; v_win uuid; v_caja uuid;
  v_data jsonb; v_route jsonb; v_err text; v_end int; v_now timestamp := public.jujuy_now(); v_dep timestamp; v_mins int; v_ahead int;
  v_fare numeric; v_manual boolean := false; v_code text; v_name text; v_doc text; v_total numeric; v_pending boolean := p_method = 'mp_qr';
  v_tickets jsonb := '[]'::jsonb; v_rid uuid; t tickets; v_i int; v_from_name text; v_to_name text;
  d bol_discount_requests; c bol_discount_codes; v_disc numeric := 0; v_share numeric; v_rest numeric; v_n int; v_seats_sorted text[];
begin
  if not v_guard then v_ctx := public.bol_ctx(true, p_boleteria); end if;   -- en la ventanilla hace falta la caja abierta
  v_bol := v_ctx ->> 'boleteria'; v_win := (v_ctx ->> 'window_id')::uuid; v_caja := (v_ctx ->> 'caja')::uuid;
  if p_method not in ('efectivo', 'mp_local', 'mp_qr') then raise exception 'DATOS:Elegí cómo cobra.'; end if;
  if p_method = 'mp_local' and btrim(coalesce(p_ref, '')) = '' then raise exception 'DATOS:Escribí el número de operación de Mercado Pago.'; end if;
  select data into v_data from site_content where id = 'main';
  v_route := public.bol_route(p_route);
  if v_route is null then raise exception 'DATOS:Ese servicio no existe.'; end if;
  if not (coalesce(v_route -> 'times', '[]'::jsonb) ? p_time) then raise exception 'DATOS:Ese horario no existe.'; end if;
  if v_guard then
    if p_from is null or p_to is null or p_from < 0 or p_to > public.bol_last_idx(v_route) or p_from >= p_to then raise exception 'DATOS:El tramo elegido no es válido.'; end if;
  else
    v_err := public.bol_offer_error(v_route, p_time, p_from, p_to, 'boleteria');
    if v_err is not null then raise exception '%', v_err; end if;
  end if;
  v_from_name := public.bol_place(v_route, p_from); v_to_name := public.bol_place(v_route, p_to);
  -- cada ventanilla vende los pasajes que suben en su boletería (el guarda vende donde esté el coche)
  if not (v_ctx ->> 'admin')::boolean and not v_guard and lower(btrim(v_from_name)) <> lower(btrim(v_bol)) then
    raise exception 'PERMISO:Desde la boletería de % solo se venden pasajes que suben en %.', v_bol, v_bol;
  end if;
  if (v_ctx ->> 'admin')::boolean and not v_guard and lower(btrim(v_from_name)) <> lower(btrim(v_bol)) and v_win is not null then
    raise exception 'PERMISO:Tu caja está abierta en la ventanilla % (%): desde ahí se venden pasajes que suben en %.', v_ctx ->> 'window', v_bol, v_bol;
  end if;
  v_ahead := coalesce((v_data -> 'booking' ->> 'daysAhead')::int, 60);
  v_dep := p_date::timestamp + (p_time || ':00')::interval;
  if p_date < v_now::date - 1 then raise exception 'DATOS:Esa fecha ya pasó.'; end if;
  if p_date > v_now::date + greatest(v_ahead, 60) + 1 then raise exception 'DATOS:Todavía no se vende para esa fecha.'; end if;
  -- hasta 15 minutos después de que el coche pasa por donde sube (con su hora real: Perico 23:15 es el día anterior a las 00:15)
  v_mins := public.bol_offset(v_route, p_time, p_from);
  if v_mins = -1 and p_from > 0 and not v_guard then raise exception 'DATOS:Ese coche no entra en %.', v_from_name; end if;
  v_end := public.bol_offset(v_route, p_time, p_to);
  if v_end = -1 then raise exception 'DATOS:Ese coche no entra en %.', v_to_name; end if;
  if v_guard then
    if v_now < v_dep - interval '3 hours' or v_now > v_dep + make_interval(mins => coalesce(v_end, 480) + 60) then
      raise exception 'DATOS:Ese viaje no está en curso. A bordo se venden pasajes solo durante el viaje.';
    end if;
  elsif v_now > v_dep + (case when v_mins is not null then make_interval(mins => v_mins + 15) else interval '8 hours' end) then raise exception 'DATOS:Ese coche ya pasó por esa parada.'; end if;
  if (public.trip_info(p_route, p_date, p_time) ->> 'closed')::boolean then raise exception 'CERRADA:Esa salida está cerrada.'; end if;

  perform public.bol_check_seats(p_route, p_date, p_time, p_seats);
  -- sin autorización, hasta 20 asientos por venta; con un descuento autorizado, los asientos que aprobó el administrador (un coche entero si hace falta)
  if cardinality(p_seats) > 20 and p_discount is null then raise exception 'DATOS:Hasta 20 asientos por venta. Para más, pedí un descuento con autorización.'; end if;
  if p_people is not null and (jsonb_typeof(p_people) <> 'array' or jsonb_array_length(p_people) > cardinality(p_seats)) then raise exception 'DATOS:Los datos de pasajeros no coinciden con los asientos.'; end if;

  -- precio: la tarifa publicada en el panel. Sin tarifa publicada, lo escribe el vendedor (queda registrado como precio a mano).
  v_fare := public.bol_fare(v_route, p_from, p_to);
  if v_fare is null then
    if p_discount is not null then raise exception 'PRECIO:Los descuentos se aplican sobre la tarifa publicada.'; end if;
    if p_price is null or p_price <= 0 or p_price > 10000000 then raise exception 'PRECIO:Este tramo no tiene tarifa publicada: escribí el precio del pasaje.'; end if;
    v_fare := round(p_price, 2); v_manual := true;
  end if;
  v_total := v_fare * cardinality(p_seats);

  -- descuento autorizado: tiene que ser exactamente lo aprobado (misma salida, tramo, asientos, ventanilla y caja)
  if p_discount is not null then
    if v_guard then raise exception 'PERMISO:A bordo no se aplican descuentos con autorización.'; end if;
    if v_pending then raise exception 'DATOS:Un descuento con autorización se cobra en efectivo o con el Mercado Pago del local.'; end if;
    select * into d from bol_discount_requests where id = p_discount for update;
    if not found then raise exception 'DESCUENTO:No existe esa autorización.'; end if;
    select * into c from bol_discount_codes where request_id = d.id and status in ('activa', 'desbloqueada', 'usada') order by issued_at desc limit 1 for update;
    select array_agg(x order by x) into v_seats_sorted from unnest(p_seats) x;
    if d.status = 'usada' or c.status = 'usada' then raise exception 'DESCUENTO:Esa autorización ya se usó en otra venta.'; end if;
    if d.status <> 'aprobada' then raise exception 'DESCUENTO:Esa autorización no está vigente (está %).', d.status; end if;
    if d.expires_at < now() then raise exception 'DESCUENTO:Esa autorización venció.'; end if;
    if c.id is null or c.status <> 'desbloqueada' or c.unlocked_session is distinct from v_caja then raise exception 'DESCUENTO:Primero ingresá el código de la autorización en esta caja.'; end if;
    if d.window_id is distinct from v_win or d.cash_session_id is distinct from v_caja then raise exception 'DESCUENTO:Esa autorización es de otra ventanilla o de otra caja.'; end if;
    if d.route_id <> p_route or d.trip_date <> p_date or d.trip_time <> p_time or d.from_idx <> p_from or d.to_idx <> p_to or d.seats <> v_seats_sorted then
      raise exception 'DESCUENTO:La venta cambió desde que se pidió la autorización (salida, tramo o asientos): pedí una nueva.';
    end if;
    if d.original_total <> v_total then raise exception 'DESCUENTO:La tarifa cambió desde que se pidió la autorización: pedí una nueva.'; end if;
    v_disc := d.discount_amount;
  end if;

  perform public.release_expired_holds();
  v_code := public.bol_short_code('PB');

  for v_i in 1 .. cardinality(p_seats) loop
    v_name := left(btrim(coalesce(p_people -> (v_i - 1) ->> 'name', '')), 80);
    v_doc  := left(btrim(coalesce(p_people -> (v_i - 1) ->> 'doc', '')), 20);
    if v_doc <> '' and v_doc !~ '^[A-Za-z0-9.-]{5,20}$' then raise exception 'DATOS:Revisá el documento del pasajero %.', v_i; end if;
    begin
      insert into reservations (code, route_id, trip_date, trip_time, from_idx, to_idx, from_name, to_name, seat, passenger_name, passenger_doc, fare, status, source, boleteria, sold_by, hold_expires_at, note, window_id, cash_session_id)
      values (v_code, p_route, p_date, p_time, p_from, p_to, v_from_name, v_to_name, p_seats[v_i], coalesce(nullif(v_name, ''), 'Pasajero'), v_doc, v_fare,
              case when v_pending then 'pendiente' else 'confirmada' end, 'boleteria', v_bol, auth.uid(),
              case when v_pending then now() + interval '15 minutes' else null end,
              case when v_manual then 'Precio escrito a mano en boletería por ' || (v_ctx ->> 'name') else '' end, v_win, v_caja);
    exception when exclusion_violation then
      raise exception 'SEAT_TAKEN:%', p_seats[v_i];  -- revierte todo: no queda ninguna venta a medias
    end;
  end loop;

  if not v_pending then
    insert into payments (code, kind, amount, method, ref, note, boleteria, window_id, cash_session_id)
    values (v_code, 'cobro', v_total - v_disc, case when p_method = 'efectivo' then 'efectivo' else 'mercadopago' end, left(btrim(coalesce(p_ref, '')), 60),
            case when v_guard then 'A bordo · ' else 'Boletería ' || v_bol || coalesce(' · ' || (v_ctx ->> 'window'), '') || ' · ' end || (v_ctx ->> 'name')
              || case when p_method = 'mp_local' then ' · Mercado Pago del local' else '' end
              || case when v_disc > 0 then ' · descuento ' || d.ref else '' end, v_bol, v_win, v_caja);
    v_n := cardinality(p_seats); v_rest := v_disc;
    v_i := 0;
    for v_rid in select id from reservations where code = v_code order by seat loop
      v_i := v_i + 1;
      -- el descuento se reparte entre los asientos (los centavos que sobran van al primero)
      v_share := case when v_disc = 0 then 0 when v_i = v_n then v_rest else trunc(v_disc / v_n, 2) end;
      v_rest := v_rest - v_share;
      t := public.ticket_issue(v_rid, v_fare - v_share, case when p_method = 'efectivo' then 'efectivo' else 'mercadopago' end, v_bol);
      if v_share > 0 then update tickets set discount = v_share where id = t.id returning * into t; end if;
      v_tickets := v_tickets || public.ticket_json(t);
    end loop;
    if p_discount is not null then
      update bol_discount_codes set status = 'usada', used_at = now(), used_by = auth.uid() where id = c.id;
      update bol_discount_requests set status = 'usada', used_at = now(), used_by = auth.uid(), used_sale_code = v_code where id = d.id;
      insert into bol_sale_discounts (sale_code, request_id, code_id, pax, original_total, discount_amount, final_total, applied_by, window_id, boleteria, cash_session_id)
      values (v_code, d.id, c.id, d.pax, v_total, v_disc, v_total - v_disc, auth.uid(), v_win, v_bol, v_caja);
      insert into bol_discount_events (request_id, actor, action, detail) values (d.id, auth.uid(), 'uso', jsonb_build_object('sale', v_code, 'original_total', v_total, 'discount_amount', v_disc, 'final_total', v_total - v_disc));
    end if;
  end if;

  return jsonb_build_object('code', v_code, 'total', v_total - v_disc, 'original_total', v_total, 'discount', v_disc, 'fare', v_fare, 'manual_price', v_manual, 'pending', v_pending,
    'expires', case when v_pending then now() + interval '15 minutes' end, 'tickets', v_tickets, 'window', v_ctx ->> 'window', 'caja', v_caja);
end;
$$;

commit;
