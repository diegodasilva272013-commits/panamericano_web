-- =====================================================================================
--  PANAMERICANO · ACTUALIZAR LA BASE (un solo pegado)
--  Pegar TODO este archivo en: Supabase > SQL Editor > New query > Run.
--
--  Une, en el orden correcto, los dos archivos que hay que tener al día en la base real:
--    1) pagos.sql     -> tablas y funciones de pagos online (Mercado Pago / transferencia).
--    2) boleteria.sql -> boletería, boletos con código, cupos externos, "no entra" por parada, venta a bordo (guardas),
--                        lista de pasajeros, control de boletos, avisos a pasajeros (demoras, cortes, desvíos) y el cierre de seguridad.
--  Se puede volver a ejecutar sin problema: no borra reservas, cobros, boletos ni contenido de la web.
--  Requiere que ya estén schema.sql, booking.sql y erp.sql (ya lo están).
-- =====================================================================================


-- ##################################################  pagos.sql  ##################################################
-- =====================================================================================
--  PANAMERICANO · Pagos online (Mercado Pago y transferencia por Talo)
--  Pegar TODO este archivo en: Supabase > SQL Editor > New query > Run.
--  Va DESPUÉS de schema.sql, booking.sql y erp.sql. Solo CREA cosas (y agrega dos columnas a payments):
--  no borra ni cambia reservas ni cobros que ya existan, y se puede volver a ejecutar.
-- =====================================================================================

-- 1) Los cobros saben de qué proveedor vinieron. El par (proveedor, número de operación) es único:
--    si Mercado Pago o Talo avisan dos veces lo mismo, el cobro se registra UNA sola vez.
alter table public.payments add column if not exists provider text check (provider in ('mercadopago', 'talo'));
alter table public.payments add column if not exists provider_ref text;
create unique index if not exists payments_provider_ref_uni on public.payments (provider, provider_ref) where provider_ref is not null;

-- 2) Órdenes de pago: qué link o qué CVU se le dio a cada reserva.
create table if not exists public.payment_orders (
  id           uuid primary key default gen_random_uuid(),
  code         text not null,
  provider     text not null check (provider in ('mercadopago', 'talo')),
  provider_ref text not null,                                  -- Mercado Pago: id de la preferencia · Talo: id del pago
  amount       numeric(12, 2) not null check (amount > 0),
  state        text not null default 'pendiente' check (state in ('pendiente', 'pagada', 'vencida', 'revision')),
  data         jsonb not null default '{}'::jsonb,             -- link de pago, CVU, alias, vencimiento
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (provider, provider_ref)
);
create index if not exists payment_orders_code_idx on public.payment_orders (code);
alter table public.payment_orders enable row level security;

-- 3) Bitácora de avisos de los proveedores: qué llegó, si era auténtico y qué se hizo. Sirve para auditar.
create table if not exists public.payment_events (
  id       uuid primary key default gen_random_uuid(),
  at       timestamptz not null default now(),
  provider text not null,
  kind     text not null,                                      -- aviso, revision, error, firma_invalida, conciliacion
  ref      text not null default '',
  ok       boolean not null default true,
  detail   text not null default '',
  payload  jsonb
);
create index if not exists payment_events_at_idx on public.payment_events (at desc);
alter table public.payment_events enable row level security;

-- Solo los administradores pueden VER esto (el servidor escribe con su clave interna, que no pasa por estas reglas).
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'payment_orders' and policyname = 'admin ve ordenes de pago') then
    create policy "admin ve ordenes de pago" on public.payment_orders for select to authenticated using (public.is_admin());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'payment_events' and policyname = 'admin ve avisos de pago') then
    create policy "admin ve avisos de pago" on public.payment_events for select to authenticated using (public.is_admin());
  end if;
end
$$;

-- 4) FUNCIONES. Las "pay_..." las ejecuta SOLO el servidor de la web (clave de servicio): nadie desde el navegador.

-- Total que se debe de una reserva: suma de las tarifas de sus asientos vivos (o de los liberados por vencimiento,
-- para poder reabrir si el pago llega tarde). Nulo si algún asiento no tiene tarifa.
create or replace function public.pay_total(p_code text) returns numeric language sql stable security definer set search_path = public as
$$
  select case when count(*) = 0 or bool_or(fare is null) then null else sum(fare) end
    from reservations where code = p_code and (status <> 'cancelada' or released_at is not null);
$$;

-- Datos de una reserva para armar el pago. Nulo si no existe.
create or replace function public.pay_context(p_code text) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare v jsonb;
begin
  select jsonb_build_object(
      'code', p_code,
      'live', count(*) filter (where status <> 'cancelada'),
      'pending', count(*) filter (where status = 'pendiente'),
      'confirmed', count(*) filter (where status = 'confirmada'),
      'seats', count(*) filter (where status <> 'cancelada'),
      'total', public.pay_total(p_code),
      'paid', coalesce((select sum(case kind when 'cobro' then amount else -amount end) from payments where code = p_code), 0),
      'expires', max(hold_expires_at) filter (where status = 'pendiente'),
      'name', min(passenger_name), 'doc', min(passenger_doc), 'phone', min(phone), 'email', min(email),
      'from', min(from_name), 'to', min(to_name), 'date', min(trip_date), 'time', min(trip_time))
    into v from reservations where code = p_code;
  if (v ->> 'live')::int = 0 and not exists (select 1 from reservations where code = p_code and released_at is not null) then return null; end if;
  return v;
end;
$$;

-- Estado público de una reserva para la web (sin datos personales): confirmada, pendiente, vencida, cancelada o inexistente.
create or replace function public.pay_public_status(p_code text) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare r record;
begin
  select count(*) as n, count(*) filter (where status = 'pendiente') as pend, count(*) filter (where status = 'confirmada') as conf,
         max(hold_expires_at) filter (where status = 'pendiente') as exp, count(*) filter (where released_at is not null) as rel
    into r from reservations where code = p_code;
  if r.n = 0 then return jsonb_build_object('state', 'inexistente'); end if;
  if r.pend > 0 then
    return jsonb_build_object('state', case when r.exp is not null and r.exp <= now() then 'vencida' else 'pendiente' end, 'expires', r.exp);
  end if;
  if r.conf > 0 then return jsonb_build_object('state', 'confirmada'); end if;
  return jsonb_build_object('state', case when r.rel > 0 then 'vencida' else 'cancelada' end);
end;
$$;

-- Guarda la orden de pago (link o CVU) de una reserva. Si ya existe la misma, la actualiza.
create or replace function public.pay_order_save(p_code text, p_provider text, p_ref text, p_amount numeric, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public as
$$
declare v payment_orders;
begin
  insert into payment_orders(code, provider, provider_ref, amount, data) values (p_code, p_provider, p_ref, p_amount, coalesce(p_data, '{}'::jsonb))
  on conflict (provider, provider_ref) do update set data = excluded.data, updated_at = now()
  returning * into v;
  return to_jsonb(v);
end;
$$;

-- La orden vigente (pendiente) de una reserva con un proveedor: se reutiliza en vez de crear otra.
create or replace function public.pay_order_open(p_code text, p_provider text) returns jsonb language sql stable security definer set search_path = public as
$$
  select to_jsonb(o) from payment_orders o where o.code = p_code and o.provider = p_provider and o.state = 'pendiente' order by o.created_at desc limit 1;
$$;

-- Busca una orden por su número en el proveedor.
create or replace function public.pay_order_find(p_provider text, p_ref text) returns jsonb language sql stable security definer set search_path = public as
$$
  select to_jsonb(o) from payment_orders o where o.provider = p_provider and o.provider_ref = p_ref;
$$;

create or replace function public.pay_order_state(p_provider text, p_ref text, p_state text) returns void language sql security definer set search_path = public as
$$
  update payment_orders set state = p_state, updated_at = now() where provider = p_provider and provider_ref = p_ref and state <> 'pagada';
$$;

-- Registra un cobro o una devolución que informó el proveedor. Es idempotente: el mismo (proveedor, número) no se repite.
-- Si con este cobro la reserva queda paga, la confirma; si se había liberado por vencimiento, intenta reabrirla.
-- Si el asiento ya se vendió a otra persona, no se reabre: queda cancelada con plata cobrada ("a devolver" en el ERP).
create or replace function public.pay_register(p_code text, p_provider text, p_ref text, p_kind text, p_amount numeric, p_method text, p_note text, p_confirm boolean default true) returns jsonb
language plpgsql security definer set search_path = public as
$$
declare
  v_id uuid; v_total numeric; v_paid numeric; v_confirmed boolean := false; v_reopened boolean := false; v_refund boolean := false;
begin
  if p_kind not in ('cobro', 'devolucion') or p_amount is null or p_amount <= 0 then return jsonb_build_object('ok', false, 'reason', 'monto'); end if;
  if not exists (select 1 from reservations where code = p_code) then return jsonb_build_object('ok', false, 'reason', 'sin_reserva'); end if;

  insert into payments(code, kind, amount, method, paid_at, ref, note, provider, provider_ref)
  values (p_code, p_kind, p_amount, p_method, (now() at time zone 'America/Argentina/Jujuy')::date, coalesce(p_ref, ''), coalesce(p_note, ''), p_provider, p_ref)
  on conflict (provider, provider_ref) where provider_ref is not null do nothing
  returning id into v_id;
  if v_id is null then return jsonb_build_object('ok', true, 'inserted', false); end if;

  v_total := public.pay_total(p_code);
  select coalesce(sum(case kind when 'cobro' then amount else -amount end), 0) into v_paid from payments where code = p_code;

  if p_confirm and p_kind = 'cobro' and v_total is not null and v_paid >= v_total then
    update reservations set status = 'confirmada', hold_expires_at = null where code = p_code and status = 'pendiente';
    v_confirmed := found;
    if not v_confirmed and exists (select 1 from reservations where code = p_code and status = 'cancelada' and released_at is not null)
       and not exists (select 1 from reservations where code = p_code and status <> 'cancelada') then
      begin
        update reservations set status = 'confirmada', hold_expires_at = null, released_at = null where code = p_code and status = 'cancelada' and released_at is not null;
        v_reopened := found; v_confirmed := v_reopened;
      exception when exclusion_violation then
        v_refund := true;  -- el asiento ya lo tomó otra reserva: no se reabre y hay que devolver
      end;
    end if;
    update payment_orders set state = 'pagada', updated_at = now() where code = p_code and provider = p_provider and state in ('pendiente', 'revision');
  end if;

  return jsonb_build_object('ok', true, 'inserted', true, 'confirmed', v_confirmed, 'reopened', v_reopened, 'needs_refund', v_refund, 'paid', v_paid, 'total', v_total);
end;
$$;

-- Devoluciones de un pago de Mercado Pago: deja registrado lo devuelto hasta ahora (total acumulado) sin duplicar.
create or replace function public.pay_sync_refund(p_code text, p_provider text, p_base_ref text, p_refunded numeric, p_method text) returns jsonb
language plpgsql security definer set search_path = public as
$$
declare v_have numeric; v_prefix text := p_base_ref || ':refund:'; v_diff numeric; v_id uuid;
begin
  if p_refunded is null or p_refunded <= 0 then return jsonb_build_object('ok', true, 'inserted', false); end if;
  select coalesce(sum(amount), 0) into v_have from payments
   where code = p_code and provider = p_provider and kind = 'devolucion' and left(provider_ref, length(v_prefix)) = v_prefix;
  v_diff := p_refunded - v_have;
  if v_diff <= 0 then return jsonb_build_object('ok', true, 'inserted', false); end if;
  insert into payments(code, kind, amount, method, paid_at, ref, note, provider, provider_ref)
  values (p_code, 'devolucion', v_diff, p_method, (now() at time zone 'America/Argentina/Jujuy')::date, p_base_ref, 'Devolución informada por el proveedor', p_provider, v_prefix || p_refunded::text)
  on conflict (provider, provider_ref) where provider_ref is not null do nothing returning id into v_id;
  return jsonb_build_object('ok', true, 'inserted', v_id is not null, 'amount', v_diff);
end;
$$;

create or replace function public.pay_log(p_provider text, p_kind text, p_ref text, p_ok boolean, p_detail text, p_payload jsonb) returns void
language sql security definer set search_path = public as
$$
  insert into payment_events(provider, kind, ref, ok, detail, payload) values (p_provider, p_kind, coalesce(p_ref, ''), p_ok, coalesce(p_detail, ''), p_payload);
$$;

-- 5) PERMISOS: las funciones del servidor no las puede ejecutar nadie desde el navegador.
revoke all on function public.pay_total(text), public.pay_context(text), public.pay_order_save(text, text, text, numeric, jsonb), public.pay_order_open(text, text),
  public.pay_order_find(text, text), public.pay_order_state(text, text, text),
  public.pay_register(text, text, text, text, numeric, text, text, boolean), public.pay_sync_refund(text, text, text, numeric, text),
  public.pay_log(text, text, text, boolean, text, jsonb) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.pay_total(text), public.pay_context(text), public.pay_order_save(text, text, text, numeric, jsonb), public.pay_order_open(text, text),
      public.pay_order_find(text, text), public.pay_order_state(text, text, text),
      public.pay_register(text, text, text, text, numeric, text, text, boolean), public.pay_sync_refund(text, text, text, numeric, text),
      public.pay_log(text, text, text, boolean, text, jsonb), public.pay_public_status(text) to service_role;
  end if;
end
$$;
-- el estado público (confirmada / pendiente / vencida) sí lo puede consultar la web: no devuelve datos personales
grant execute on function public.pay_public_status(text) to anon, authenticated;

-- ##################################################  boleteria.sql  ##################################################
-- =====================================================================================
--  PANAMERICANO · Boletería centralizada, boletos con código infalsificable y cupos externos
--  Pegar TODO este archivo en: Supabase > SQL Editor > New query > Run.
--  Va DESPUÉS de schema.sql, booking.sql, erp.sql y pagos.sql. Se puede volver a ejecutar:
--  no borra reservas, cobros ni boletos.
--
--  Todo se apoya en la misma tabla de reservas: un asiento vendido por la web, por una boletería o
--  reservado para una plataforma externa ocupa su tramo, y la base impide venderlo dos veces.
--  Por eso lo que se vende en un lado se descuenta en todos los demás, en el momento.
-- =====================================================================================

-- 0) CANALES DE VENTA ----------------------------------------------------------------------
alter table public.reservations drop constraint if exists reservations_source_check;
alter table public.reservations add constraint reservations_source_check check (source in ('web', 'admin', 'boleteria', 'externo'));
alter table public.reservations add column if not exists boleteria text;   -- boletería que vendió (o nombre de la plataforma externa)
alter table public.reservations add column if not exists sold_by uuid;     -- vendedor (usuario)
alter table public.payments add column if not exists boleteria text;

-- Las ventas con QR de Mercado Pago en el mostrador también retienen el asiento unos minutos: si no se pagó, se libera.
create or replace function public.release_expired_holds() returns int language plpgsql security definer set search_path = public as
$$
declare v_n int;
begin
  with x as (
    update reservations set status = 'cancelada', released_at = now()
     where status = 'pendiente' and source in ('web', 'boleteria') and hold_expires_at is not null and hold_expires_at < now()
    returning 1)
  select count(*) into v_n from x;
  return v_n;
end;
$$;
grant execute on function public.release_expired_holds() to anon, authenticated;

-- 1) VENDEDORES DE BOLETERÍA -------------------------------------------------------------------
-- Cada vendedor entra con usuario y contraseña (los crea un administrador desde el ERP) y vende desde su boletería.
create table if not exists public.staff (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  username   text not null unique check (username ~ '^[a-z0-9._-]{3,30}$'),
  name       text not null,
  boleteria  text not null,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.staff enable row level security;
drop policy if exists "vendedor ve su fila" on public.staff;
create policy "vendedor ve su fila" on public.staff for select to authenticated using (user_id = auth.uid() or public.is_admin());
drop policy if exists "admin maneja vendedores" on public.staff;
create policy "admin maneja vendedores" on public.staff for all to authenticated using (public.is_admin()) with check (public.is_admin());
-- rol: vendedor de mostrador (boletería) o guarda (vende y controla a bordo, en el coche)
alter table public.staff add column if not exists role text not null default 'boleteria';
alter table public.staff drop constraint if exists staff_role_check;
alter table public.staff add constraint staff_role_check check (role in ('boleteria', 'guarda'));
-- el guarda marca a cada pasajero cuando sube al coche
alter table public.reservations add column if not exists boarded_at timestamptz;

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

create or replace function public.bol_me() returns jsonb language sql stable security definer set search_path = public as
$$ select public.bol_seller(); $$;

-- 2) BOLETOS ---------------------------------------------------------------------------------------
-- Un boleto por asiento. El código es al azar y lleva una firma calculada con una clave secreta que solo
-- conoce la base: no se puede inventar uno válido ni cambiarle los datos (asiento, fecha, DNI) sin que se note.
create table if not exists public.tickets (
  id             uuid primary key default gen_random_uuid(),
  code           text not null unique,
  sale_code      text not null,                      -- código de la venta (PB-XXXXXX), el mismo de las reservas
  reservation_id uuid not null references public.reservations(id) on delete restrict,
  route_id       text not null,
  trip_date      date not null,
  trip_time      text not null,
  from_name      text not null,
  to_name        text not null,
  seat           text not null,
  passenger_name text not null default '',
  passenger_doc  text not null default '',
  price          numeric(12, 2),
  method         text not null,                      -- efectivo, mercadopago
  boleteria      text not null,
  issued_by      uuid,
  issued_at      timestamptz not null default now(),
  prints         int not null default 1,
  voided_at      timestamptz,
  voided_by      uuid,
  void_reason    text not null default ''
);
-- el precio lo escribió el vendedor (el tramo no tenía tarifa publicada)
alter table public.tickets add column if not exists price_manual boolean not null default false;
create unique index if not exists tickets_reserva_viva_uni on public.tickets (reservation_id) where voided_at is null;
create index if not exists tickets_dia_idx on public.tickets (boleteria, issued_at);
create index if not exists tickets_venta_idx on public.tickets (sale_code);
alter table public.tickets enable row level security;
drop policy if exists "admin ve boletos" on public.tickets;
create policy "admin ve boletos" on public.tickets for select to authenticated using (public.is_admin());

-- clave secreta de las firmas: se genera sola la primera vez y nadie la puede leer desde afuera
create table if not exists public.ticket_keys (id int primary key check (id = 1), secret text not null);
alter table public.ticket_keys enable row level security;
revoke all on public.ticket_keys from public, anon, authenticated;
insert into public.ticket_keys (id, secret)
values (1, encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex'))
on conflict (id) do nothing;

-- alfabeto sin letras que se confunden (sin 0/O, 1/I/L)
create or replace function public.ticket_alpha(p_hex text, p_len int) returns text language sql immutable as
$$
  select string_agg(substr('23456789ABCDEFGHJKMNPQRSTUVWXYZ', (get_byte(decode(p_hex, 'hex'), i) % 31) + 1, 1), '' order by i)
    from generate_series(0, p_len - 1) i;
$$;

-- firma: hash doble con la clave (resistente a extensiones) sobre el código al azar y los datos del boleto
create or replace function public.ticket_sig(p_rand text, p_payload text) returns text language sql stable security definer set search_path = public as
$$
  select public.ticket_alpha(encode(sha256(convert_to(k.secret || encode(sha256(convert_to(k.secret || '|' || p_rand || '|' || p_payload, 'UTF8')), 'hex'), 'UTF8')), 'hex'), 4)
    from ticket_keys k where k.id = 1;
$$;
revoke all on function public.ticket_sig(text, text) from public, anon, authenticated;

create or replace function public.ticket_payload(t tickets) returns text language sql immutable as
$$ select concat_ws('|', t.route_id, t.trip_date::text, t.trip_time, t.seat, t.from_name, t.to_name, upper(btrim(t.passenger_doc)), upper(btrim(t.passenger_name))); $$;

-- emite el boleto de un asiento ya confirmado (si ya tiene uno vigente, devuelve ese)
create or replace function public.ticket_issue(p_reservation uuid, p_price numeric, p_method text, p_boleteria text) returns tickets
language plpgsql security definer set search_path = public as
$$
declare r reservations; t tickets; v_rand text; v_sig text;
begin
  select * into t from tickets where reservation_id = p_reservation and voided_at is null;
  if found then return t; end if;
  select * into r from reservations where id = p_reservation;
  if r.status <> 'confirmada' then raise exception 'ESTADO:El asiento % todavía no está pago.', r.seat; end if;
  loop
    v_rand := public.ticket_alpha(replace(gen_random_uuid()::text, '-', ''), 8);
    exit when not exists (select 1 from tickets where left(code, 9) = left(v_rand, 4) || '-' || right(v_rand, 4));
  end loop;
  t.id := gen_random_uuid(); t.sale_code := r.code; t.reservation_id := r.id; t.route_id := r.route_id; t.trip_date := r.trip_date; t.trip_time := r.trip_time;
  t.from_name := r.from_name; t.to_name := r.to_name; t.seat := r.seat; t.passenger_name := r.passenger_name; t.passenger_doc := r.passenger_doc;
  t.price := p_price; t.method := p_method; t.boleteria := p_boleteria; t.issued_by := auth.uid(); t.issued_at := now(); t.prints := 1; t.void_reason := ''; t.price_manual := coalesce(r.note, '') like 'Precio escrito a mano%';
  v_sig := public.ticket_sig(v_rand, public.ticket_payload(t));
  t.code := left(v_rand, 4) || '-' || right(v_rand, 4) || '-' || v_sig;
  insert into tickets select t.*;
  return t;
end;
$$;
revoke all on function public.ticket_issue(uuid, numeric, text, text) from public, anon, authenticated;

create or replace function public.ticket_json(t tickets) returns jsonb language sql stable as
$$
  select jsonb_build_object('code', t.code, 'sale', t.sale_code, 'route', t.route_id, 'date', t.trip_date, 'time', t.trip_time, 'from', t.from_name, 'to', t.to_name,
    'seat', t.seat, 'name', t.passenger_name, 'doc', t.passenger_doc, 'price', t.price, 'method', t.method, 'boleteria', t.boleteria,
    'issued_at', t.issued_at, 'prints', t.prints, 'voided', t.voided_at is not null, 'void_reason', t.void_reason, 'manual', t.price_manual,
    'seller', coalesce((select s.name from staff s where s.user_id = t.issued_by), case when t.issued_by is not null then 'Administración' end),
    'voided_at', t.voided_at,
    'voided_by', coalesce((select s.name from staff s where s.user_id = t.voided_by), case when t.voided_by is not null then 'Administración' end));
$$;

-- Minutos desde que sale del origen hasta una parada, PARA ESA SALIDA. Fuente: "Horario de paso por salida" del panel
-- (route.passes[salida][parada] = "HH:MM", o "no" si el coche no entra en esa parada) y, si falta, los minutos generales.
-- Devuelve -1 si el coche de esa salida no entra en la parada, y null si todavía no hay horario cargado.
create or replace function public.stop_offset(p_route jsonb, p_time text, p_stop text, p_idx int) returns int language plpgsql immutable as
$$
declare v text; d int; m text;
begin
  if p_idx = 0 then return 0; end if;
  v := p_route -> 'passes' -> p_time ->> p_stop;
  if v is not null then
    if lower(btrim(v)) in ('', 'no', 'x', 'no entra') then return -1; end if;
    if btrim(v) ~ '^\d{1,2}:\d{2}$' then
      d := split_part(btrim(v), ':', 1)::int * 60 + split_part(btrim(v), ':', 2)::int - (split_part(p_time, ':', 1)::int * 60 + split_part(p_time, ':', 2)::int);
      if d < 0 then d := d + 1440; end if;
      return d;
    end if;
  end if;
  m := p_route -> 'minutes' ->> p_stop;
  if m ~ '^\d+$' then return m::int; end if;
  return null;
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

-- Venta con QR de Mercado Pago: cuando el pago entra (lo confirma el aviso de Mercado Pago), se emiten los boletos.
create or replace function public.bol_issue(p_code text) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); v_rows int; v_conf int; v_tickets jsonb := '[]'::jsonb; r reservations; t tickets; v_bol text;
begin
  select count(*), count(*) filter (where status = 'confirmada'), min(boleteria) into v_rows, v_conf, v_bol from reservations where code = p_code and source = 'boleteria';
  if v_rows = 0 then raise exception 'DATOS:No existe esa venta.'; end if;
  if not (v_me ->> 'admin')::boolean and v_bol <> v_me ->> 'boleteria' then raise exception 'PERMISO:Esa venta es de otra boletería.'; end if;
  if exists (select 1 from reservations where code = p_code and status = 'pendiente') then
    return jsonb_build_object('state', case when exists (select 1 from reservations where code = p_code and status = 'pendiente' and hold_expires_at < now()) then 'vencida' else 'pendiente' end, 'tickets', '[]'::jsonb);
  end if;
  if v_conf = 0 then return jsonb_build_object('state', 'cancelada', 'tickets', '[]'::jsonb); end if;
  update payments set boleteria = v_bol where code = p_code and boleteria is null;  -- el cobro del QR va a la caja de la boletería que vendió
  for r in select * from reservations where code = p_code and status = 'confirmada' order by seat loop
    t := public.ticket_issue(r.id, r.fare, 'mercadopago', r.boleteria);
    v_tickets := v_tickets || public.ticket_json(t);
  end loop;
  return jsonb_build_object('state', 'pagada', 'tickets', v_tickets);
end;
$$;

-- El pasajero no pagó el QR: se libera el asiento en el momento.
create or replace function public.bol_cancel_pending(p_code text) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); v_n int;
begin
  update reservations set status = 'cancelada', released_at = now()
   where code = p_code and source = 'boleteria' and status = 'pendiente' and ((v_me ->> 'admin')::boolean or boleteria = v_me ->> 'boleteria');
  get diagnostics v_n = row_count;
  return jsonb_build_object('released', v_n);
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

create or replace function public.bol_reprint(p_ticket text) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); t tickets;
begin
  update tickets set prints = prints + 1 where code = upper(btrim(p_ticket)) and ((v_me ->> 'admin')::boolean or boleteria = v_me ->> 'boleteria') returning * into t;
  if not found then raise exception 'DATOS:No existe ese boleto en tu boletería.'; end if;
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

-- 4) VERIFICACIÓN PÚBLICA DE UN BOLETO (el chofer o el inspector escanea el QR) --------------------
-- No muestra datos completos: iniciales del pasajero y los últimos 3 números del documento.
create or replace function public.ticket_verify(p_code text) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare t tickets; v_code text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9-]', '', 'g')); v_ok boolean;
begin
  if v_code !~ '^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$' then return jsonb_build_object('valid', false, 'reason', 'formato'); end if;
  select * into t from tickets where code = v_code;
  if not found then return jsonb_build_object('valid', false, 'reason', 'no_existe'); end if;
  v_ok := right(t.code, 4) = public.ticket_sig(replace(left(t.code, 9), '-', ''), public.ticket_payload(t));
  return jsonb_build_object(
    'valid', v_ok and t.voided_at is null, 'reason', case when not v_ok then 'firma' when t.voided_at is not null then 'anulado' else 'ok' end,
    'route', t.route_id, 'date', t.trip_date, 'time', t.trip_time, 'from', t.from_name, 'to', t.to_name, 'seat', t.seat,
    'initials', nullif((select string_agg(left(w, 1) || '.', ' ') from regexp_split_to_table(btrim(t.passenger_name), '\s+') w where w <> '' and t.passenger_name <> 'Pasajero'), ''),
    'doc', case when length(t.passenger_doc) >= 3 then '•••' || right(regexp_replace(t.passenger_doc, '\D', '', 'g'), 3) end,
    'boleteria', t.boleteria, 'issued_at', t.issued_at);
end;
$$;

-- 5) CUPOS PARA PLATAFORMAS EXTERNAS -------------------------------------------------------------------
-- La administración aparta asientos de una salida para una plataforma que vende afuera. Quedan ocupados en la web
-- y en todas las boleterías al instante. Se pueden devolver (liberar) cuando la plataforma no los vendió.
create or replace function public.quota_assign(p_route text, p_date date, p_time text, p_platform text, p_count int, p_seats text[] default null, p_note text default '')
returns jsonb language plpgsql security definer set search_path = public as
$$
declare
  v_data jsonb; v_route jsonb; v_stops jsonb; v_buses jsonb; v_bus jsonb; v_all text[]; v_try text[]; v_seat text;
  v_code text; v_got text[] := '{}'; v_plat text := left(btrim(coalesce(p_platform, '')), 60); v_want int;
begin
  if not public.is_admin() then raise exception 'PERMISO:Solo la administración asigna cupos.'; end if;
  if length(v_plat) < 2 then raise exception 'DATOS:Escribí el nombre de la plataforma.'; end if;
  select data into v_data from site_content where id = 'main';
  select r into v_route from jsonb_array_elements(coalesce(v_data -> 'routes', '[]'::jsonb)) r where r ->> 'id' = p_route limit 1;
  if v_route is null then raise exception 'DATOS:Ese servicio no existe.'; end if;
  if not (coalesce(v_route -> 'times', '[]'::jsonb) ? p_time) then raise exception 'DATOS:Ese horario no existe.'; end if;
  v_stops := jsonb_build_array(v_route ->> 'from') || coalesce(v_route -> 'stops', '[]'::jsonb);
  v_buses := coalesce(nullif(v_data -> 'buses', '[]'::jsonb), public.default_buses());
  select b into v_bus from jsonb_array_elements(v_buses) b where b ->> 'id' = coalesce(v_route ->> 'busId', (v_buses -> 0) ->> 'id') limit 1;
  if v_bus is null then v_bus := v_buses -> 0; end if;
  select coalesce(array_agg(s order by o desc), '{}') into v_all
    from (select s, row_number() over () as o from jsonb_array_elements(v_bus -> 'rows') row_, jsonb_array_elements_text(row_) s where s is not null and s <> '') x;
  -- asientos pedidos, o los primeros libres empezando por el fondo del coche
  v_try := coalesce(p_seats, v_all);
  v_want := case when p_seats is not null then cardinality(p_seats) else p_count end;
  if v_want is null or v_want < 1 or v_want > cardinality(v_all) then raise exception 'DATOS:Indicá cuántos asientos.'; end if;
  perform public.release_expired_holds();
  loop
    v_code := 'CX-' || upper(translate(substr(md5(random()::text || clock_timestamp()::text), 1, 6), '01oil', '23abc'));
    exit when not exists (select 1 from reservations where code = v_code);
  end loop;
  foreach v_seat in array v_try loop
    exit when cardinality(v_got) >= v_want;
    if not (v_seat = any (v_all)) then raise exception 'DATOS:El asiento % no existe en este coche.', v_seat; end if;
    begin
      insert into reservations (code, route_id, trip_date, trip_time, from_idx, to_idx, from_name, to_name, seat, passenger_name, fare, status, source, boleteria, sold_by, note)
      values (v_code, p_route, p_date, p_time, 0, jsonb_array_length(v_stops) - 1, v_stops ->> 0, v_stops ->> (jsonb_array_length(v_stops) - 1), v_seat,
              'Cupo ' || v_plat, null, 'confirmada', 'externo', v_plat, auth.uid(), left(coalesce(p_note, ''), 200));
      v_got := v_got || v_seat;
    exception when exclusion_violation then
      if p_seats is not null then raise exception 'SEAT_TAKEN:%', v_seat; end if;  -- con asientos elegidos, todos o ninguno
    end;
  end loop;
  if cardinality(v_got) < v_want then raise exception 'SIN_LUGAR:Solo hay % asientos libres en esa salida.', cardinality(v_got); end if;
  return jsonb_build_object('code', v_code, 'platform', v_plat, 'seats', to_jsonb(v_got));
end;
$$;

-- Devolver asientos de un cupo (todos o algunos): vuelven a estar a la venta en todos lados.
create or replace function public.quota_release(p_code text, p_seats text[] default null) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_n int;
begin
  if not public.is_admin() then raise exception 'PERMISO:Solo la administración libera cupos.'; end if;
  update reservations set status = 'cancelada'
   where code = p_code and source = 'externo' and status <> 'cancelada' and (p_seats is null or seat = any (p_seats));
  get diagnostics v_n = row_count;
  return jsonb_build_object('released', v_n);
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

-- 6) PERMISOS ------------------------------------------------------------------------------------------
revoke all on function public.bol_seller(text), public.bol_me(), public.bol_sell(text, date, text, int, int, text[], jsonb, numeric, text, text, text),
  public.bol_issue(text), public.bol_cancel_pending(text), public.bol_void(text, text), public.bol_reprint(text), public.bol_day(date, text),
  public.quota_assign(text, date, text, text, int, text[], text), public.quota_release(text, text[]) from public, anon;
grant execute on function public.bol_me(), public.bol_sell(text, date, text, int, int, text[], jsonb, numeric, text, text, text),
  public.bol_issue(text), public.bol_cancel_pending(text), public.bol_void(text, text), public.bol_reprint(text), public.bol_day(date, text),
  public.quota_assign(text, date, text, text, int, text[], text), public.quota_release(text, text[]) to authenticated;
grant execute on function public.ticket_verify(text) to anon, authenticated;
revoke all on function public.guard_manifest(text, date, text), public.guard_board(uuid, boolean), public.guard_check(text, text, date, text),
  public.notice_post(text, date, text, text, int, text, text, double precision, double precision, int), public.notice_resolve(uuid), public.notice_list(int) from public, anon;
grant execute on function public.guard_manifest(text, date, text), public.guard_board(uuid, boolean), public.guard_check(text, text, date, text),
  public.notice_post(text, date, text, text, int, text, text, double precision, double precision, int), public.notice_resolve(uuid), public.notice_list(int) to authenticated;
revoke all on function public.public_notices() from public;
grant execute on function public.public_notices() to anon, authenticated;
grant select on public.staff to authenticated;
grant select on public.tickets to authenticated;
grant insert, update, delete on public.staff to authenticated;

-- 7) ENDURECIMIENTO ---------------------------------------------------------------------------------------
-- Supabase le da por defecto permisos de tabla a quien no inició sesión; lo único que protegía estas tablas eran las reglas
-- por fila (que devuelven vacío). Se le quitan igual: sin usuario, no se toca nada de lo que tenga datos personales o plata.
-- La web pública no las usa directo: va por funciones (reservar, ver asientos ocupados, verificar un boleto) y por el contenido.
revoke all on public.trip_notices from anon;
revoke all on public.staff, public.tickets, public.reservations, public.payments, public.expenses, public.closed_trips, public.admins, public.site_content_history from anon;
do $$
begin
  if to_regclass('public.payment_orders') is not null then revoke all on public.payment_orders, public.payment_events from anon; end if;
end
$$;
