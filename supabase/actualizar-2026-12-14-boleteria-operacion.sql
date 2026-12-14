-- =====================================================================================
--  PANAMERICANO · ACTUALIZACIÓN 2026-12-14: operación diaria de la boletería
--  Va DESPUÉS de actualizar-2026-12-13-usuarios-y-permisos.sql y actualizar-2026-12-13b-auditoria.sql.
--  Pegar TODO este archivo en: Supabase > SQL Editor > New query > Run. Se puede volver a ejecutar.
--  Especificación: docs/BOLETERIA-OPERACION.md (handoff «Panamericano | Handoff de implementación para Claude Code»).
--
--  Qué agrega (cada bloque se explica en su sección):
--    1) Venta e impresión separadas: la venta se guarda y cobra antes de imprimir; la impresión queda registrada
--       aparte (pedido de impresión ≠ papel impreso) y se reimprime desde el historial con el mismo número.
--    2) Ventanillas: cada operador trabaja en las ventanillas que le asigna la administración, una a la vez.
--    3) Cajas por usuario y turno: apertura con fondo, cierre con efectivo contado y diferencia. Sin caja abierta no se vende.
--    4) Bloqueo de asientos sin venderlos (estado «bloqueado», sin boleto, sin cobro, sin tocar la caja).
--    5) Descuentos de 2 a 5 pasajes con autorización de un administrador y código de un solo uso (se guarda solo la huella).
--    6) Servicios directos: solo se vende de terminal a terminal en salidas marcadas como directas; salidas retiradas;
--       paradas ANTES del origen (Perico) con su fecha real, compartiendo el mismo viaje e inventario.
--    7) Catálogo de coches con mapa real (pisos, ventanilla/pasillo) y asignación de coche por salida, con conflictos.
--    8) Contingencia sin internet: equipos, cupos exclusivos por equipo y salida, sincronización sin duplicar.
--
--  Lo que NO hace: no borra ni cambia reservas, boletos, cobros, horarios ni permisos existentes. No carga horarios,
--  coches ni cupos: esos datos los aprueba la empresa (ver supabase/cotejo-2026-12-14-horarios-directos.sql).
--  Las reglas nuevas que cambian la oferta (solo directos, coche obligatorio, venta sin internet) quedan APAGADAS
--  hasta que se prendan en el contenido de la web (booking.directOnly, booking.requireCoach, booking.offlineEnabled).
--  Volver atrás: supabase/revertir-2026-12-14-boleteria-operacion.sql.
-- =====================================================================================

-- 0) PERMISOS NUEVOS ----------------------------------------------------------------------------------
insert into public.acc_permissions (key, app, area, label, help, requires, sort) values
  ('boleteria.descuentos', 'erp', 'Boletería', 'Autorizar descuentos', 'Aprueba o rechaza los descuentos de 2 a 5 pasajes que piden las ventanillas, genera el código de un solo uso y lo revoca.', '{boleteria.ventas}', 33),
  ('boleteria.contingencia', 'erp', 'Boletería', 'Preparar la venta sin internet', 'Registra los equipos de las ventanillas, les aparta asientos exclusivos para un corte de internet y resuelve los cupos sin conciliar.', '{boleteria.ventas}', 34),
  ('servicios.coches', 'erp', 'Servicios', 'Cargar el catálogo de coches', 'Carga y valida el mapa real de asientos de cada coche (pisos, numeración, ventanilla y pasillo) según la planilla de la empresa.', '{}', 45),
  ('servicios.diagrama', 'erp', 'Servicios', 'Cargar la diagramación', 'Asigna a cada salida el coche, el chofer y el guarda que informa el diagramador, y resuelve los conflictos de un cambio de coche.', '{reservas.ver}', 46)
on conflict (key) do update set app = excluded.app, area = excluded.area, label = excluded.label, help = excluded.help, requires = excluded.requires, sort = excluded.sort;
insert into public.acc_role_permissions (role_id, perm)
select 'administracion', p from unnest(array['boleteria.descuentos', 'boleteria.contingencia', 'servicios.coches', 'servicios.diagrama']) p
 where exists (select 1 from public.acc_roles where id = 'administracion')
on conflict do nothing;

-- 1) COLUMNAS NUEVAS EN LO QUE YA EXISTE (solo se agregan; nada se borra) -------------------------------
-- canales: 'bloqueo' (asiento bloqueado en boletería) y 'contingencia' (asiento apartado para vender sin internet)
alter table public.reservations drop constraint if exists reservations_source_check;
alter table public.reservations add constraint reservations_source_check check (source in ('web', 'admin', 'boleteria', 'externo', 'bloqueo', 'contingencia'));
-- paradas ANTES del origen del servicio (Perico antes de San Salvador de Jujuy): índices negativos (-1 = la anterior al origen).
-- Así el viaje sigue siendo uno solo (mismo servicio, fecha y hora) y los tramos que se cruzan no se pueden vender dos veces.
alter table public.reservations drop constraint if exists reservations_tramo;
alter table public.reservations add constraint reservations_tramo check (from_idx >= -9 and from_idx < to_idx);
alter table public.reservations add column if not exists window_id uuid;
alter table public.reservations add column if not exists cash_session_id uuid;
alter table public.payments add column if not exists window_id uuid;
alter table public.payments add column if not exists cash_session_id uuid;
alter table public.tickets add column if not exists window_id uuid;
alter table public.tickets add column if not exists cash_session_id uuid;
alter table public.tickets add column if not exists discount numeric(12, 2) not null default 0;   -- descuento autorizado en este asiento
alter table public.tickets add column if not exists local_ref text;                                 -- número del boleto emitido sin internet
create index if not exists tickets_ventanilla_idx on public.tickets (window_id, issued_at);
create index if not exists tickets_caja_idx on public.tickets (cash_session_id);
create index if not exists payments_caja_idx on public.payments (cash_session_id);
create index if not exists reservations_caja_idx on public.reservations (cash_session_id) where cash_session_id is not null;

-- 2) SALIDAS: rutas, paradas antes del origen, directos y retiradas ----------------------------------------
-- Todo sale del contenido de la web (site_content 'main' → routes), que se edita en el panel:
--   route.pre        = ["Perico"]                 paradas ANTES del origen (de la más lejana a la más cercana)
--   route.passes     = {"00:15": {"Perico": "23:15", ...}}   hora de paso de cada salida (antes del origen = día anterior si hace falta)
--   route.direct     = ["00:15", "02:15", ...]    salidas que son servicio directo (terminal a terminal)
--   route.retired    = ["10:45", ...]              salidas retiradas de la oferta (siguen en route.times para el historial)
--   route.pairFares  = {"Perico": {"La Quiaca": 30000}, "Tilcara": {"Humahuaca": 4500}, ...}
--                      tarifa de cada tramo (subida → bajada), tal como la publica la empresa. Manda sobre route.fares
--                      (precio acumulado desde el origen, el formato de siempre) y es la única tarifa posible desde
--                      una parada anterior al origen.
--   booking.directOnly = true                     solo se venden salidas directas y solo los tramos que tienen tarifa
--                      en route.pairFares (la planilla de la empresa); un servicio sin pairFares, solo de terminal
--                      de origen a terminal de destino
create or replace function public.bol_route(p_route text) returns jsonb language sql stable security definer set search_path = public as
$$ select r from site_content c, jsonb_array_elements(coalesce(c.data -> 'routes', '[]'::jsonb)) r where c.id = 'main' and r ->> 'id' = p_route limit 1; $$;

create or replace function public.bol_cfg() returns jsonb language sql stable security definer set search_path = public as
$$ select coalesce((select data -> 'booking' from site_content where id = 'main'), '{}'::jsonb); $$;

-- nombre de la parada idx (0 = origen, 1.. = paradas, -1.. = paradas anteriores al origen)
create or replace function public.bol_place(p_route jsonb, p_idx int) returns text language sql immutable as
$$
  select case
    when p_idx >= 0 then (jsonb_build_array(p_route ->> 'from') || coalesce(p_route -> 'stops', '[]'::jsonb)) ->> p_idx
    else coalesce(p_route -> 'pre', '[]'::jsonb) ->> (jsonb_array_length(coalesce(p_route -> 'pre', '[]'::jsonb)) + p_idx)
  end;
$$;
create or replace function public.bol_last_idx(p_route jsonb) returns int language sql immutable as
$$ select jsonb_array_length(coalesce(p_route -> 'stops', '[]'::jsonb)); $$;
create or replace function public.bol_pre_count(p_route jsonb) returns int language sql immutable as
$$ select jsonb_array_length(coalesce(p_route -> 'pre', '[]'::jsonb)); $$;

-- Minutos desde la salida del origen hasta la parada idx, para esa salida. Para paradas anteriores al origen da un número
-- negativo (Perico 23:15 para la salida de las 00:15 = -60) y null si el coche de esa salida no viene de ahí.
-- Para el resto es igual a stop_offset (-1 = no entra, null = sin horario cargado).
create or replace function public.bol_offset(p_route jsonb, p_time text, p_idx int) returns int language plpgsql immutable as
$$
declare v text; d int;
begin
  if p_idx >= 0 then return public.stop_offset(p_route, p_time, public.bol_place(p_route, p_idx), p_idx); end if;
  v := btrim(coalesce(p_route -> 'passes' -> p_time ->> public.bol_place(p_route, p_idx), ''));
  if v !~ '^\d{1,2}:\d{2}$' then return null; end if;
  d := split_part(v, ':', 1)::int * 60 + split_part(v, ':', 2)::int - (split_part(p_time, ':', 1)::int * 60 + split_part(p_time, ':', 2)::int);
  if d > 0 then d := d - 1440; end if;   -- pasa antes de la salida del origen: si la hora es mayor, es del día anterior
  return d;
end;
$$;

-- ¿Se puede vender ese tramo de esa salida en esta etapa? Devuelve null si sí, o el motivo ("CODIGO:mensaje").
-- p_channel: 'boleteria' o 'web'. El guarda (a bordo) no pasa por acá.
create or replace function public.bol_offer_error(p_route jsonb, p_time text, p_from int, p_to int, p_channel text default 'boleteria') returns text language plpgsql stable security definer set search_path = public as
$$
declare v_last int := public.bol_last_idx(p_route); v_npre int := public.bol_pre_count(p_route); v_direct boolean := coalesce((public.bol_cfg() ->> 'directOnly')::boolean, false);
begin
  if p_route is null then return 'DATOS:Ese servicio no existe.'; end if;
  if not (coalesce(p_route -> 'times', '[]'::jsonb) ? p_time) then return 'DATOS:Ese horario no existe.'; end if;
  if coalesce(p_route -> 'retired', '[]'::jsonb) ? p_time then return 'NO_DISPONIBLE:La salida de las ' || p_time || ' fue retirada de la oferta.'; end if;
  if p_from is null or p_to is null or p_from >= p_to or p_to > v_last or p_from < -v_npre or (p_from < 0 and p_channel <> 'boleteria') then
    return 'DATOS:El tramo elegido no es válido.';
  end if;
  if p_from < 0 and public.bol_offset(p_route, p_time, p_from) is null then
    return 'DATOS:El coche de las ' || p_time || ' no sale de ' || public.bol_place(p_route, p_from) || '.';
  end if;
  if v_direct then
    if not (coalesce(p_route -> 'direct', '[]'::jsonb) ? p_time) then return 'NO_DISPONIBLE:Por ahora solo se venden servicios directos y el de las ' || p_time || ' no lo es.'; end if;
    if jsonb_typeof(p_route -> 'pairFares') = 'object' and p_route -> 'pairFares' <> '{}'::jsonb then
      -- la planilla de la empresa dice qué tramos se venden: los que tienen tarifa
      if coalesce((p_route -> 'pairFares' -> public.bol_place(p_route, p_from) ->> public.bol_place(p_route, p_to))::numeric, 0) <= 0 then
        return 'NO_DISPONIBLE:Por ahora solo se venden los tramos de la planilla de servicios directos y ' || public.bol_place(p_route, p_from)
               || ' → ' || public.bol_place(p_route, p_to) || ' no está.';
      end if;
    elsif p_from > 0 or p_to <> v_last then
      return 'NO_DISPONIBLE:Por ahora solo se venden pasajes de terminal a terminal, sin tramos intermedios.';
    end if;
  end if;
  return null;
end;
$$;

-- 3) CATÁLOGO DE COCHES Y DIAGRAMACIÓN ------------------------------------------------------------------
-- Cada número de coche tiene su mapa real (según la planilla de coches de la empresa). Formato de layout:
--   {"floors": [{"name": "Planta baja", "rows": [[{"s": "1", "pos": "ventanilla"}, {"s": "2", "pos": "pasillo"}, null, ...], ...]}]}
-- null = pasillo o lugar sin asiento. Un coche de un piso tiene un solo floor y su name puede quedar vacío.
create table if not exists public.coaches (
  id           uuid primary key default gen_random_uuid(),
  number       text not null unique check (number ~ '^[A-Za-z0-9 ._-]{1,20}$'),
  floors       int not null check (floors in (1, 2)),
  layout       jsonb not null,
  capacity     int not null default 0,
  validated    boolean not null default false,       -- solo un coche validado se usa para vender
  validated_by uuid,
  validated_at timestamptz,
  source       text not null default '',              -- de dónde sale el mapa (por ejemplo: «planilla de coches recibida el …»)
  note         text not null default '',
  active       boolean not null default true,
  created_at   timestamptz not null default now(),
  created_by   uuid default auth.uid(),
  updated_at   timestamptz not null default now(),
  updated_by   uuid
);
alter table public.coaches enable row level security;
revoke all on public.coaches from anon, authenticated;

-- Asignación de coche, chofer y guarda a cada salida (lo informa el diagramador). La salida se identifica por servicio
-- (recorrido y sentido), fecha y hora del origen: es la misma identidad que usan las reservas y los boletos.
-- Un cambio no borra la asignación anterior: la marca reemplazada (queda el historial completo).
create table if not exists public.trip_assignments (
  id            uuid primary key default gen_random_uuid(),
  route_id      text not null,
  trip_date     date not null,
  trip_time     text not null,
  coach_id      uuid references public.coaches(id) on delete restrict,
  coach_number  text not null default '',
  driver_name   text not null default '',
  guard_name    text not null default '',
  message       text not null default '',              -- lo que mandó el diagramador (copiado tal cual)
  loaded_by     uuid,
  loaded_at     timestamptz not null default now(),
  replaced_at   timestamptz,
  replaced_by   uuid,
  conflicts     jsonb not null default '[]'::jsonb,    -- asientos vendidos/bloqueados que no existen en el coche nuevo
  conflicts_resolved_at timestamptz,
  conflicts_resolved_by uuid,
  conflicts_note text not null default ''
);
create unique index if not exists trip_assignments_vigente_uni on public.trip_assignments (route_id, trip_date, trip_time) where replaced_at is null;
create index if not exists trip_assignments_fecha_idx on public.trip_assignments (trip_date);
alter table public.trip_assignments enable row level security;
revoke all on public.trip_assignments from anon, authenticated;

-- asientos de un layout: (asiento, piso, posición, fila, orden). Valida el formato.
create or replace function public.coach_seats(p_layout jsonb) returns table (seat text, floor text, pos text, row_n int, ord int) language sql immutable as
$$
  select x ->> 's', coalesce(f ->> 'name', ''), coalesce(x ->> 'pos', ''), r.n::int, (f.fn * 100000 + r.n * 100 + c.n)::int
    from jsonb_array_elements(coalesce(p_layout -> 'floors', '[]'::jsonb)) with ordinality f(f, fn),
         jsonb_array_elements(coalesce(f -> 'rows', '[]'::jsonb)) with ordinality r(rw, n),
         jsonb_array_elements(r.rw) with ordinality c(x, n)
   where jsonb_typeof(x) = 'object';
$$;

create or replace function public.coach_check(p_floors int, p_layout jsonb) returns int language plpgsql immutable as
$$
declare v_n int; v_bad text; v_nf int := jsonb_array_length(coalesce(p_layout -> 'floors', '[]'::jsonb));
begin
  if p_floors not in (1, 2) then raise exception 'DATOS:El coche es de 1 o 2 pisos.'; end if;
  if v_nf <> p_floors then raise exception 'DATOS:El mapa tiene % piso(s) y el coche dice %.', v_nf, p_floors; end if;
  if p_floors = 2 and exists (select 1 from jsonb_array_elements(p_layout -> 'floors') f where btrim(coalesce(f ->> 'name', '')) = '') then
    raise exception 'DATOS:En un coche de dos pisos cada piso lleva su nombre (por ejemplo: Planta alta y Planta baja).';
  end if;
  select count(*) into v_n from public.coach_seats(p_layout);
  if v_n < 1 then raise exception 'DATOS:El mapa no tiene asientos.'; end if;
  select seat into v_bad from public.coach_seats(p_layout) where seat is null or seat !~ '^[A-Za-z0-9-]{1,6}$' limit 1;
  if found then raise exception 'DATOS:Hay un asiento sin número válido.'; end if;
  select seat into v_bad from public.coach_seats(p_layout) group by seat having count(*) > 1 limit 1;
  if found then raise exception 'DATOS:El asiento % está repetido en el mapa.', v_bad; end if;
  select seat into v_bad from public.coach_seats(p_layout) where pos not in ('ventanilla', 'pasillo') limit 1;
  if found then raise exception 'DATOS:Falta indicar si el asiento % es ventanilla o pasillo.', v_bad; end if;
  return v_n;
end;
$$;

-- Mapa de asientos de una salida. status:
--   'asignado'  : tiene coche asignado con mapa validado → se vende con ese mapa;
--   'pendiente' : tiene asignación pero el coche no existe o no está validado, o la empresa exige coche (booking.requireCoach)
--                 y todavía no hay asignación → NO se ofrecen asientos;
--   'provisorio': sin asignación y sin exigir coche → se usa el plano del servicio que ya estaba en el panel (como hasta hoy).
create or replace function public.bol_seatmap(p_route text, p_date date, p_time text) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare a trip_assignments; c coaches; v_data jsonb; v_route jsonb; v_buses jsonb; v_bus jsonb; v_rows jsonb;
begin
  select * into a from trip_assignments where route_id = p_route and trip_date = p_date and trip_time = p_time and replaced_at is null;
  if found then
    if a.coach_id is not null then select * into c from coaches where id = a.coach_id; end if;
    if c.id is null or not c.validated or not c.active then
      return jsonb_build_object('status', 'pendiente', 'coach', nullif(a.coach_number, ''), 'reason',
        case when a.coach_id is null then 'Falta el número de coche de esta salida.' else 'El coche ' || a.coach_number || ' no tiene el mapa validado.' end,
        'seats', '[]'::jsonb, 'floors', '[]'::jsonb);
    end if;
    return jsonb_build_object('status', 'asignado', 'coach', c.number, 'capacity', c.capacity, 'floors_n', c.floors,
      'floors', (select jsonb_agg(jsonb_build_object('name', coalesce(f ->> 'name', ''),
                   'rows', (select jsonb_agg((select jsonb_agg(case when jsonb_typeof(x) = 'object' then x ->> 's' end order by xn) from jsonb_array_elements(rw) with ordinality q(x, xn)) order by rn)
                              from jsonb_array_elements(f -> 'rows') with ordinality r(rw, rn))) order by fn)
                   from jsonb_array_elements(c.layout -> 'floors') with ordinality f(f, fn)),
      'seats', (select jsonb_agg(s.seat order by s.ord) from public.coach_seats(c.layout) s),
      'pos', (select jsonb_object_agg(s.seat, s.pos) from public.coach_seats(c.layout) s),
      'floor', (select jsonb_object_agg(s.seat, s.floor) from public.coach_seats(c.layout) s));
  end if;
  if coalesce((public.bol_cfg() ->> 'requireCoach')::boolean, false) then
    return jsonb_build_object('status', 'pendiente', 'coach', null, 'reason', 'Esta salida todavía no tiene coche asignado.', 'seats', '[]'::jsonb, 'floors', '[]'::jsonb);
  end if;
  select data into v_data from site_content where id = 'main';
  v_route := public.bol_route(p_route);
  v_buses := coalesce(nullif(v_data -> 'buses', '[]'::jsonb), public.default_buses());
  select b into v_bus from jsonb_array_elements(v_buses) b where b ->> 'id' = coalesce(v_route ->> 'busId', (v_buses -> 0) ->> 'id') limit 1;
  if v_bus is null then v_bus := v_buses -> 0; end if;
  v_rows := coalesce(v_bus -> 'rows', '[]'::jsonb);
  return jsonb_build_object('status', 'provisorio', 'coach', null, 'name', v_bus ->> 'name',
    'reason', 'Salida sin coche asignado: se usa el plano general del servicio.',
    'floors', jsonb_build_array(jsonb_build_object('name', '', 'rows', v_rows)),
    'seats', coalesce((select jsonb_agg(s) from jsonb_array_elements(v_rows) r, jsonb_array_elements_text(r) s where s is not null and s <> ''), '[]'::jsonb));
end;
$$;

create or replace function public.bol_valid_seats(p_route text, p_date date, p_time text) returns text[] language sql stable security definer set search_path = public as
$$ select coalesce(array_agg(x), '{}') from jsonb_array_elements_text(public.bol_seatmap(p_route, p_date, p_time) -> 'seats') x; $$;

-- Lanza el error de mapa pendiente o de asiento inexistente.
create or replace function public.bol_check_seats(p_route text, p_date date, p_time text, p_seats text[]) returns void language plpgsql stable security definer set search_path = public as
$$
declare m jsonb := public.bol_seatmap(p_route, p_date, p_time); v_seat text;
begin
  if m ->> 'status' = 'pendiente' then raise exception 'COCHE:%', (m ->> 'reason') || ' No se venden ni bloquean asientos hasta que la asignación esté completa.'; end if;
  if p_seats is null or cardinality(p_seats) < 1 then raise exception 'DATOS:Elegí al menos un asiento.'; end if;
  if (select count(distinct x) from unnest(p_seats) x) <> cardinality(p_seats) then raise exception 'DATOS:Hay un asiento repetido.'; end if;
  foreach v_seat in array p_seats loop
    if not (m -> 'seats' ? v_seat) then raise exception 'DATOS:El asiento % no existe en este coche.', v_seat; end if;
  end loop;
end;
$$;

-- 4) VENTANILLAS --------------------------------------------------------------------------------------
-- Una ventanilla es un puesto de venta de una boletería (la parada donde suben los pasajeros). La administración
-- asigna a cada operador las ventanillas donde puede trabajar; trabaja en una sola a la vez (la de su caja abierta).
create table if not exists public.bol_windows (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique check (length(btrim(name)) between 2 and 60),
  boleteria  text not null check (length(btrim(boleteria)) between 2 and 60),
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid()
);
create table if not exists public.bol_window_users (
  window_id   uuid not null references public.bol_windows(id) on delete restrict,
  user_id     uuid not null references auth.users(id) on delete restrict,
  assigned_at timestamptz not null default now(),
  assigned_by uuid,
  primary key (window_id, user_id)
);
alter table public.bol_windows enable row level security;
alter table public.bol_window_users enable row level security;
revoke all on public.bol_windows, public.bol_window_users from anon, authenticated;

-- 5) CAJAS POR USUARIO Y TURNO --------------------------------------------------------------------------
create table if not exists public.bol_cash_sessions (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users(id) on delete restrict,
  window_id     uuid not null references public.bol_windows(id) on delete restrict,
  boleteria     text not null,
  opened_at     timestamptz not null default now(),
  opening_float numeric(12, 2) not null default 0 check (opening_float >= 0),
  closed_at     timestamptz,
  closed_by     uuid,
  counted_cash  numeric(12, 2) check (counted_cash >= 0),
  expected_cash numeric(12, 2),
  difference    numeric(12, 2),
  close_note    text not null default '',
  summary       jsonb                                  -- foto del cierre: ventas, descuentos, medios de pago
);
create unique index if not exists bol_cash_una_abierta_uni on public.bol_cash_sessions (user_id) where closed_at is null;
create index if not exists bol_cash_fecha_idx on public.bol_cash_sessions (opened_at);
alter table public.bol_cash_sessions enable row level security;
revoke all on public.bol_cash_sessions from anon, authenticated;

-- 6) IMPRESIÓN ----------------------------------------------------------------------------------------
-- Cada vez que la pantalla abre el diálogo de impresión queda un 'pedido'. Abrir el diálogo NO prueba que el papel salió:
-- el boleto figura como impreso solo cuando el operador confirma 'salio'. 'no_salio' lo deja pendiente para reimprimir.
create table if not exists public.ticket_prints (
  id        uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.tickets(id) on delete restrict,
  at        timestamptz not null default now(),
  by        uuid,
  window_id uuid,
  kind      text not null check (kind in ('pedido', 'salio', 'no_salio')),
  reprint   boolean not null default false,
  device    text not null default ''
);
create index if not exists ticket_prints_ticket_idx on public.ticket_prints (ticket_id, at);
alter table public.ticket_prints enable row level security;
revoke all on public.ticket_prints from anon, authenticated;

-- 7) BLOQUEOS -----------------------------------------------------------------------------------------
-- El asiento bloqueado ocupa su tramo como cualquier venta (la misma regla de la base impide venderlo o bloquearlo dos veces),
-- pero es una reserva de canal 'bloqueo' sin pasajero, sin tarifa, sin boleto y sin cobro.
create table if not exists public.bol_seat_blocks (
  id             uuid primary key default gen_random_uuid(),
  reservation_id uuid not null unique references public.reservations(id) on delete restrict,
  route_id       text not null,
  trip_date      date not null,
  trip_time      text not null,
  from_idx       int not null,
  to_idx         int not null,
  seat           text not null,
  window_id      uuid,
  boleteria      text not null,
  cash_session_id uuid,
  reason         text not null default '',
  blocked_by     uuid not null,
  blocked_at     timestamptz not null default now(),
  released_by    uuid,
  released_at    timestamptz,
  release_note   text not null default ''
);
create index if not exists bol_seat_blocks_viaje_idx on public.bol_seat_blocks (route_id, trip_date, trip_time);
alter table public.bol_seat_blocks enable row level security;
revoke all on public.bol_seat_blocks from anon, authenticated;

-- 8) DESCUENTOS CON AUTORIZACIÓN --------------------------------------------------------------------------
create table if not exists public.bol_discount_requests (
  id              uuid primary key default gen_random_uuid(),
  ref             text not null unique,                 -- referencia visible (DS-XXXXXX); el código nunca se muestra en el historial
  window_id       uuid not null references public.bol_windows(id) on delete restrict,
  boleteria       text not null,
  requested_by    uuid not null,
  cash_session_id uuid not null references public.bol_cash_sessions(id) on delete restrict,
  route_id        text not null,
  trip_date       date not null,
  trip_time       text not null,
  from_idx        int not null,
  to_idx          int not null,
  seats           text[] not null,
  pax             int not null check (pax between 2 and 5),
  reason          text not null check (length(btrim(reason)) between 3 and 300),
  original_total  numeric(12, 2) not null check (original_total > 0),
  status          text not null default 'pendiente' check (status in ('pendiente', 'aprobada', 'rechazada', 'usada', 'vencida', 'revocada', 'cancelada')),
  decided_by      uuid,
  decided_at      timestamptz,
  decision_note   text not null default '',
  kind            text check (kind in ('monto', 'porcentaje')),
  value           numeric(12, 2),
  discount_amount numeric(12, 2),
  expires_at      timestamptz,
  used_at         timestamptz,
  used_by         uuid,
  used_sale_code  text,
  created_at      timestamptz not null default now()
);
create index if not exists bol_discount_req_estado_idx on public.bol_discount_requests (status, created_at);
create table if not exists public.bol_discount_codes (
  id              uuid primary key default gen_random_uuid(),
  request_id      uuid not null references public.bol_discount_requests(id) on delete restrict,
  code_hash       text not null,
  status          text not null default 'activa' check (status in ('activa', 'desbloqueada', 'usada', 'vencida', 'revocada', 'reemplazada')),
  issued_by       uuid not null,
  issued_at       timestamptz not null default now(),
  expires_at      timestamptz not null,
  unlocked_by     uuid,
  unlocked_at     timestamptz,
  unlocked_session uuid,
  used_at         timestamptz,
  used_by         uuid
);
-- la huella es única para SIEMPRE (también la de códigos usados, vencidos o revocados): un código nunca se repite
create unique index if not exists bol_discount_codes_huella_uni on public.bol_discount_codes (code_hash);
create unique index if not exists bol_discount_codes_vigente_uni on public.bol_discount_codes (request_id) where status in ('activa', 'desbloqueada');
create table if not exists public.bol_discount_events (
  id         bigint generated always as identity primary key,
  request_id uuid references public.bol_discount_requests(id) on delete restrict,
  at         timestamptz not null default clock_timestamp(),
  actor      uuid,
  action     text not null check (action in ('solicitud', 'aprobacion', 'rechazo', 'emision', 'reemplazo', 'intento_fallido', 'canje', 'uso', 'vencimiento', 'revocacion', 'cancelacion', 'reversion')),
  detail     jsonb not null default '{}'::jsonb
);
create index if not exists bol_discount_events_req_idx on public.bol_discount_events (request_id, at);
create index if not exists bol_discount_events_fallas_idx on public.bol_discount_events (actor, at) where action = 'intento_fallido';
create table if not exists public.bol_sale_discounts (
  id              uuid primary key default gen_random_uuid(),
  sale_code       text not null unique,
  request_id      uuid not null unique references public.bol_discount_requests(id) on delete restrict,
  code_id         uuid not null references public.bol_discount_codes(id) on delete restrict,
  pax             int not null,
  original_total  numeric(12, 2) not null,
  discount_amount numeric(12, 2) not null,
  final_total     numeric(12, 2) not null,
  applied_by      uuid not null,
  window_id       uuid not null,
  boleteria       text not null,
  cash_session_id uuid not null,
  created_at      timestamptz not null default now(),
  reverted_at     timestamptz,
  reverted_by     uuid,
  revert_reason   text not null default ''
);
alter table public.bol_discount_requests enable row level security;
alter table public.bol_discount_codes enable row level security;
alter table public.bol_discount_events enable row level security;
alter table public.bol_sale_discounts enable row level security;
revoke all on public.bol_discount_requests, public.bol_discount_codes, public.bol_discount_events, public.bol_sale_discounts from anon, authenticated;

-- 9) CONTINGENCIA SIN INTERNET ----------------------------------------------------------------------------
create table if not exists public.bol_devices (
  id            uuid primary key,                       -- lo genera el navegador del equipo la primera vez
  window_id     uuid not null references public.bol_windows(id) on delete restrict,
  name          text not null check (length(btrim(name)) between 2 and 60),
  registered_by uuid not null,
  registered_at timestamptz not null default now(),
  last_seen_at  timestamptz,
  active        boolean not null default true
);
create table if not exists public.bol_offline_quotas (
  id              uuid primary key default gen_random_uuid(),
  code            text not null unique,                 -- código de las reservas que apartan los asientos (CN-XXXXXX)
  device_id       uuid not null references public.bol_devices(id) on delete restrict,
  window_id       uuid not null references public.bol_windows(id) on delete restrict,
  route_id        text not null,
  trip_date       date not null,
  trip_time       text not null,
  from_idx        int not null,
  to_idx          int not null,
  seats           text[] not null,
  status          text not null default 'activo' check (status in ('activo', 'conciliado', 'resuelto')),
  assigned_by     uuid not null,
  assigned_at     timestamptz not null default now(),
  reconciled_at   timestamptz,
  reconciled_by   uuid,
  released_seats  text[] not null default '{}',
  note            text not null default ''
);
create index if not exists bol_offline_quotas_equipo_idx on public.bol_offline_quotas (device_id, status);
create table if not exists public.bol_offline_sales (
  id              uuid primary key,                     -- lo genera el equipo al vender (único entre equipos)
  local_ref       text not null unique,                 -- número del boleto impreso sin internet
  device_id       uuid not null references public.bol_devices(id) on delete restrict,
  quota_id        uuid not null references public.bol_offline_quotas(id) on delete restrict,
  seller          uuid not null,
  cash_session_id uuid not null,
  seat            text not null,
  passenger_name  text not null default '',
  passenger_doc   text not null default '',
  method          text not null,
  price           numeric(12, 2),
  sold_at         timestamptz not null,
  received_at     timestamptz not null default now(),
  received_by     uuid,
  status          text not null check (status in ('registrada', 'revision')),
  reason          text not null default '',
  sale_code       text,
  ticket_code     text,
  resolved_at     timestamptz,
  resolved_by     uuid,
  resolution      text not null default ''
);
alter table public.bol_devices enable row level security;
alter table public.bol_offline_quotas enable row level security;
alter table public.bol_offline_sales enable row level security;
revoke all on public.bol_devices, public.bol_offline_quotas, public.bol_offline_sales from anon, authenticated;

-- =====================================================================================================
--  FUNCIONES
-- =====================================================================================================

-- código legible al azar con prefijo (PB-XXXXXX), sin letras que se confunden. Único en la tabla que corresponda.
create or replace function public.bol_short_code(p_prefix text) returns text language plpgsql volatile as
$$
declare v text;
begin
  loop
    v := p_prefix || '-' || public.ticket_alpha(replace(gen_random_uuid()::text, '-', ''), 6);
    exit when not exists (select 1 from reservations where code = v) and not exists (select 1 from bol_discount_requests where ref = v)
          and not exists (select 1 from bol_offline_quotas where code = v);
  end loop;
  return v;
end;
$$;

-- nombre de una persona para mostrar (usuarios y permisos, vendedor o email)
create or replace function public.bol_name(p_uid uuid) returns text language sql stable security definer set search_path = public as
$$ select case when p_uid is null then null else coalesce(nullif(public.acc_actor_name(p_uid), ''), 'Administración') end; $$;

-- ---------------------------------------------------------------------------------------------- contexto
-- Quién opera y desde dónde. Para vender, bloquear o pedir descuentos hace falta una caja abierta: la caja dice en qué
-- ventanilla trabaja la persona (una sola a la vez). En cada llamada se vuelve a comprobar que siga activa, que la ventanilla
-- siga activa y que siga asignada a ella: si la administración le quitó el acceso, no opera aunque tenga la sesión abierta.
-- El guarda (a bordo) no usa ventanillas ni esta caja: sigue con su caja de a bordo.
create or replace function public.bol_ctx(p_need_caja boolean default true, p_boleteria text default null) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(p_boleteria); s bol_cash_sessions; w bol_windows;
begin
  if (v_me ->> 'role') = 'guarda' then return v_me || jsonb_build_object('caja', null, 'window_id', null, 'window', null); end if;
  select * into s from bol_cash_sessions where user_id = auth.uid() and closed_at is null;
  if found then
    select * into w from bol_windows where id = s.window_id;
    if not w.active then raise exception 'PERMISO:La ventanilla % está desactivada. Cerrá tu caja y pedile otra ventanilla a la administración.', w.name; end if;
    if not (v_me ->> 'admin')::boolean and not exists (select 1 from bol_window_users where window_id = w.id and user_id = auth.uid()) then
      raise exception 'PERMISO:Ya no estás asignado a la ventanilla %. Cerrá tu caja y hablá con la administración.', w.name;
    end if;
    return v_me || jsonb_build_object('boleteria', w.boleteria, 'window_id', w.id, 'window', w.name, 'caja', s.id, 'caja_opened_at', s.opened_at);
  end if;
  if p_need_caja then raise exception 'CAJA:Primero abrí tu caja: sin caja abierta no se puede vender, bloquear ni pedir descuentos.'; end if;
  return v_me || jsonb_build_object('caja', null, 'window_id', null, 'window', null);
end;
$$;

-- ¿Puede ver o tocar algo de esa ventanilla? (un operador: solo la suya; la administración: todas)
create or replace function public.bol_sees_window(p_ctx jsonb, p_window uuid, p_boleteria text, p_issued_by uuid default null) returns boolean language sql stable as
$$
  select (p_ctx ->> 'admin')::boolean
      or (p_window is not null and p_window::text = p_ctx ->> 'window_id')
      -- boletos anteriores a las ventanillas (sin ventanilla): los ve quien los vendió
      or (p_window is null and p_issued_by is not null and p_issued_by = (p_ctx ->> 'user_id')::uuid);
$$;

-- ------------------------------------------------------------------------------------------- ventanillas
create or replace function public.bol_window_save(p_id uuid, p_name text, p_boleteria text, p_active boolean default true) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('usuarios.administrar'); w bol_windows; v_old bol_windows;
begin
  if length(btrim(coalesce(p_name, ''))) < 2 then raise exception 'DATOS:Escribí el nombre de la ventanilla.'; end if;
  if length(btrim(coalesce(p_boleteria, ''))) < 2 then raise exception 'DATOS:Elegí la boletería de la ventanilla.'; end if;
  if p_id is null then
    insert into bol_windows (name, boleteria, active, created_by) values (btrim(p_name), btrim(p_boleteria), coalesce(p_active, true), v_me) returning * into w;
  else
    select * into v_old from bol_windows where id = p_id for update;
    if not found then raise exception 'DATOS:Esa ventanilla no existe.'; end if;
    if v_old.boleteria <> btrim(p_boleteria) and exists (select 1 from bol_cash_sessions where window_id = p_id and closed_at is null) then
      raise exception 'ESTADO:Hay cajas abiertas en esa ventanilla: no se le puede cambiar la boletería.';
    end if;
    update bol_windows set name = btrim(p_name), boleteria = btrim(p_boleteria), active = coalesce(p_active, true) where id = p_id returning * into w;
  end if;
  insert into acc_log (actor, actor_name, action, detail) values (v_me, public.acc_actor_name(v_me), 'ventanilla',
    jsonb_build_object('ventanilla', w.name, 'antes', case when v_old.id is null then null else to_jsonb(v_old) - 'created_by' end, 'despues', to_jsonb(w) - 'created_by'));
  return to_jsonb(w);
exception when unique_violation then raise exception 'DATOS:Ya hay una ventanilla con ese nombre.';
end;
$$;

-- asignar o quitar a una persona de una ventanilla
create or replace function public.bol_window_assign(p_window uuid, p_user uuid, p_on boolean) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('usuarios.administrar'); w bol_windows; v_n int;
begin
  if p_user = v_me then raise exception 'PERMISO:No podés cambiar tus propias ventanillas. Pedíselo a otra persona que administre usuarios.'; end if;
  if not public.acc_can_manage(v_me, p_user) and exists (select 1 from acc_users where user_id = p_user) then
    raise exception 'PERMISO:Esa persona puede hacer cosas que vos no podés: solo la puede cambiar alguien con más permisos.';
  end if;
  select * into w from bol_windows where id = p_window;
  if not found then raise exception 'DATOS:Esa ventanilla no existe.'; end if;
  if not exists (select 1 from staff where user_id = p_user) and not exists (select 1 from acc_users where user_id = p_user) then
    raise exception 'DATOS:Esa persona no tiene usuario en el sistema.';
  end if;
  if p_on then
    insert into bol_window_users (window_id, user_id, assigned_by) values (p_window, p_user, v_me) on conflict do nothing;
  else
    delete from bol_window_users where window_id = p_window and user_id = p_user;
  end if;
  get diagnostics v_n = row_count;
  if v_n > 0 then
    insert into acc_log (actor, actor_name, target_user, target_name, action, detail)
    values (v_me, public.acc_actor_name(v_me), p_user, public.acc_actor_name(p_user), 'ventanilla',
            jsonb_build_object('ventanilla', w.name, 'boleteria', w.boleteria, 'asignada', p_on));
  end if;
  return jsonb_build_object('window', w.name, 'user', p_user, 'assigned', p_on);
end;
$$;

-- ventanillas con su gente (para la pantalla de la administración y para elegir dónde abrir la caja)
create or replace function public.bol_windows_list() returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare v_all boolean := public.has_any_perm(array['usuarios.ver', 'boleteria.ventas']);
begin
  if auth.uid() is null then raise exception 'SESION:Tu sesión venció. Volvé a entrar.'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'boleteria', w.boleteria, 'active', w.active,
      'users', coalesce((select jsonb_agg(jsonb_build_object('user_id', u.user_id, 'name', public.bol_name(u.user_id)) order by public.bol_name(u.user_id))
                          from bol_window_users u where u.window_id = w.id), '[]'::jsonb),
      'open', (select count(*) from bol_cash_sessions c where c.window_id = w.id and c.closed_at is null)) order by w.boleteria, w.name)
    from bol_windows w
   where v_all or public.has_perm('boleteria.supervisar')
      or (w.active and exists (select 1 from bol_window_users u where u.window_id = w.id and u.user_id = auth.uid()))), '[]'::jsonb);
end;
$$;

-- ------------------------------------------------------------------------------------------------ cajas
-- Totales de una caja (se calculan de los movimientos: nunca se cargan a mano).
create or replace function public.bol_cash_totals(p_session uuid) returns jsonb language sql stable security definer set search_path = public as
$$
  with s as (select * from bol_cash_sessions where id = p_session),
  pay as (select method, sum(case kind when 'cobro' then amount else 0 end) as cobros, sum(case kind when 'devolucion' then amount else 0 end) as devoluciones
            from payments where cash_session_id = p_session group by method),
  tk as (select count(*) filter (where voided_at is null) as vivos, count(*) filter (where voided_at is not null) as anulados,
                coalesce(sum(price) filter (where voided_at is null), 0) as importe from tickets where cash_session_id = p_session),
  ds as (select count(*) as n, coalesce(sum(discount_amount), 0) as total, coalesce(sum(original_total), 0) as original from bol_sale_discounts where cash_session_id = p_session)
  select jsonb_build_object(
    'opening_float', s.opening_float,
    'tickets', tk.vivos, 'voided', tk.anulados, 'tickets_amount', tk.importe,
    'sales', (select count(distinct sale_code) from tickets where cash_session_id = p_session),
    'discounts', jsonb_build_object('count', ds.n, 'amount', ds.total, 'original', ds.original),
    'by_method', coalesce((select jsonb_object_agg(method, jsonb_build_object('cobros', cobros, 'devoluciones', devoluciones, 'neto', cobros - devoluciones)) from pay), '{}'::jsonb),
    'cash_net', coalesce((select cobros - devoluciones from pay where method = 'efectivo'), 0),
    'expected_cash', s.opening_float + coalesce((select cobros - devoluciones from pay where method = 'efectivo'), 0),
    'pending_qr', (select count(distinct code) from reservations r where r.cash_session_id = p_session and r.status = 'pendiente' and (r.hold_expires_at is null or r.hold_expires_at > now())),
    'offline_open', (select count(*) from bol_offline_quotas q where q.status = 'activo' and exists (select 1 from bol_offline_sales o where o.quota_id = q.id and o.cash_session_id = p_session)))
  from s, tk, ds;
$$;

create or replace function public.bol_cash_json(s bol_cash_sessions) returns jsonb language sql stable security definer set search_path = public as
$$
  select jsonb_build_object('id', s.id, 'user_id', s.user_id, 'user', public.bol_name(s.user_id), 'window_id', s.window_id,
    'window', (select name from bol_windows where id = s.window_id), 'boleteria', s.boleteria, 'opened_at', s.opened_at, 'opening_float', s.opening_float,
    'closed_at', s.closed_at, 'closed_by', public.bol_name(s.closed_by), 'counted_cash', s.counted_cash, 'expected_cash', s.expected_cash,
    'difference', s.difference, 'close_note', s.close_note, 'open', s.closed_at is null,
    'totals', coalesce(s.summary, public.bol_cash_totals(s.id)));
$$;

-- Abrir la caja propia en una ventanilla asignada, con el fondo inicial. Cada turno es una caja nueva.
create or replace function public.bol_cash_open(p_window uuid, p_float numeric default 0) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); w bol_windows; s bol_cash_sessions;
begin
  if (v_me ->> 'role') = 'guarda' then raise exception 'PERMISO:A bordo se usa la caja del guarda, no la de una ventanilla.'; end if;
  if p_float is null or p_float < 0 or p_float > 100000000 then raise exception 'DATOS:Escribí el fondo inicial (puede ser 0).'; end if;
  select * into w from bol_windows where id = p_window;
  if not found or not w.active then raise exception 'DATOS:Esa ventanilla no existe o está desactivada.'; end if;
  if not (v_me ->> 'admin')::boolean and not exists (select 1 from bol_window_users where window_id = w.id and user_id = auth.uid()) then
    raise exception 'PERMISO:No estás asignado a la ventanilla %.', w.name;
  end if;
  if exists (select 1 from bol_cash_sessions where user_id = auth.uid() and closed_at is null) then
    raise exception 'ESTADO:Ya tenés una caja abierta. Cerrala antes de abrir otra.';
  end if;
  insert into bol_cash_sessions (user_id, window_id, boleteria, opening_float) values (auth.uid(), w.id, w.boleteria, round(p_float, 2)) returning * into s;
  return public.bol_cash_json(s);
exception when unique_violation then raise exception 'ESTADO:Ya tenés una caja abierta. Cerrala antes de abrir otra.';
end;
$$;

create or replace function public.bol_cash_current() returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); s bol_cash_sessions;
begin
  select * into s from bol_cash_sessions where user_id = auth.uid() and closed_at is null;
  if not found then return null; end if;
  return public.bol_cash_json(s);
end;
$$;

-- Cerrar la caja propia: efectivo contado, esperado y diferencia. Queda guardada la foto del cierre y no recibe más ventas.
create or replace function public.bol_cash_close(p_counted numeric, p_note text default '') returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); s bol_cash_sessions; v_tot jsonb;
begin
  select * into s from bol_cash_sessions where user_id = auth.uid() and closed_at is null for update;
  if not found then raise exception 'ESTADO:No tenés una caja abierta.'; end if;
  if p_counted is null or p_counted < 0 or p_counted > 100000000 then raise exception 'DATOS:Escribí cuánto efectivo contaste.'; end if;
  perform public.release_expired_holds();
  v_tot := public.bol_cash_totals(s.id);
  if (v_tot ->> 'pending_qr')::int > 0 then raise exception 'ESTADO:Hay ventas con QR esperando el pago. Esperá a que se paguen o cancelalas antes de cerrar.'; end if;
  if (v_tot ->> 'offline_open')::int > 0 then raise exception 'ESTADO:Hay ventas sin internet de esta caja que todavía no se concilian. Conciliá el cupo antes de cerrar.'; end if;
  update bol_cash_sessions set closed_at = now(), closed_by = auth.uid(), counted_cash = round(p_counted, 2),
         expected_cash = (v_tot ->> 'expected_cash')::numeric, difference = round(p_counted, 2) - (v_tot ->> 'expected_cash')::numeric,
         close_note = left(btrim(coalesce(p_note, '')), 300), summary = v_tot
   where id = s.id returning * into s;
  return public.bol_cash_json(s);
end;
$$;

-- Cajas: el operador ve las suyas; la administración (Ver ventas de boletería) todas, con filtros.
create or replace function public.bol_cash_list(p_from date default null, p_to date default null, p_user uuid default null, p_window uuid default null) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare v_all boolean := public.has_perm('boleteria.ventas'); v_from date := coalesce(p_from, public.jujuy_now()::date - 30); v_to date := coalesce(p_to, public.jujuy_now()::date);
begin
  if auth.uid() is null then raise exception 'SESION:Tu sesión venció. Volvé a entrar.'; end if;
  if not v_all then perform public.bol_seller(); end if;
  return coalesce((select jsonb_agg(public.bol_cash_json(s) order by s.opened_at desc) from bol_cash_sessions s
    where (s.opened_at at time zone 'America/Argentina/Jujuy')::date between v_from and v_to
      and (v_all or s.user_id = auth.uid())
      and (p_user is null or s.user_id = p_user) and (p_window is null or s.window_id = p_window)), '[]'::jsonb);
end;
$$;

-- Detalle de una caja: movimientos, boletos y descuentos.
create or replace function public.bol_cash_detail(p_session uuid) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare s bol_cash_sessions;
begin
  if auth.uid() is null then raise exception 'SESION:Tu sesión venció. Volvé a entrar.'; end if;
  select * into s from bol_cash_sessions where id = p_session;
  if not found then raise exception 'DATOS:Esa caja no existe.'; end if;
  if s.user_id <> auth.uid() and not public.has_perm('boleteria.ventas') then raise exception 'PERMISO:Esa caja es de otra persona.'; end if;
  return public.bol_cash_json(s) || jsonb_build_object(
    'payments', coalesce((select jsonb_agg(jsonb_build_object('at', p.created_at, 'code', p.code, 'kind', p.kind, 'amount', p.amount, 'method', p.method, 'ref', p.ref, 'note', p.note) order by p.created_at)
                            from payments p where p.cash_session_id = s.id), '[]'::jsonb),
    'tickets', coalesce((select jsonb_agg(public.ticket_json(t) order by t.issued_at) from tickets t where t.cash_session_id = s.id), '[]'::jsonb),
    'discounts', coalesce((select jsonb_agg(public.bol_discount_row(d.request_id) order by d.created_at) from bol_sale_discounts d where d.cash_session_id = s.id), '[]'::jsonb));
end;
$$;

-- ------------------------------------------------------------------------------------- boletos e impresión
-- Emitir el boleto ya no lo da por impreso: 'prints' cuenta los pedidos de impresión que hizo la pantalla (empieza en 0)
-- y 'printed' dice si el operador confirmó que el papel salió.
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
  t.price := p_price; t.method := p_method; t.boleteria := p_boleteria; t.issued_by := auth.uid(); t.issued_at := now(); t.prints := 0; t.void_reason := '';
  t.price_manual := coalesce(r.note, '') like 'Precio escrito a mano%';
  t.window_id := r.window_id; t.cash_session_id := r.cash_session_id; t.discount := 0;
  v_sig := public.ticket_sig(v_rand, public.ticket_payload(t));
  t.code := left(v_rand, 4) || '-' || right(v_rand, 4) || '-' || v_sig;
  insert into tickets select t.*;
  return t;
end;
$$;
revoke all on function public.ticket_issue(uuid, numeric, text, text) from public, anon, authenticated;

create or replace function public.ticket_json(t tickets) returns jsonb language sql stable security definer set search_path = public as
$$
  select jsonb_build_object('code', t.code, 'sale', t.sale_code, 'route', t.route_id, 'date', t.trip_date, 'time', t.trip_time, 'from', t.from_name, 'to', t.to_name,
    'seat', t.seat, 'name', t.passenger_name, 'doc', t.passenger_doc, 'price', t.price, 'method', t.method, 'boleteria', t.boleteria,
    'issued_at', t.issued_at, 'prints', t.prints, 'voided', t.voided_at is not null, 'void_reason', t.void_reason, 'manual', t.price_manual,
    'seller', coalesce((select s.name from staff s where s.user_id = t.issued_by), public.bol_name(t.issued_by)),
    'voided_at', t.voided_at,
    'voided_by', coalesce((select s.name from staff s where s.user_id = t.voided_by), public.bol_name(t.voided_by)),
    'window', (select w.name from bol_windows w where w.id = t.window_id), 'caja', t.cash_session_id,
    'discount', t.discount, 'original', coalesce(t.price, 0) + t.discount,
    'discount_ref', (select d.ref from bol_sale_discounts sd join bol_discount_requests d on d.id = sd.request_id where sd.sale_code = t.sale_code),
    'local_ref', t.local_ref,
    'printed', exists (select 1 from ticket_prints p where p.ticket_id = t.id and p.kind = 'salio'),
    'print_state', coalesce((select p.kind from ticket_prints p where p.ticket_id = t.id order by p.at desc limit 1), 'sin_pedido'));
$$;

-- La pantalla avisa qué pasó con la impresión: 'pedido' (abrió el diálogo), 'salio' o 'no_salio' (lo dice el operador).
-- No cambia la venta, la caja ni el boleto: solo deja el registro.
create or replace function public.bol_print_log(p_tickets text[], p_kind text, p_reprint boolean default false, p_device text default '') returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_ctx jsonb := public.bol_ctx(false); t tickets; v_out jsonb := '[]'::jsonb;
begin
  if p_kind not in ('pedido', 'salio', 'no_salio') then raise exception 'DATOS:Estado de impresión desconocido.'; end if;
  if p_tickets is null or cardinality(p_tickets) < 1 or cardinality(p_tickets) > 40 then raise exception 'DATOS:Indicá los boletos.'; end if;
  for t in select * from tickets where code = any (select upper(btrim(x)) from unnest(p_tickets) x) loop
    if not public.bol_sees_window(v_ctx, t.window_id, t.boleteria, t.issued_by) and not ((v_ctx ->> 'role') = 'guarda' and t.issued_by = auth.uid()) then
      raise exception 'PERMISO:El boleto % es de otra ventanilla.', t.code;
    end if;
    insert into ticket_prints (ticket_id, by, window_id, kind, reprint, device) values (t.id, auth.uid(), (v_ctx ->> 'window_id')::uuid, p_kind, coalesce(p_reprint, false), left(coalesce(p_device, ''), 60));
    if p_kind = 'pedido' then update tickets set prints = prints + 1 where id = t.id returning * into t; end if;
    v_out := v_out || public.ticket_json(t);
  end loop;
  if jsonb_array_length(v_out) <> cardinality(p_tickets) then raise exception 'DATOS:Algún boleto no existe.'; end if;
  return v_out;
end;
$$;

-- Reimprimir: devuelve el MISMO boleto (mismo número), sin otra venta ni otro movimiento de caja. Solo de la propia ventanilla.
create or replace function public.bol_reprint(p_ticket text) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_ctx jsonb := public.bol_ctx(false); t tickets;
begin
  select * into t from tickets where code = upper(btrim(p_ticket));
  if not found or not (public.bol_sees_window(v_ctx, t.window_id, t.boleteria, t.issued_by)
                       or ((v_ctx ->> 'role') = 'guarda' and t.issued_by = auth.uid())
                       or (t.window_id is null and t.issued_by is null and t.boleteria = v_ctx ->> 'boleteria' and (v_ctx ->> 'role') <> 'guarda')) then
    raise exception 'DATOS:No existe ese boleto en tu ventanilla.';
  end if;
  return public.ticket_json(t);
end;
$$;

-- Historial de la ventanilla: buscar boletos por número de boleto, de venta, pasajero o DNI, en un período.
-- Un operador ve SOLO lo de su ventanilla (la de su caja abierta, o lo que vendió él si no tiene caja abierta).
-- La administración (Ver ventas de boletería) ve todo y puede filtrar por ventanilla, usuario y fecha.
create or replace function public.bol_history(p_q text default '', p_from date default null, p_to date default null, p_window uuid default null, p_user uuid default null, p_limit int default 200)
returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare v_all boolean := public.has_perm('boleteria.ventas'); v_ctx jsonb; v_q text := upper(btrim(coalesce(p_q, '')));
  v_from date := coalesce(p_from, public.jujuy_now()::date - 60); v_to date := coalesce(p_to, public.jujuy_now()::date);
begin
  if auth.uid() is null then raise exception 'SESION:Tu sesión venció. Volvé a entrar.'; end if;
  if not v_all then v_ctx := public.bol_ctx(false); end if;
  return coalesce((select jsonb_agg(public.ticket_json(t) order by t.issued_at desc) from (
      select * from tickets t
       where (t.issued_at at time zone 'America/Argentina/Jujuy')::date between v_from and v_to
         and (v_all or (v_ctx ->> 'window_id' is not null and t.window_id = (v_ctx ->> 'window_id')::uuid)
                    or (v_ctx ->> 'window_id' is null and t.issued_by = auth.uid()))
         and (p_window is null or t.window_id = p_window) and (p_user is null or t.issued_by = p_user)
         and (v_q = '' or t.code = v_q or t.sale_code = v_q or t.local_ref = v_q or upper(t.passenger_name) like '%' || v_q || '%' or upper(t.passenger_doc) like v_q || '%')
       order by t.issued_at desc limit greatest(1, least(coalesce(p_limit, 200), 1000))) t), '[]'::jsonb);
end;
$$;

-- Caja del día (pantalla vieja): ahora por ventanilla. Con caja abierta muestra lo de esa ventanilla; sin caja, lo que vendió la persona.
-- La administración puede pedir una boletería entera. A bordo sigue igual.
create or replace function public.bol_day(p_date date default null, p_boleteria text default null) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare v_ctx jsonb := public.bol_ctx(false, p_boleteria); v_d date := coalesce(p_date, public.jujuy_now()::date); v_bol text := v_ctx ->> 'boleteria'; v_win uuid := (v_ctx ->> 'window_id')::uuid;
begin
  if (v_ctx ->> 'role') = 'guarda' then
    return jsonb_build_object(
      'date', v_d, 'boleteria', v_bol, 'guard', true,
      'tickets', coalesce((select jsonb_agg(public.ticket_json(t) order by t.issued_at desc) from tickets t
                            where t.issued_by = auth.uid() and (t.issued_at at time zone 'America/Argentina/Jujuy')::date = v_d), '[]'::jsonb),
      'cash', coalesce((select jsonb_object_agg(method, total) from (
                 select method, sum(price) as total from tickets
                  where issued_by = auth.uid() and voided_at is null and (issued_at at time zone 'America/Argentina/Jujuy')::date = v_d group by method) x), '{}'::jsonb));
  end if;
  return jsonb_build_object(
    'date', v_d, 'boleteria', v_bol, 'window', v_ctx ->> 'window',
    'tickets', coalesce((select jsonb_agg(public.ticket_json(t) order by t.issued_at desc) from tickets t
                          where (t.issued_at at time zone 'America/Argentina/Jujuy')::date = v_d
                            and case when v_win is not null then t.window_id = v_win
                                     when (v_ctx ->> 'admin')::boolean then t.boleteria = v_bol
                                     else t.issued_by = auth.uid() end), '[]'::jsonb),
    'cash', coalesce((select jsonb_object_agg(method, total) from (
               select method, sum(case kind when 'cobro' then amount else -amount end) as total from payments p
                where (p.created_at at time zone 'America/Argentina/Jujuy')::date = v_d
                  and case when v_win is not null then p.window_id = v_win
                           when (v_ctx ->> 'admin')::boolean then p.boleteria = v_bol
                           else p.created_by = auth.uid() end group by method) x), '{}'::jsonb));
end;
$$;

-- ------------------------------------------------------------------------------- estado de una salida
-- Lo que ve una ventanilla de una salida: el mapa real (o que está pendiente), y cada asiento ocupado con su estado
-- (vendido, reservado, bloqueado o apartado sin internet) en su tramo. De otra ventanilla nunca se muestran pasajero,
-- importes, caja ni usuario: solo que no está disponible y por qué estado. 'mine' marca los bloqueos propios.
create or replace function public.bol_trip_state(p_route text, p_date date, p_time text) returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare v_ctx jsonb := public.bol_ctx(false); v_sup boolean := (v_ctx ->> 'admin')::boolean;
begin
  return jsonb_build_object(
    'closed', exists (select 1 from closed_trips c where c.route_id = p_route and c.trip_date = p_date and (c.trip_time is null or c.trip_time = p_time)),
    'map', public.bol_seatmap(p_route, p_date, p_time),
    'taken', coalesce((select jsonb_agg(jsonb_build_object('seat', r.seat, 'from', r.from_idx, 'to', r.to_idx,
        'kind', case when r.source = 'bloqueo' then 'bloqueado' when r.source = 'contingencia' then 'contingencia' when r.status = 'pendiente' then 'reservado' else 'vendido' end)
        || case when r.source = 'bloqueo' and (v_sup or b.blocked_by = auth.uid()) then jsonb_build_object('block', b.id, 'mine', b.blocked_by = auth.uid()) else '{}'::jsonb end)
        from reservations r left join bol_seat_blocks b on b.reservation_id = r.id
       where r.route_id = p_route and r.trip_date = p_date and r.trip_time = p_time and r.status <> 'cancelada'
         and not (r.status = 'pendiente' and r.hold_expires_at is not null and r.hold_expires_at < now())), '[]'::jsonb));
end;
$$;

-- --------------------------------------------------------------------------------------------- bloqueos
-- Cualquier operador de boletería con caja abierta bloquea uno o más asientos (todos o ninguno). No emite boleto, no
-- registra venta ni cobro y no cambia la caja. Si el asiento está vendido, reservado o bloqueado en un tramo que se cruza, no se puede.
create or replace function public.bol_block(p_route text, p_date date, p_time text, p_from int, p_to int, p_seats text[], p_reason text default '') returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_ctx jsonb := public.bol_ctx(true); v_route jsonb := public.bol_route(p_route); v_err text; v_code text; v_seat text; v_rid uuid; v_out jsonb := '[]'::jsonb; v_id uuid;
begin
  if (v_ctx ->> 'role') = 'guarda' then raise exception 'PERMISO:Los asientos se bloquean desde una ventanilla.'; end if;
  v_err := public.bol_offer_error(v_route, p_time, p_from, p_to, 'boleteria');
  if v_err is not null and v_err not like 'NO_DISPONIBLE:Por ahora%' then raise exception '%', v_err; end if;
  if p_date < public.jujuy_now()::date - 1 then raise exception 'DATOS:Esa fecha ya pasó.'; end if;
  if (public.trip_info(p_route, p_date, p_time) ->> 'closed')::boolean then raise exception 'CERRADA:Esa salida está cerrada.'; end if;
  perform public.bol_check_seats(p_route, p_date, p_time, p_seats);
  if cardinality(p_seats) > 20 then raise exception 'DATOS:Hasta 20 asientos por vez.'; end if;
  perform public.release_expired_holds();
  v_code := public.bol_short_code('BQ');
  foreach v_seat in array p_seats loop
    begin
      insert into reservations (code, route_id, trip_date, trip_time, from_idx, to_idx, from_name, to_name, seat, passenger_name, fare, status, source, boleteria, sold_by, note, window_id, cash_session_id)
      values (v_code, p_route, p_date, p_time, p_from, p_to, public.bol_place(v_route, p_from), public.bol_place(v_route, p_to), v_seat, 'Bloqueado', null, 'confirmada', 'bloqueo',
              v_ctx ->> 'boleteria', auth.uid(), left(btrim(coalesce(p_reason, '')), 200), (v_ctx ->> 'window_id')::uuid, null)
      returning id into v_rid;
    exception when exclusion_violation then
      raise exception 'SEAT_TAKEN:%', v_seat;  -- todos o ninguno
    end;
    insert into bol_seat_blocks (reservation_id, route_id, trip_date, trip_time, from_idx, to_idx, seat, window_id, boleteria, cash_session_id, reason, blocked_by)
    values (v_rid, p_route, p_date, p_time, p_from, p_to, v_seat, (v_ctx ->> 'window_id')::uuid, v_ctx ->> 'boleteria', (v_ctx ->> 'caja')::uuid, left(btrim(coalesce(p_reason, '')), 200), auth.uid())
    returning id into v_id;
    v_out := v_out || jsonb_build_object('id', v_id, 'seat', v_seat);
  end loop;
  return jsonb_build_object('code', v_code, 'blocks', v_out);
end;
$$;

-- Liberar un bloqueo. Por ahora (a definir con la empresa) lo libera quien lo bloqueó o quien supervisa la boletería.
-- No vence solo ni se libera al cerrar la caja. Queda registrado quién lo liberó y cuándo.
create or replace function public.bol_unblock(p_blocks uuid[], p_note text default '') returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); b bol_seat_blocks; v_n int := 0;
begin
  if p_blocks is null or cardinality(p_blocks) < 1 then raise exception 'DATOS:Elegí los asientos a liberar.'; end if;
  for b in select * from bol_seat_blocks where id = any (p_blocks) for update loop
    if b.released_at is not null then continue; end if;
    if b.blocked_by <> auth.uid() and not public.has_perm('boleteria.supervisar') then
      raise exception 'PERMISO:El asiento % lo bloqueó otra persona: lo libera quien lo bloqueó o la supervisión de boletería.', b.seat;
    end if;
    update reservations set status = 'cancelada', released_at = now() where id = b.reservation_id and status <> 'cancelada';
    update bol_seat_blocks set released_by = auth.uid(), released_at = now(), release_note = left(btrim(coalesce(p_note, '')), 200) where id = b.id;
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('released', v_n);
end;
$$;

-- ------------------------------------------------------------------------------------------- descuentos
create or replace function public.bol_discount_norm(p_code text) returns text language sql immutable as
$$ select translate(regexp_replace(upper(coalesce(p_code, '')), '[^A-Z0-9]', '', 'g'), 'OIL', '011'); $$;

create or replace function public.bol_discount_hash(p_code text) returns text language sql stable security definer set search_path = public as
$$ select encode(sha256(convert_to(k.secret || '|descuento|' || public.bol_discount_norm(p_code), 'UTF8')), 'hex') from ticket_keys k where k.id = 1; $$;
revoke all on function public.bol_discount_hash(text) from public, anon, authenticated;

-- Código de 16 caracteres de un alfabeto de 32 símbolos (80 bits) a partir del generador aleatorio fuerte de Postgres.
-- No es consecutivo ni sale de datos de la venta. Se guarda solo la huella; si choca con una huella existente, se genera otro.
create or replace function public.bol_discount_newcode(p_request uuid, p_expires timestamptz) returns text language plpgsql volatile security definer set search_path = public as
$$
declare v_alpha text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; v_bits bit(80); v_code text; i int;
begin
  loop
    -- 6 bytes de un UUID al azar + 4 de otro (sin los bits fijos de versión): 80 bits
    v_bits := ('x' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12) || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))::bit(80);
    v_code := '';
    for i in 0 .. 15 loop v_code := v_code || substr(v_alpha, substring(v_bits from i * 5 + 1 for 5)::int + 1, 1); end loop;
    begin
      insert into bol_discount_codes (request_id, code_hash, issued_by, expires_at) values (p_request, public.bol_discount_hash(v_code), auth.uid(), p_expires);
      exit;
    exception when unique_violation then
      if exists (select 1 from bol_discount_codes where request_id = p_request and status in ('activa', 'desbloqueada')) then raise; end if;
      -- choque de huella (rarísimo): se prueba con otro código
    end;
  end loop;
  return substr(v_code, 1, 4) || '-' || substr(v_code, 5, 4) || '-' || substr(v_code, 9, 4) || '-' || substr(v_code, 13, 4);
end;
$$;
revoke all on function public.bol_discount_newcode(uuid, timestamptz) from public, anon, authenticated;

-- Vence lo aprobado que nadie usó a tiempo (queda en el historial).
create or replace function public.bol_discount_expire() returns int language plpgsql security definer set search_path = public as
$$
declare v_n int; r record;
begin
  with x as (update bol_discount_requests set status = 'vencida' where status = 'aprobada' and expires_at < now() returning id)
  insert into bol_discount_events (request_id, action) select id, 'vencimiento' from x;
  get diagnostics v_n = row_count;
  update bol_discount_codes set status = 'vencida' where status in ('activa', 'desbloqueada') and expires_at < now();
  return v_n;
end;
$$;

create or replace function public.bol_discount_row(p_request uuid) returns jsonb language sql stable security definer set search_path = public as
$$
  select jsonb_build_object('id', d.id, 'ref', d.ref, 'status', d.status, 'created_at', d.created_at, 'reason', d.reason,
    'requested_by', public.bol_name(d.requested_by), 'window', w.name, 'boleteria', d.boleteria, 'caja', d.cash_session_id,
    'route', d.route_id, 'date', d.trip_date, 'time', d.trip_time, 'from', public.bol_place(public.bol_route(d.route_id), d.from_idx),
    'to', public.bol_place(public.bol_route(d.route_id), d.to_idx), 'seats', to_jsonb(d.seats), 'pax', d.pax,
    'original_total', d.original_total, 'kind', d.kind, 'value', d.value, 'discount_amount', d.discount_amount,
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

-- total de un tramo con la tarifa publicada (null si no hay tarifa)
create or replace function public.bol_fare(p_route jsonb, p_from int, p_to int) returns numeric language plpgsql immutable as
$$
declare v_fares jsonb := coalesce(p_route -> 'fares', '{}'::jsonb); v_pa numeric; v_pb numeric;
begin
  -- 1) tarifa del tramo publicada tal cual (planilla de la empresa)
  v_pb := (p_route -> 'pairFares' -> public.bol_place(p_route, p_from) ->> public.bol_place(p_route, p_to))::numeric;
  if v_pb > 0 then return v_pb; end if;
  if p_from < 0 then return null; end if;
  -- 2) precio acumulado desde el origen (formato anterior)
  v_pa := case when p_from = 0 then 0 else (v_fares ->> public.bol_place(p_route, p_from))::numeric end;
  v_pb := (v_fares ->> public.bol_place(p_route, p_to))::numeric;
  return case when v_pb is not null and v_pa is not null and v_pb > v_pa then v_pb - v_pa end;
end;
$$;

-- El boletero pide un descuento para la venta que está armando (2 a 5 pasajes, con tarifa publicada).
create or replace function public.bol_discount_request(p_route text, p_date date, p_time text, p_from int, p_to int, p_seats text[], p_reason text) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_ctx jsonb := public.bol_ctx(true); v_route jsonb := public.bol_route(p_route); v_err text; v_fare numeric; d bol_discount_requests;
begin
  if (v_ctx ->> 'role') = 'guarda' then raise exception 'PERMISO:Los descuentos se piden desde una ventanilla.'; end if;
  v_err := public.bol_offer_error(v_route, p_time, p_from, p_to, 'boleteria');
  if v_err is not null then raise exception '%', v_err; end if;
  perform public.bol_check_seats(p_route, p_date, p_time, p_seats);
  if cardinality(p_seats) not between 2 and 5 then raise exception 'DATOS:El descuento con autorización es para 2, 3, 4 o 5 pasajes.'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'DATOS:Escribí el motivo del descuento.'; end if;
  if lower(btrim(public.bol_place(v_route, p_from))) <> lower(btrim(v_ctx ->> 'boleteria')) and not (v_ctx ->> 'admin')::boolean then
    raise exception 'PERMISO:Desde la boletería de % solo se venden pasajes que suben en %.', v_ctx ->> 'boleteria', v_ctx ->> 'boleteria';
  end if;
  v_fare := public.bol_fare(v_route, p_from, p_to);
  if v_fare is null then raise exception 'PRECIO:Este tramo no tiene tarifa publicada: el descuento se pide sobre la tarifa publicada.'; end if;
  insert into bol_discount_requests (ref, window_id, boleteria, requested_by, cash_session_id, route_id, trip_date, trip_time, from_idx, to_idx, seats, pax, reason, original_total)
  values (public.bol_short_code('DS'), (v_ctx ->> 'window_id')::uuid, v_ctx ->> 'boleteria', auth.uid(), (v_ctx ->> 'caja')::uuid, p_route, p_date, p_time, p_from, p_to,
          (select array_agg(x order by x) from unnest(p_seats) x), cardinality(p_seats), btrim(p_reason), v_fare * cardinality(p_seats))
  returning * into d;
  insert into bol_discount_events (request_id, actor, action, detail) values (d.id, auth.uid(), 'solicitud', jsonb_build_object('pax', d.pax, 'original_total', d.original_total, 'reason', d.reason));
  return public.bol_discount_row(d.id);
end;
$$;

-- Las solicitudes de la ventanilla (sin código): para que el boletero vea si se aprobó, por cuánto, y hasta cuándo.
create or replace function public.bol_discount_mine() returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_ctx jsonb := public.bol_ctx(false);
begin
  perform public.bol_discount_expire();
  return coalesce((select jsonb_agg(public.bol_discount_row(d.id) order by d.created_at desc) from bol_discount_requests d
    where d.created_at > now() - interval '2 days'
      and ((v_ctx ->> 'window_id' is not null and d.window_id = (v_ctx ->> 'window_id')::uuid) or d.requested_by = auth.uid())), '[]'::jsonb);
end;
$$;

-- El boletero cancela una solicitud que todavía no se usó.
create or replace function public.bol_discount_cancel(p_id uuid) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); d bol_discount_requests;
begin
  select * into d from bol_discount_requests where id = p_id for update;
  if not found or d.requested_by <> auth.uid() then raise exception 'DATOS:No existe esa solicitud tuya.'; end if;
  if d.status not in ('pendiente', 'aprobada') then raise exception 'ESTADO:Esa solicitud ya está %.', d.status; end if;
  update bol_discount_requests set status = 'cancelada' where id = d.id;
  update bol_discount_codes set status = 'revocada' where request_id = d.id and status in ('activa', 'desbloqueada');
  insert into bol_discount_events (request_id, actor, action) values (d.id, auth.uid(), 'cancelacion');
  return public.bol_discount_row(d.id);
end;
$$;

-- Para la administración: lo pendiente arriba, y el historial (filtros por fecha y ventanilla).
create or replace function public.bol_discount_list(p_from date default null, p_to date default null, p_window uuid default null, p_status text default null) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_from date := coalesce(p_from, public.jujuy_now()::date - 30); v_to date := coalesce(p_to, public.jujuy_now()::date);
begin
  if not public.has_any_perm(array['boleteria.descuentos', 'boleteria.ventas']) then raise exception 'PERMISO:Tu usuario no puede ver los descuentos.'; end if;
  perform public.bol_discount_expire();
  return coalesce((select jsonb_agg(public.bol_discount_row(d.id) order by (d.status = 'pendiente') desc, d.created_at desc) from bol_discount_requests d
    where ((d.created_at at time zone 'America/Argentina/Jujuy')::date between v_from and v_to or d.status = 'pendiente')
      and (p_window is null or d.window_id = p_window) and (p_status is null or d.status = p_status)), '[]'::jsonb);
end;
$$;

-- Aprobar (con monto o porcentaje y vigencia) o rechazar. Al aprobar se genera el código y se devuelve UNA sola vez:
-- quien aprueba se lo pasa a la ventanilla por el canal que defina la empresa. En la base queda solo su huella.
create or replace function public.bol_discount_decide(p_id uuid, p_approve boolean, p_kind text default null, p_value numeric default null, p_note text default '', p_minutes int default null) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('boleteria.descuentos'); d bol_discount_requests; v_amount numeric; v_min int; v_cap numeric := (public.bol_cfg() ->> 'discountMaxPct')::numeric; v_code text;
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
  if p_kind not in ('monto', 'porcentaje') or p_value is null or p_value <= 0 then raise exception 'DATOS:Indicá el descuento: un monto o un porcentaje.'; end if;
  if p_kind = 'porcentaje' then
    if p_value >= 100 then raise exception 'DATOS:El porcentaje tiene que ser menor a 100.'; end if;
    if v_cap is not null and p_value > v_cap then raise exception 'DATOS:El tope de descuento es %%%.', v_cap; end if;
    v_amount := round(d.original_total * p_value / 100, 2);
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
    (d.id, v_me, 'aprobacion', jsonb_build_object('kind', p_kind, 'value', round(p_value, 2), 'discount_amount', v_amount, 'pax', d.pax, 'minutes', v_min)),
    (d.id, v_me, 'emision', jsonb_build_object('expires_at', d.expires_at));
  return jsonb_build_object('request', public.bol_discount_row(d.id), 'code', v_code);
end;
$$;

-- Nuevo código para la misma solicitud (por ejemplo, se perdió): el anterior deja de servir.
create or replace function public.bol_discount_reissue(p_id uuid) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('boleteria.descuentos'); d bol_discount_requests; v_code text;
begin
  perform public.bol_discount_expire();
  select * into d from bol_discount_requests where id = p_id for update;
  if not found then raise exception 'DATOS:No existe esa solicitud.'; end if;
  if d.status <> 'aprobada' then raise exception 'ESTADO:Solo se reemplaza el código de una solicitud aprobada y sin usar (esta está %).', d.status; end if;
  update bol_discount_codes set status = 'reemplazada' where request_id = d.id and status in ('activa', 'desbloqueada');
  v_code := public.bol_discount_newcode(d.id, d.expires_at);
  insert into bol_discount_events (request_id, actor, action, detail) values (d.id, v_me, 'reemplazo', jsonb_build_object('expires_at', d.expires_at));
  return jsonb_build_object('request', public.bol_discount_row(d.id), 'code', v_code);
end;
$$;

create or replace function public.bol_discount_revoke(p_id uuid, p_note text default '') returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('boleteria.descuentos'); d bol_discount_requests;
begin
  select * into d from bol_discount_requests where id = p_id for update;
  if not found then raise exception 'DATOS:No existe esa solicitud.'; end if;
  if d.status not in ('pendiente', 'aprobada') then raise exception 'ESTADO:Esa solicitud ya está %: no se puede revocar.', d.status; end if;
  update bol_discount_requests set status = 'revocada', decided_by = coalesce(decided_by, v_me), decided_at = coalesce(decided_at, now()) where id = d.id;
  update bol_discount_codes set status = 'revocada' where request_id = d.id and status in ('activa', 'desbloqueada');
  insert into bol_discount_events (request_id, actor, action, detail) values (d.id, v_me, 'revocacion', jsonb_build_object('note', btrim(coalesce(p_note, ''))));
  return public.bol_discount_row(d.id);
end;
$$;

-- El boletero escribe el código. Se valida contra SU solicitud aprobada (misma ventanilla y misma caja abierta), vigente.
-- No se consume acá: queda listo para usar en la venta. Los intentos fallidos se registran y se limitan
-- (5 en 15 minutos por persona): esta función no lanza error para que el registro del intento quede guardado.
create or replace function public.bol_discount_unlock(p_code text) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_ctx jsonb := public.bol_ctx(true); c bol_discount_codes; d bol_discount_requests; v_why text; v_fails int;
begin
  perform public.bol_discount_expire();
  select count(*) into v_fails from bol_discount_events where actor = auth.uid() and action = 'intento_fallido' and at > now() - interval '15 minutes';
  if v_fails >= 5 then return jsonb_build_object('ok', false, 'reason', 'Demasiados intentos con códigos equivocados. Esperá 15 minutos o pedí ayuda a la administración.'); end if;
  if length(public.bol_discount_norm(p_code)) <> 16 then v_why := 'El código tiene 16 caracteres.';
  else
    select * into c from bol_discount_codes where code_hash = public.bol_discount_hash(p_code) for update;
    if not found then v_why := 'Ese código no existe.';
    else
      select * into d from bol_discount_requests where id = c.request_id for update;
      if c.status = 'usada' or d.status = 'usada' then v_why := 'Ese código ya se usó.';
      elsif c.status in ('revocada', 'reemplazada') or d.status in ('revocada', 'cancelada') then v_why := 'Ese código fue revocado o reemplazado.';
      elsif c.status = 'vencida' or d.status = 'vencida' or c.expires_at < now() then v_why := 'Ese código venció.';
      elsif d.status <> 'aprobada' then v_why := 'Esa autorización no está vigente.';
      elsif d.window_id::text <> v_ctx ->> 'window_id' then v_why := 'Ese código es de otra ventanilla.';
      elsif d.cash_session_id::text <> v_ctx ->> 'caja' then v_why := 'Ese código es de otra caja.';
      elsif c.status = 'desbloqueada' and c.unlocked_session::text <> v_ctx ->> 'caja' then v_why := 'Ese código ya se está usando en otra caja.';
      end if;
    end if;
  end if;
  if v_why is not null then
    insert into bol_discount_events (request_id, actor, action, detail) values (d.id, auth.uid(), 'intento_fallido', jsonb_build_object('reason', v_why, 'window', v_ctx ->> 'window'));
    return jsonb_build_object('ok', false, 'reason', v_why, 'left', 4 - v_fails);
  end if;
  if c.status = 'activa' then
    update bol_discount_codes set status = 'desbloqueada', unlocked_by = auth.uid(), unlocked_at = now(), unlocked_session = (v_ctx ->> 'caja')::uuid where id = c.id;
    insert into bol_discount_events (request_id, actor, action) values (d.id, auth.uid(), 'canje');
  end if;
  return jsonb_build_object('ok', true, 'request', public.bol_discount_row(d.id));
end;
$$;

-- ------------------------------------------------------------------------------------------------ venta
-- Igual que antes (la base valida todo y el asiento no se vende dos veces), y además:
--   · la venta, el boleto y el cobro quedan en la caja abierta y la ventanilla de quien vende (sin caja abierta no se vende);
--   · la venta se confirma y se guarda ANTES de imprimir: imprimir es otro paso (bol_print_log), que nunca la deshace;
--   · respeta la oferta (solo directos de terminal a terminal si la empresa lo prendió; salidas retiradas no se venden);
--   · paradas anteriores al origen (Perico): misma salida e inventario, con su hora y fecha reales;
--   · el mapa de asientos sale del coche asignado a la salida (si está pendiente, no se vende);
--   · p_discount: solicitud de descuento aprobada cuyo código el boletero ya ingresó (bol_discount_unlock). Se consume acá,
--     en la misma transacción que el cobro: si la venta falla, no se consume; dos ventas a la vez no lo pueden usar las dos.
drop function if exists public.bol_sell(text, date, text, int, int, text[], jsonb, numeric, text, text, text);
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
  if cardinality(p_seats) > 20 then raise exception 'DATOS:Hasta 20 asientos por venta.'; end if;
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

-- Venta con QR: cuando el pago entra, se emiten los boletos en la caja y la ventanilla que empezaron la venta.
create or replace function public.bol_issue(p_code text) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_ctx jsonb := public.bol_ctx(false); v_rows int; v_conf int; v_tickets jsonb := '[]'::jsonb; r reservations; t tickets; v_bol text; v_win uuid; v_caja uuid; v_by uuid;
begin
  select count(*), count(*) filter (where status = 'confirmada'), min(boleteria), (array_agg(window_id))[1], (array_agg(cash_session_id))[1], (array_agg(sold_by))[1]
    into v_rows, v_conf, v_bol, v_win, v_caja, v_by from reservations where code = p_code and source = 'boleteria';
  if v_rows = 0 then raise exception 'DATOS:No existe esa venta.'; end if;
  if not public.bol_sees_window(v_ctx, v_win, v_bol, v_by) and not (v_win is null and v_bol = v_ctx ->> 'boleteria') then raise exception 'PERMISO:Esa venta es de otra ventanilla.'; end if;
  if exists (select 1 from reservations where code = p_code and status = 'pendiente') then
    return jsonb_build_object('state', case when exists (select 1 from reservations where code = p_code and status = 'pendiente' and hold_expires_at < now()) then 'vencida' else 'pendiente' end, 'tickets', '[]'::jsonb);
  end if;
  if v_conf = 0 then return jsonb_build_object('state', 'cancelada', 'tickets', '[]'::jsonb); end if;
  -- el cobro del QR va a la caja y la ventanilla que vendieron
  update payments set boleteria = coalesce(boleteria, v_bol), window_id = coalesce(window_id, v_win), cash_session_id = coalesce(cash_session_id, v_caja) where code = p_code;
  for r in select * from reservations where code = p_code and status = 'confirmada' order by seat loop
    t := public.ticket_issue(r.id, r.fare, 'mercadopago', r.boleteria);
    v_tickets := v_tickets || public.ticket_json(t);
  end loop;
  return jsonb_build_object('state', 'pagada', 'tickets', v_tickets);
end;
$$;

create or replace function public.bol_cancel_pending(p_code text) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_ctx jsonb := public.bol_ctx(false); v_n int;
begin
  update reservations set status = 'cancelada', released_at = now()
   where code = p_code and source = 'boleteria' and status = 'pendiente'
     and (public.bol_sees_window(v_ctx, window_id, boleteria, sold_by) or (window_id is null and boleteria = v_ctx ->> 'boleteria'));
  get diagnostics v_n = row_count;
  return jsonb_build_object('released', v_n);
end;
$$;

-- Anular un boleto: libera el asiento y registra la devolución en la caja de QUIEN ANULA (es de esa caja que sale la plata).
-- Un operador anula boletos de su ventanilla, emitidos hoy y antes de la salida, y necesita su caja abierta.
-- Si la venta tenía descuento, queda registrada la reversión (el código no se vuelve a habilitar).
create or replace function public.bol_void(p_ticket text, p_reason text) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_ctx jsonb := public.bol_ctx(false); t tickets; v_now timestamp := public.jujuy_now(); v_sup boolean := (v_ctx ->> 'admin')::boolean; v_guard boolean := (v_ctx ->> 'role') = 'guarda'; sd bol_sale_discounts;
begin
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'DATOS:Escribí el motivo de la anulación.'; end if;
  select * into t from tickets where code = upper(btrim(p_ticket)) for update;
  if not found then raise exception 'DATOS:No existe ese boleto.'; end if;
  if t.voided_at is not null then raise exception 'ESTADO:Ese boleto ya estaba anulado.'; end if;
  if not v_sup then
    if v_guard then
      if t.boleteria <> v_ctx ->> 'boleteria' or t.issued_by is distinct from auth.uid() then raise exception 'PERMISO:Ese boleto lo vendió otra persona. Pedíselo a la administración.'; end if;
    else
      if v_ctx ->> 'caja' is null then raise exception 'CAJA:Abrí tu caja para anular: la devolución sale de tu caja.'; end if;
      if not public.bol_sees_window(v_ctx, t.window_id, t.boleteria, t.issued_by) then raise exception 'PERMISO:Ese boleto es de otra ventanilla.'; end if;
      if v_now > t.trip_date::timestamp + (t.trip_time || ':00')::interval then raise exception 'PERMISO:Ese coche ya salió. Pedíselo a la administración.'; end if;
    end if;
    if (t.issued_at at time zone 'America/Argentina/Jujuy')::date <> v_now::date then raise exception 'PERMISO:Solo se anulan en boletería los boletos emitidos hoy. Pedíselo a la administración.'; end if;
  end if;
  update tickets set voided_at = now(), voided_by = auth.uid(), void_reason = btrim(p_reason) where id = t.id;
  update reservations set status = 'cancelada' where id = t.reservation_id;
  if coalesce(t.price, 0) > 0 then
    insert into payments (code, kind, amount, method, note, boleteria, window_id, cash_session_id)
    values (t.sale_code, 'devolucion', t.price, t.method, 'Anulación del boleto ' || t.code || ' (asiento ' || t.seat || '): ' || btrim(p_reason),
            coalesce(v_ctx ->> 'boleteria', t.boleteria), coalesce((v_ctx ->> 'window_id')::uuid, t.window_id), (v_ctx ->> 'caja')::uuid);
  end if;
  select * into sd from bol_sale_discounts where sale_code = t.sale_code;
  if found then
    update bol_sale_discounts set reverted_at = coalesce(reverted_at, now()), reverted_by = coalesce(reverted_by, auth.uid()),
           revert_reason = case when revert_reason = '' then btrim(p_reason) else revert_reason || ' · ' || btrim(p_reason) end where id = sd.id;
    insert into bol_discount_events (request_id, actor, action, detail) values (sd.request_id, auth.uid(), 'reversion', jsonb_build_object('ticket', t.code, 'seat', t.seat, 'refund', t.price, 'reason', btrim(p_reason)));
  end if;
  select * into t from tickets where id = t.id;
  return public.ticket_json(t);
end;
$$;

-- -------------------------------------------------------------------------------- reserva por la web
-- Igual que antes, y además respeta la oferta (salidas retiradas; solo directos de terminal a terminal si está prendido)
-- y el mapa del coche asignado a la salida.
create or replace function public.book_seats(
  p_route text, p_date date, p_time text, p_from int, p_to int,
  p_seats text[], p_people jsonb, p_phone text, p_email text default ''
) returns jsonb language plpgsql security definer set search_path = public as
$$
declare
  v_data    jsonb;
  v_route   jsonb;
  v_bus     jsonb;
  v_buses   jsonb;
  v_stops   jsonb;
  v_n       int;
  v_cfg     jsonb;
  v_max     int;
  v_ahead   int;
  v_cut     int;
  v_hold    int;
  v_expires timestamptz;
  v_now     timestamp := public.jujuy_now();
  v_dep     timestamp;
  v_valid   text[];
  v_code    text;
  v_seat    text;
  v_i       int;
  v_name    text;
  v_doc     text;
  v_fare    numeric;
  v_fares   jsonb;
  v_pa      numeric;
  v_pb      numeric;
  v_phone   text := btrim(coalesce(p_phone, ''));
  v_email   text := btrim(coalesce(p_email, ''));
begin
  select data into v_data from site_content where id = 'main';
  if v_data is null then raise exception 'NO_DISPONIBLE:Las reservas todavía no están configuradas.'; end if;
  v_cfg := coalesce(v_data -> 'booking', '{}'::jsonb);
  if coalesce((v_cfg ->> 'enabled')::boolean, true) = false then raise exception 'NO_DISPONIBLE:Las reservas por la web están pausadas. Escribinos por WhatsApp.'; end if;
  v_max   := coalesce((v_cfg ->> 'maxSeats')::int, 6);
  v_ahead := coalesce((v_cfg ->> 'daysAhead')::int, 60);
  v_cut   := coalesce((v_cfg ->> 'cutoffMinutes')::int, 30);
  -- minutos para pagar (0 o vacío = la reserva no vence). Con pago online, el asiento queda retenido ese tiempo.
  v_hold  := greatest(0, least(coalesce((v_cfg ->> 'holdMinutes')::int, 0), 1440));
  v_expires := case when v_hold > 0 then now() + make_interval(mins => v_hold) else null end;
  perform public.release_expired_holds();  -- así un asiento cuyo plazo venció se puede volver a vender

  select r into v_route from jsonb_array_elements(coalesce(v_data -> 'routes', '[]'::jsonb)) r where r ->> 'id' = p_route limit 1;
  if v_route is null then raise exception 'DATOS:Ese servicio no existe.'; end if;
  if coalesce((v_route ->> 'bookable')::boolean, true) = false then raise exception 'NO_DISPONIBLE:Ese servicio no se reserva por la web. Consultá en boletería.'; end if;
  if not (coalesce(v_route -> 'times', '[]'::jsonb) ? p_time) then raise exception 'DATOS:Ese horario no existe.'; end if;
  if coalesce(v_route -> 'hide', '[]'::jsonb) ? p_time then raise exception 'NO_DISPONIBLE:Ese horario no se reserva por la web. Consultá en boletería.'; end if;
  -- oferta de la empresa: salidas retiradas y, si está prendido, solo directos de terminal a terminal
  if public.bol_offer_error(v_route, p_time, p_from, p_to, 'web') is not null then raise exception '%', public.bol_offer_error(v_route, p_time, p_from, p_to, 'web'); end if;

  -- paradas en orden: 0 = origen del servicio
  v_stops := jsonb_build_array(v_route ->> 'from') || coalesce(v_route -> 'stops', '[]'::jsonb);
  v_n := jsonb_array_length(v_stops);
  if p_from is null or p_to is null or p_from < 0 or p_to >= v_n or p_from >= p_to then raise exception 'DATOS:El tramo elegido no es válido.'; end if;
  -- un coche que no entra en una parada (marcada "no" en el horario de paso del panel) no se reserva hasta ahí ni desde ahí
  if lower(btrim(coalesce(v_route -> 'passes' -> p_time ->> (v_stops ->> p_to), '-'))) in ('', 'no', 'x', 'no entra')
     or lower(btrim(coalesce(v_route -> 'passes' -> p_time ->> (v_stops ->> p_from), '-'))) in ('', 'no', 'x', 'no entra') then
    raise exception 'DATOS:Ese horario no para en % ni en %. Elegí otro horario.', v_stops ->> p_from, v_stops ->> p_to;
  end if;

  -- fecha y hora
  if p_date is null or p_date < v_now::date then raise exception 'DATOS:Esa fecha ya pasó.'; end if;
  if p_date > v_now::date + v_ahead then raise exception 'DATOS:Todavía no se puede reservar para esa fecha (hasta % días antes).', v_ahead; end if;
  v_dep := p_date::timestamp + (p_time || ':00')::interval;
  if v_dep < v_now + make_interval(mins => v_cut) then raise exception 'DATOS:Esa salida ya está por salir o salió. Elegí otra.'; end if;
  if (public.trip_info(p_route, p_date, p_time) ->> 'closed')::boolean then raise exception 'CERRADA:Esa salida está cerrada. Elegí otra o consultá en boletería.'; end if;

  -- asientos: existen en el coche de ese servicio, sin repetir, cantidad permitida
  -- si el panel todavía no guardó coches, rige el estándar de 44 asientos (el mismo que muestra la web por defecto)
  -- asientos: existen en el mapa del coche de esa salida (si la asignación del coche está pendiente, no se reserva), sin repetir
  perform public.bol_check_seats(p_route, p_date, p_time, p_seats);
  if cardinality(p_seats) > v_max then raise exception 'DATOS:Se pueden reservar hasta % asientos por vez.', v_max; end if;

  -- pasajeros
  if jsonb_typeof(p_people) <> 'array' or jsonb_array_length(p_people) <> cardinality(p_seats) then raise exception 'DATOS:Falta cargar los datos de cada pasajero.'; end if;
  if v_phone !~ '^[+0-9][0-9 ()-]{6,}$' then raise exception 'DATOS:Revisá el teléfono.'; end if;
  if v_email <> '' and v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'DATOS:Revisá el email.'; end if;
  if length(v_phone) > 30 or length(v_email) > 120 then raise exception 'DATOS:Teléfono o email demasiado largo.'; end if;

  -- freno a abusos: muchas reservas pendientes seguidas con el mismo teléfono
  if (select count(*) from reservations where phone = v_phone and source = 'web' and status = 'pendiente' and created_at > now() - interval '1 hour') + cardinality(p_seats) > v_max * 3 then
    raise exception 'DEMASIADAS:Hiciste muchas reservas seguidas. Escribinos por WhatsApp para completar.';
  end if;

  -- tarifa: precio acumulado desde el origen en cada parada (el tramo cuesta la diferencia)
  v_fares := coalesce(v_route -> 'fares', '{}'::jsonb);
  v_pa := case when p_from = 0 then 0 else (v_fares ->> (v_stops ->> p_from))::numeric end;
  v_pb := (v_fares ->> (v_stops ->> p_to))::numeric;
  v_fare := case when v_pb is not null and v_pa is not null and v_pb > v_pa then v_pb - v_pa else null end;

  -- código legible, sin letras que se confunden
  loop
    v_code := 'PB-' || upper(translate(substr(md5(random()::text || clock_timestamp()::text), 1, 6), '01oil', '23abc'));
    exit when not exists (select 1 from reservations where code = v_code);
  end loop;

  for v_i in 1 .. cardinality(p_seats) loop
    v_name := btrim(coalesce(p_people -> (v_i - 1) ->> 'name', ''));
    v_doc  := btrim(coalesce(p_people -> (v_i - 1) ->> 'doc', ''));
    if length(v_name) < 3 or length(v_name) > 80 or v_name !~ '\s' then raise exception 'DATOS:Escribí nombre y apellido del pasajero %.', v_i; end if;
    if v_doc !~ '^[A-Za-z0-9.-]{6,20}$' then raise exception 'DATOS:Revisá el documento del pasajero %.', v_i; end if;
    begin
      insert into reservations (code, route_id, trip_date, trip_time, from_idx, to_idx, from_name, to_name, seat, passenger_name, passenger_doc, phone, email, fare, source, hold_expires_at)
      values (v_code, p_route, p_date, p_time, p_from, p_to, v_stops ->> p_from, v_stops ->> p_to, p_seats[v_i], v_name, v_doc, v_phone, v_email, v_fare, 'web', v_expires);
    exception when exclusion_violation then
      raise exception 'SEAT_TAKEN:%', p_seats[v_i];  -- revierte todo: no queda ningún asiento a medias
    end;
  end loop;

  return jsonb_build_object('code', v_code, 'seats', to_jsonb(p_seats), 'fare', v_fare, 'total', case when v_fare is null then null else v_fare * cardinality(p_seats) end, 'expires', v_expires);
end;
$$;

-- ------------------------------------------------------------------------------ cupos externos
-- Igual que antes, con los asientos del coche asignado a la salida.
create or replace function public.quota_assign(p_route text, p_date date, p_time text, p_platform text, p_count int, p_seats text[] default null, p_note text default '')
returns jsonb language plpgsql security definer set search_path = public as
$$
declare
  v_data jsonb; v_route jsonb; v_stops jsonb; v_buses jsonb; v_bus jsonb; v_all text[]; v_try text[]; v_seat text;
  v_code text; v_got text[] := '{}'; v_plat text := left(btrim(coalesce(p_platform, '')), 60); v_want int;
begin
  if not public.has_perm('boleteria.cupos') then raise exception 'PERMISO:Solo la administración asigna cupos.'; end if;
  if length(v_plat) < 2 then raise exception 'DATOS:Escribí el nombre de la plataforma.'; end if;
  select data into v_data from site_content where id = 'main';
  select r into v_route from jsonb_array_elements(coalesce(v_data -> 'routes', '[]'::jsonb)) r where r ->> 'id' = p_route limit 1;
  if v_route is null then raise exception 'DATOS:Ese servicio no existe.'; end if;
  if not (coalesce(v_route -> 'times', '[]'::jsonb) ? p_time) then raise exception 'DATOS:Ese horario no existe.'; end if;
  v_stops := jsonb_build_array(v_route ->> 'from') || coalesce(v_route -> 'stops', '[]'::jsonb);
  -- asientos del mapa del coche de esa salida (de atrás hacia adelante); si la asignación está pendiente, no se aparta nada
  if public.bol_seatmap(p_route, p_date, p_time) ->> 'status' = 'pendiente' then raise exception 'COCHE:%', public.bol_seatmap(p_route, p_date, p_time) ->> 'reason'; end if;
  select coalesce(array_agg(s order by o desc), '{}') into v_all from jsonb_array_elements_text(public.bol_seatmap(p_route, p_date, p_time) -> 'seats') with ordinality x(s, o);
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

-- quién soy y dónde trabajo (con la caja abierta y su ventanilla, si tiene)
create or replace function public.bol_me() returns jsonb language sql stable security definer set search_path = public as
$$ select public.bol_ctx(false); $$;

-- ------------------------------------------------------------------------------- coches y diagramación
create or replace function public.coach_json(c coaches) returns jsonb language sql stable security definer set search_path = public as
$$
  select jsonb_build_object('id', c.id, 'number', c.number, 'floors', c.floors, 'layout', c.layout, 'capacity', c.capacity, 'validated', c.validated,
    'validated_by', public.bol_name(c.validated_by), 'validated_at', c.validated_at, 'source', c.source, 'note', c.note, 'active', c.active,
    'updated_at', c.updated_at, 'updated_by', public.bol_name(c.updated_by),
    'future', (select count(*) from trip_assignments a where a.coach_id = c.id and a.replaced_at is null and a.trip_date >= public.jujuy_now()::date));
$$;

create or replace function public.coach_list() returns jsonb language plpgsql stable security definer set search_path = public as
$$
begin
  if not public.has_any_perm(array['servicios.coches', 'servicios.diagrama', 'boleteria.ventas']) then raise exception 'PERMISO:Tu usuario no puede ver el catálogo de coches.'; end if;
  return coalesce((select jsonb_agg(public.coach_json(c) order by c.number) from coaches c), '[]'::jsonb);
end;
$$;

-- Cargar o corregir el mapa de un coche (queda SIN validar hasta que alguien lo valide contra la planilla).
-- Un coche validado que ya está asignado a salidas futuras no se cambia: si la planilla trae otro mapa, se carga con otro número.
create or replace function public.coach_save(p_number text, p_floors int, p_layout jsonb, p_source text default '', p_note text default '', p_active boolean default true) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('servicios.coches'); c coaches; v_n int;
begin
  if btrim(coalesce(p_number, '')) !~ '^[A-Za-z0-9 ._-]{1,20}$' then raise exception 'DATOS:Escribí el número de coche.'; end if;
  v_n := public.coach_check(p_floors, p_layout);
  if length(btrim(coalesce(p_source, ''))) < 3 then raise exception 'DATOS:Anotá de dónde sale el mapa (por ejemplo: planilla de coches de la empresa, fecha).'; end if;
  select * into c from coaches where number = btrim(p_number) for update;
  if found then
    if c.validated and (c.layout is distinct from p_layout or c.floors <> p_floors)
       and exists (select 1 from trip_assignments a where a.coach_id = c.id and a.replaced_at is null and a.trip_date >= public.jujuy_now()::date) then
      raise exception 'ESTADO:El coche % está validado y asignado a salidas próximas: su mapa no se cambia. Si la planilla cambió, cargalo como otro coche o reasigná esas salidas.', c.number;
    end if;
    update coaches set floors = p_floors, layout = p_layout, capacity = v_n, source = btrim(p_source), note = btrim(coalesce(p_note, '')), active = coalesce(p_active, true),
           validated = case when c.layout is distinct from p_layout or c.floors <> p_floors then false else c.validated end,
           validated_by = case when c.layout is distinct from p_layout or c.floors <> p_floors then null else c.validated_by end,
           validated_at = case when c.layout is distinct from p_layout or c.floors <> p_floors then null else c.validated_at end,
           updated_at = now(), updated_by = v_me where id = c.id returning * into c;
  else
    insert into coaches (number, floors, layout, capacity, source, note, active, created_by, updated_by)
    values (btrim(p_number), p_floors, p_layout, v_n, btrim(p_source), btrim(coalesce(p_note, '')), coalesce(p_active, true), v_me, v_me) returning * into c;
  end if;
  return public.coach_json(c);
end;
$$;

create or replace function public.coach_validate(p_number text, p_on boolean) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('servicios.coches'); c coaches;
begin
  select * into c from coaches where number = btrim(p_number) for update;
  if not found then raise exception 'DATOS:No existe el coche %.', p_number; end if;
  if p_on then perform public.coach_check(c.floors, c.layout);
  elsif exists (select 1 from trip_assignments a where a.coach_id = c.id and a.replaced_at is null and a.trip_date >= public.jujuy_now()::date) then
    raise exception 'ESTADO:El coche % está asignado a salidas próximas: si se le quita la validación, esas salidas dejan de vender. Reasignalas primero.', c.number;
  end if;
  update coaches set validated = p_on, validated_by = case when p_on then v_me end, validated_at = case when p_on then now() end, updated_at = now(), updated_by = v_me
   where id = c.id returning * into c;
  return public.coach_json(c);
end;
$$;

create or replace function public.trip_assignment_json(a trip_assignments) returns jsonb language sql stable security definer set search_path = public as
$$
  select jsonb_build_object('id', a.id, 'route', a.route_id, 'date', a.trip_date, 'time', a.trip_time, 'coach', nullif(a.coach_number, ''),
    'coach_ok', exists (select 1 from coaches c where c.id = a.coach_id and c.validated and c.active),
    'driver', a.driver_name, 'guard', a.guard_name, 'message', a.message, 'loaded_by', public.bol_name(a.loaded_by), 'loaded_at', a.loaded_at,
    'replaced_at', a.replaced_at, 'replaced_by', public.bol_name(a.replaced_by), 'conflicts', a.conflicts,
    'conflicts_open', jsonb_array_length(a.conflicts) > 0 and a.conflicts_resolved_at is null,
    'conflicts_resolved_at', a.conflicts_resolved_at, 'conflicts_resolved_by', public.bol_name(a.conflicts_resolved_by), 'conflicts_note', a.conflicts_note);
$$;

-- Asignar (o cambiar) el coche, chofer y guarda de una salida, según lo que informó el diagramador.
-- La asignación no cambia el horario. Si ya hay asientos vendidos, reservados, bloqueados o apartados que no existen en el
-- coche nuevo (o el coche nuevo no tiene mapa validado), NO se libera ni se mueve nada: se informa el conflicto y, solo si se
-- confirma con p_force, se guarda marcado como conflicto para resolver. Todo queda en el historial.
create or replace function public.trip_assign(p_route text, p_date date, p_time text, p_coach text, p_driver text default '', p_guard text default '', p_message text default '', p_force boolean default false)
returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('servicios.diagrama'); v_route jsonb := public.bol_route(p_route); c coaches; old trip_assignments; a trip_assignments; v_conf jsonb := '[]'::jsonb; v_seats jsonb;
begin
  if v_route is null then raise exception 'DATOS:Ese servicio no existe.'; end if;
  if not (coalesce(v_route -> 'times', '[]'::jsonb) ? p_time) then raise exception 'DATOS:Ese horario no existe en el servicio.'; end if;
  if p_date is null then raise exception 'DATOS:Elegí la fecha de la salida.'; end if;
  if nullif(btrim(coalesce(p_coach, '')), '') is not null then select * into c from coaches where number = btrim(p_coach); end if;
  select * into old from trip_assignments where route_id = p_route and trip_date = p_date and trip_time = p_time and replaced_at is null for update;
  -- asientos ocupados que el coche nuevo no tiene (o todos, si el coche nuevo no tiene mapa validado)
  if c.id is not null and c.validated and c.active then
    v_seats := (select jsonb_agg(s.seat) from public.coach_seats(c.layout) s);
    select coalesce(jsonb_agg(jsonb_build_object('seat', r.seat, 'code', r.code, 'kind', r.source, 'from', r.from_name, 'to', r.to_name) order by r.seat), '[]'::jsonb) into v_conf
      from reservations r where r.route_id = p_route and r.trip_date = p_date and r.trip_time = p_time and r.status <> 'cancelada' and not (v_seats ? r.seat);
  elsif exists (select 1 from reservations r where r.route_id = p_route and r.trip_date = p_date and r.trip_time = p_time and r.status <> 'cancelada') then
    select jsonb_agg(jsonb_build_object('seat', r.seat, 'code', r.code, 'kind', r.source, 'reason', 'el coche nuevo no tiene mapa validado') order by r.seat) into v_conf
      from reservations r where r.route_id = p_route and r.trip_date = p_date and r.trip_time = p_time and r.status <> 'cancelada';
  end if;
  if jsonb_array_length(v_conf) > 0 and not coalesce(p_force, false) then
    raise exception 'CONFLICTO:Con ese coche quedan % asiento(s) ya ocupados sin lugar (%). No se cambió nada. Revisalos y, si igual hay que cambiar el coche, confirmalo: quedará marcado para resolver sin perder ventas ni bloqueos.',
      jsonb_array_length(v_conf), (select string_agg(x ->> 'seat', ', ') from jsonb_array_elements(v_conf) x);
  end if;
  if old.id is not null then update trip_assignments set replaced_at = now(), replaced_by = v_me where id = old.id; end if;
  insert into trip_assignments (route_id, trip_date, trip_time, coach_id, coach_number, driver_name, guard_name, message, loaded_by, conflicts)
  values (p_route, p_date, p_time, c.id, btrim(coalesce(p_coach, '')), left(btrim(coalesce(p_driver, '')), 80), left(btrim(coalesce(p_guard, '')), 80), left(coalesce(p_message, ''), 2000), v_me, v_conf)
  returning * into a;
  return jsonb_build_object('assignment', public.trip_assignment_json(a), 'map', public.bol_seatmap(p_route, p_date, p_time),
    'capacity_before', (select capacity from coaches where id = old.coach_id), 'capacity_after', c.capacity);
end;
$$;

create or replace function public.trip_assign_resolve(p_id uuid, p_note text) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('servicios.diagrama'); a trip_assignments;
begin
  if length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'DATOS:Contá cómo se resolvió (por ejemplo: pasajeros reubicados en otros asientos).'; end if;
  update trip_assignments set conflicts_resolved_at = now(), conflicts_resolved_by = v_me, conflicts_note = btrim(p_note)
   where id = p_id and jsonb_array_length(conflicts) > 0 and conflicts_resolved_at is null returning * into a;
  if not found then raise exception 'ESTADO:Esa asignación no tiene conflictos abiertos.'; end if;
  return public.trip_assignment_json(a);
end;
$$;

-- Asignaciones de un período (vigentes y reemplazadas), para la pantalla de diagramación.
create or replace function public.trip_assignments_list(p_from date, p_to date, p_all boolean default false) returns jsonb language plpgsql stable security definer set search_path = public as
$$
begin
  if not public.has_any_perm(array['servicios.diagrama', 'servicios.coches', 'reservas.ver']) then raise exception 'PERMISO:Tu usuario no puede ver la diagramación.'; end if;
  return coalesce((select jsonb_agg(public.trip_assignment_json(a) order by a.trip_date, a.trip_time, a.route_id, a.loaded_at desc) from trip_assignments a
    where a.trip_date between p_from and p_to and (p_all or a.replaced_at is null)), '[]'::jsonb);
end;
$$;

-- ------------------------------------------------------------------------------- contingencia sin internet
-- Etapa a validar con una PC real. La base NO deja preparar cupos mientras booking.offlineEnabled no esté prendido.
create or replace function public.bol_device_register(p_device uuid, p_name text) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_ctx jsonb := public.bol_ctx(true); dv bol_devices;
begin
  if p_device is null then raise exception 'DATOS:El equipo no tiene identificador.'; end if;
  if length(btrim(coalesce(p_name, ''))) < 2 then raise exception 'DATOS:Poné un nombre al equipo (por ejemplo: PC mostrador 1).'; end if;
  select * into dv from bol_devices where id = p_device for update;
  if found and dv.window_id::text <> v_ctx ->> 'window_id' and not public.has_perm('boleteria.contingencia') then
    raise exception 'PERMISO:Este equipo está registrado en otra ventanilla. Pedile a la administración que lo cambie.';
  end if;
  insert into bol_devices (id, window_id, name, registered_by, last_seen_at) values (p_device, (v_ctx ->> 'window_id')::uuid, btrim(p_name), auth.uid(), now())
  on conflict (id) do update set name = excluded.name, last_seen_at = now(), window_id = case when bol_devices.window_id = excluded.window_id or public.has_perm('boleteria.contingencia') then excluded.window_id else bol_devices.window_id end
  returning * into dv;
  return to_jsonb(dv);
end;
$$;

-- Apartar asientos exclusivos de una salida para un equipo (antes del corte). Desde ese momento no se venden en la web,
-- ni en otras ventanillas, ni en el cupo de otro equipo, para todo tramo que se cruce. No vencen solos.
create or replace function public.bol_offline_assign(p_device uuid, p_route text, p_date date, p_time text, p_seats text[] default null, p_count int default null, p_note text default '')
returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('boleteria.contingencia'); dv bol_devices; w bol_windows; v_route jsonb := public.bol_route(p_route); v_from int; v_to int; v_err text;
  v_all text[]; v_try text[]; v_got text[] := '{}'; v_seat text; v_code text; v_want int; q bol_offline_quotas; i int;
begin
  if not coalesce((public.bol_cfg() ->> 'offlineEnabled')::boolean, false) then
    raise exception 'NO_DISPONIBLE:La venta sin internet todavía no está habilitada (falta aprobar la prueba con una PC real).';
  end if;
  select * into dv from bol_devices where id = p_device and active;
  if not found then raise exception 'DATOS:Ese equipo no está registrado o está desactivado.'; end if;
  select * into w from bol_windows where id = dv.window_id and active;
  if not found then raise exception 'DATOS:La ventanilla del equipo está desactivada.'; end if;
  if v_route is null then raise exception 'DATOS:Ese servicio no existe.'; end if;
  -- se aparta el viaje completo desde la terminal donde está la ventanilla hasta la terminal de destino
  v_from := null;
  for i in -public.bol_pre_count(v_route) .. 0 loop
    if lower(btrim(public.bol_place(v_route, i))) = lower(btrim(w.boleteria)) then v_from := i; end if;
  end loop;
  if v_from is null then raise exception 'DATOS:La ventanilla % no es terminal de origen de ese servicio.', w.name; end if;
  v_to := public.bol_last_idx(v_route);
  v_err := public.bol_offer_error(v_route, p_time, v_from, v_to, 'boleteria');
  if v_err is not null then raise exception '%', v_err; end if;
  if public.bol_seatmap(p_route, p_date, p_time) ->> 'status' = 'pendiente' then raise exception 'COCHE:%', public.bol_seatmap(p_route, p_date, p_time) ->> 'reason'; end if;
  select coalesce(array_agg(s order by o desc), '{}') into v_all from jsonb_array_elements_text(public.bol_seatmap(p_route, p_date, p_time) -> 'seats') with ordinality x(s, o);
  v_try := coalesce(p_seats, v_all);
  v_want := case when p_seats is not null then cardinality(p_seats) else p_count end;
  if v_want is null or v_want < 1 or v_want > 20 then raise exception 'DATOS:Indicá cuántos asientos (de 1 a 20).'; end if;
  perform public.release_expired_holds();
  v_code := public.bol_short_code('CN');
  foreach v_seat in array v_try loop
    exit when cardinality(v_got) >= v_want;
    if not (v_seat = any (v_all)) then raise exception 'DATOS:El asiento % no existe en este coche.', v_seat; end if;
    begin
      insert into reservations (code, route_id, trip_date, trip_time, from_idx, to_idx, from_name, to_name, seat, passenger_name, fare, status, source, boleteria, sold_by, note, window_id)
      values (v_code, p_route, p_date, p_time, v_from, v_to, public.bol_place(v_route, v_from), public.bol_place(v_route, v_to), v_seat, 'Cupo sin internet · ' || dv.name, null, 'confirmada',
              'contingencia', w.boleteria, v_me, left(coalesce(p_note, ''), 200), w.id);
      v_got := v_got || v_seat;
    exception when exclusion_violation then
      if p_seats is not null then raise exception 'SEAT_TAKEN:%', v_seat; end if;
    end;
  end loop;
  if cardinality(v_got) < v_want then raise exception 'SIN_LUGAR:Solo hay % asientos libres en esa salida.', cardinality(v_got); end if;
  insert into bol_offline_quotas (code, device_id, window_id, route_id, trip_date, trip_time, from_idx, to_idx, seats, assigned_by, note)
  values (v_code, dv.id, w.id, p_route, p_date, p_time, v_from, v_to, v_got, v_me, left(coalesce(p_note, ''), 200)) returning * into q;
  return to_jsonb(q);
end;
$$;

-- Asientos de un cupo que siguen apartados (sin vender) en este momento.
create or replace function public.bol_offline_free(q bol_offline_quotas) returns text[] language sql stable security definer set search_path = public as
$$ select coalesce(array_agg(r.seat order by r.seat), '{}') from reservations r where r.code = q.code and r.source = 'contingencia' and r.status = 'confirmada'; $$;

-- Lo que el equipo guarda antes del corte: su sesión, la caja, los cupos con el mapa y la tarifa de cada salida.
create or replace function public.bol_offline_package(p_device uuid) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_ctx jsonb := public.bol_ctx(true); dv bol_devices; v_hours int := greatest(1, least(coalesce((public.bol_cfg() ->> 'offlineHours')::int, 12), 48));
begin
  select * into dv from bol_devices where id = p_device and active;
  if not found or dv.window_id::text <> v_ctx ->> 'window_id' then raise exception 'PERMISO:Este equipo no está registrado en tu ventanilla.'; end if;
  update bol_devices set last_seen_at = now() where id = dv.id;
  return jsonb_build_object('device', dv.id, 'device_name', dv.name, 'window_id', dv.window_id, 'window', v_ctx ->> 'window', 'boleteria', v_ctx ->> 'boleteria',
    'seller', auth.uid(), 'seller_name', v_ctx ->> 'name', 'caja', v_ctx ->> 'caja', 'prepared_at', now(), 'valid_until', now() + make_interval(hours => v_hours),
    'enabled', coalesce((public.bol_cfg() ->> 'offlineEnabled')::boolean, false),
    'methods', coalesce(public.bol_cfg() -> 'offlineMethods', '["efectivo"]'::jsonb),
    'quotas', coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'code', q.code, 'route', q.route_id, 'date', q.trip_date, 'time', q.trip_time,
        'from', q.from_idx, 'to', q.to_idx, 'from_name', public.bol_place(public.bol_route(q.route_id), q.from_idx), 'to_name', public.bol_place(public.bol_route(q.route_id), q.to_idx),
        'board', public.bol_offset(public.bol_route(q.route_id), q.trip_time, q.from_idx), 'seats', to_jsonb(public.bol_offline_free(q)),
        'fare', public.bol_fare(public.bol_route(q.route_id), q.from_idx, q.to_idx), 'map', public.bol_seatmap(q.route_id, q.trip_date, q.trip_time)) order by q.trip_date, q.trip_time)
      from bol_offline_quotas q where q.device_id = dv.id and q.status = 'activo'), '[]'::jsonb));
end;
$$;

-- Recibe las ventas hechas sin internet. Cada venta trae su identificador (único entre equipos): si llega dos veces,
-- se reconoce y se devuelve lo mismo, sin otro boleto ni otro movimiento de caja. Lo que no concilia queda para revisar:
-- no se descarta y nunca se cambia de asiento en silencio. El cobro va a la caja del operador que vendió.
create or replace function public.bol_offline_sync(p_device uuid, p_sales jsonb) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); dv bol_devices; s jsonb; v_id uuid; o bol_offline_sales; q bol_offline_quotas; cs bol_cash_sessions;
  r reservations; v_route jsonb; v_fare numeric; v_price numeric; v_why text; v_code text; t tickets; v_out jsonb := '[]'::jsonb; v_seller uuid; v_methods jsonb;
begin
  select * into dv from bol_devices where id = p_device;
  if not found then raise exception 'DATOS:Ese equipo no está registrado.'; end if;
  if not (v_me ->> 'admin')::boolean and not exists (select 1 from bol_window_users where window_id = dv.window_id and user_id = auth.uid()) then
    raise exception 'PERMISO:Este equipo es de una ventanilla donde no estás asignado.';
  end if;
  if jsonb_typeof(p_sales) <> 'array' or jsonb_array_length(p_sales) > 200 then raise exception 'DATOS:Lista de ventas inválida.'; end if;
  v_methods := coalesce(public.bol_cfg() -> 'offlineMethods', '["efectivo"]'::jsonb);
  update bol_devices set last_seen_at = now() where id = dv.id;
  for s in select * from jsonb_array_elements(p_sales) loop
    v_id := (s ->> 'id')::uuid;
    select * into o from bol_offline_sales where id = v_id;
    if found then  -- ya había llegado: misma respuesta, nada nuevo
      v_out := v_out || jsonb_build_object('id', o.id, 'status', o.status, 'reason', o.reason, 'sale', o.sale_code, 'ticket', o.ticket_code, 'again', true);
      continue;
    end if;
    v_why := null; v_code := null; t := null;
    begin
      select * into q from bol_offline_quotas where id = (s ->> 'quota')::uuid and device_id = dv.id;
      if not found then raise exception 'REVISION:El cupo de esa venta no es de este equipo.'; end if;
      v_seller := (s ->> 'seller')::uuid;
      select * into cs from bol_cash_sessions where id = (s ->> 'caja')::uuid and user_id = v_seller and window_id = dv.window_id;
      if not found then raise exception 'REVISION:La caja de esa venta no coincide con el operador y la ventanilla del equipo.'; end if;
      if not (q.seats @> array[s ->> 'seat']) then raise exception 'REVISION:El asiento % no estaba en el cupo de este equipo.', s ->> 'seat'; end if;
      select * into r from reservations where code = q.code and seat = s ->> 'seat' and source = 'contingencia' and status = 'confirmada' for update;
      if not found then raise exception 'REVISION:El asiento % ya no estaba apartado para este equipo (otra venta sin internet o se liberó el cupo).', s ->> 'seat'; end if;
      if not (v_methods ? (s ->> 'method')) then raise exception 'REVISION:El medio de pago % no está admitido sin internet: no se registra como cobrado.', s ->> 'method'; end if;
      v_route := public.bol_route(q.route_id);
      v_fare := public.bol_fare(v_route, q.from_idx, q.to_idx);
      v_price := (s ->> 'price')::numeric;
      if v_fare is null or v_price is null or v_price <> v_fare then raise exception 'REVISION:El precio cobrado (%) no coincide con la tarifa publicada (%).', coalesce(v_price::text, '—'), coalesce(v_fare::text, 'sin tarifa'); end if;
      if (s ->> 'doc') is not null and btrim(s ->> 'doc') <> '' and btrim(s ->> 'doc') !~ '^[A-Za-z0-9.-]{5,20}$' then raise exception 'REVISION:El documento cargado no es válido.'; end if;
      v_code := public.bol_short_code('PB');
      update reservations set code = v_code, source = 'boleteria', passenger_name = coalesce(nullif(left(btrim(coalesce(s ->> 'name', '')), 80), ''), 'Pasajero'),
             passenger_doc = left(btrim(coalesce(s ->> 'doc', '')), 20), fare = v_fare, sold_by = v_seller, offline_ref = v_id::text,
             window_id = dv.window_id, cash_session_id = cs.id,
             note = 'Vendido sin internet en ' || dv.name || ' (' || to_char(((s ->> 'sold_at')::timestamptz) at time zone 'America/Argentina/Jujuy', 'DD/MM HH24:MI') || ')'
       where id = r.id;
      insert into payments (code, kind, amount, method, note, boleteria, window_id, cash_session_id, created_by)
      values (v_code, 'cobro', v_fare, 'efectivo', 'Venta sin internet · ' || dv.name || ' · ' || public.bol_name(v_seller), cs.boleteria, dv.window_id, cs.id, v_seller);
      t := public.ticket_issue(r.id, v_fare, 'efectivo', cs.boleteria);
      update tickets set issued_by = v_seller, issued_at = least((s ->> 'sold_at')::timestamptz, now()), local_ref = left(s ->> 'local_ref', 40) where id = t.id returning * into t;
      insert into bol_offline_sales (id, local_ref, device_id, quota_id, seller, cash_session_id, seat, passenger_name, passenger_doc, method, price, sold_at, received_by, status, sale_code, ticket_code)
      values (v_id, left(s ->> 'local_ref', 40), dv.id, q.id, v_seller, cs.id, s ->> 'seat', coalesce(s ->> 'name', ''), coalesce(s ->> 'doc', ''), s ->> 'method', v_price,
              least((s ->> 'sold_at')::timestamptz, now()), auth.uid(), 'registrada', v_code, t.code);
      v_out := v_out || jsonb_build_object('id', v_id, 'status', 'registrada', 'sale', v_code, 'ticket', t.code, 'local_ref', s ->> 'local_ref');
    exception when others then
      v_why := regexp_replace(sqlerrm, '^[A-Z_]+:', '');
      -- queda registrada PARA REVISAR, con todo lo que trajo el equipo (no se descarta). El asiento no se mueve.
      insert into bol_offline_sales (id, local_ref, device_id, quota_id, seller, cash_session_id, seat, passenger_name, passenger_doc, method, price, sold_at, received_by, status, reason)
      values (v_id, left(coalesce(s ->> 'local_ref', v_id::text), 40), dv.id, coalesce((select id from bol_offline_quotas where id = (s ->> 'quota')::uuid), (select id from bol_offline_quotas where device_id = dv.id order by assigned_at desc limit 1)),
              coalesce((s ->> 'seller')::uuid, auth.uid()), coalesce((s ->> 'caja')::uuid, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(s ->> 'seat', ''),
              coalesce(s ->> 'name', ''), coalesce(s ->> 'doc', ''), coalesce(s ->> 'method', ''), (s ->> 'price')::numeric,
              least(coalesce((s ->> 'sold_at')::timestamptz, now()), now()), auth.uid(), 'revision', v_why)
      on conflict (id) do nothing;
      v_out := v_out || jsonb_build_object('id', v_id, 'status', 'revision', 'reason', v_why, 'local_ref', s ->> 'local_ref');
    end;
  end loop;
  return v_out;
end;
$$;

-- Conciliar un cupo: el equipo informa TODAS las ventas que hizo con ese cupo. Si todas ya llegaron, los asientos que no se
-- vendieron vuelven a la venta. Si falta alguna, no se libera nada. Los asientos en revisión quedan apartados.
create or replace function public.bol_offline_reconcile(p_quota uuid, p_sales uuid[]) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me jsonb := public.bol_seller(); q bol_offline_quotas; v_missing int; v_rel text[];
begin
  select * into q from bol_offline_quotas where id = p_quota for update;
  if not found then raise exception 'DATOS:No existe ese cupo.'; end if;
  if not (v_me ->> 'admin')::boolean and not exists (select 1 from bol_window_users where window_id = q.window_id and user_id = auth.uid()) then
    raise exception 'PERMISO:Ese cupo es de una ventanilla donde no estás asignado.';
  end if;
  if q.status <> 'activo' then return to_jsonb(q); end if;
  select count(*) into v_missing from unnest(coalesce(p_sales, '{}')) x where not exists (select 1 from bol_offline_sales o where o.id = x and o.quota_id = q.id);
  if v_missing > 0 then raise exception 'ESTADO:Faltan subir % venta(s) de este cupo: no se libera ningún asiento.', v_missing; end if;
  if (select count(*) from bol_offline_sales o where o.quota_id = q.id) <> cardinality(coalesce(p_sales, '{}')) then
    raise exception 'ESTADO:El equipo y la base no tienen las mismas ventas de este cupo: queda para que lo resuelva la administración.';
  end if;
  with x as (
    update reservations set status = 'cancelada', released_at = now()
     where code = q.code and source = 'contingencia' and status = 'confirmada'
       and seat not in (select o.seat from bol_offline_sales o where o.quota_id = q.id and o.status = 'revision' and o.resolved_at is null)
    returning seat)
  select coalesce(array_agg(seat order by seat), '{}') into v_rel from x;
  update bol_offline_quotas set status = 'conciliado', reconciled_at = now(), reconciled_by = auth.uid(), released_seats = v_rel where id = q.id returning * into q;
  return to_jsonb(q);
end;
$$;

-- Un equipo que no vuelve: lo resuelve un responsable (no vence solo). Libera lo que quedó apartado y deja la nota.
create or replace function public.bol_offline_resolve(p_quota uuid, p_note text) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('boleteria.contingencia'); q bol_offline_quotas; v_rel text[];
begin
  if length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'DATOS:Contá qué pasó con el equipo y por qué se liberan los asientos.'; end if;
  select * into q from bol_offline_quotas where id = p_quota for update;
  if not found or q.status <> 'activo' then raise exception 'ESTADO:Ese cupo ya está conciliado o resuelto.'; end if;
  with x as (update reservations set status = 'cancelada', released_at = now() where code = q.code and source = 'contingencia' and status = 'confirmada' returning seat)
  select coalesce(array_agg(seat order by seat), '{}') into v_rel from x;
  update bol_offline_quotas set status = 'resuelto', reconciled_at = now(), reconciled_by = v_me, released_seats = v_rel, note = btrim(note || ' · ' || btrim(p_note), ' ·') where id = q.id returning * into q;
  return to_jsonb(q);
end;
$$;

create or replace function public.bol_offline_review_close(p_sale uuid, p_note text) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('boleteria.contingencia'); o bol_offline_sales;
begin
  if length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'DATOS:Contá cómo se resolvió.'; end if;
  update bol_offline_sales set resolved_at = now(), resolved_by = v_me, resolution = btrim(p_note) where id = p_sale and status = 'revision' and resolved_at is null returning * into o;
  if not found then raise exception 'ESTADO:Esa venta no está en revisión.'; end if;
  return to_jsonb(o);
end;
$$;

create or replace function public.bol_offline_overview() returns jsonb language plpgsql stable security definer set search_path = public as
$$
begin
  if not public.has_any_perm(array['boleteria.contingencia', 'boleteria.ventas']) then raise exception 'PERMISO:Tu usuario no puede ver la contingencia.'; end if;
  return jsonb_build_object('enabled', coalesce((public.bol_cfg() ->> 'offlineEnabled')::boolean, false),
    'devices', coalesce((select jsonb_agg(to_jsonb(d) || jsonb_build_object('window', w.name, 'registered_by_name', public.bol_name(d.registered_by)) order by w.name, d.name)
                         from bol_devices d join bol_windows w on w.id = d.window_id), '[]'::jsonb),
    'quotas', coalesce((select jsonb_agg(to_jsonb(q) || jsonb_build_object('free', to_jsonb(public.bol_offline_free(q)),
                          'sold', (select count(*) from bol_offline_sales o where o.quota_id = q.id and o.status = 'registrada'),
                          'review', (select count(*) from bol_offline_sales o where o.quota_id = q.id and o.status = 'revision' and o.resolved_at is null)) order by q.assigned_at desc)
                         from bol_offline_quotas q where q.status = 'activo' or q.assigned_at > now() - interval '15 days'), '[]'::jsonb),
    'review', coalesce((select jsonb_agg(to_jsonb(o) || jsonb_build_object('seller_name', public.bol_name(o.seller)) order by o.received_at desc)
                         from bol_offline_sales o where o.status = 'revision' and o.resolved_at is null), '[]'::jsonb));
end;
$$;

-- 10) PERMISOS DE LAS FUNCIONES -------------------------------------------------------------------------------
-- Internas: nadie las llama desde afuera.
revoke all on function public.bol_route(text), public.bol_cfg(), public.bol_offer_error(jsonb, text, int, int, text), public.bol_seatmap(text, date, text),
  public.bol_valid_seats(text, date, text), public.bol_check_seats(text, date, text, text[]), public.bol_short_code(text), public.bol_name(uuid),
  public.bol_ctx(boolean, text), public.bol_cash_totals(uuid), public.bol_cash_json(bol_cash_sessions), public.bol_discount_expire(),
  public.bol_discount_row(uuid), public.coach_json(coaches), public.trip_assignment_json(trip_assignments), public.bol_offline_free(bol_offline_quotas),
  public.coach_check(int, jsonb), public.coach_seats(jsonb) from public, anon, authenticated;
-- Las de la boletería y la gestión (cada una controla adentro quién puede).
revoke all on function public.bol_sell(text, date, text, int, int, text[], jsonb, numeric, text, text, text, uuid), public.bol_issue(text), public.bol_cancel_pending(text),
  public.bol_void(text, text), public.bol_reprint(text), public.bol_day(date, text), public.bol_me(), public.bol_print_log(text[], text, boolean, text),
  public.bol_history(text, date, date, uuid, uuid, int), public.bol_trip_state(text, date, text), public.bol_block(text, date, text, int, int, text[], text),
  public.bol_unblock(uuid[], text), public.bol_window_save(uuid, text, text, boolean), public.bol_window_assign(uuid, uuid, boolean), public.bol_windows_list(),
  public.bol_cash_open(uuid, numeric), public.bol_cash_current(), public.bol_cash_close(numeric, text), public.bol_cash_list(date, date, uuid, uuid), public.bol_cash_detail(uuid),
  public.bol_discount_request(text, date, text, int, int, text[], text), public.bol_discount_mine(), public.bol_discount_cancel(uuid),
  public.bol_discount_list(date, date, uuid, text), public.bol_discount_decide(uuid, boolean, text, numeric, text, int), public.bol_discount_reissue(uuid),
  public.bol_discount_revoke(uuid, text), public.bol_discount_unlock(text), public.coach_list(), public.coach_save(text, int, jsonb, text, text, boolean),
  public.coach_validate(text, boolean), public.trip_assign(text, date, text, text, text, text, text, boolean), public.trip_assign_resolve(uuid, text),
  public.trip_assignments_list(date, date, boolean), public.bol_device_register(uuid, text), public.bol_offline_assign(uuid, text, date, text, text[], int, text),
  public.bol_offline_package(uuid), public.bol_offline_sync(uuid, jsonb), public.bol_offline_reconcile(uuid, uuid[]), public.bol_offline_resolve(uuid, text),
  public.bol_offline_review_close(uuid, text), public.bol_offline_overview(), public.quota_assign(text, date, text, text, int, text[], text) from public, anon;
grant execute on function public.bol_sell(text, date, text, int, int, text[], jsonb, numeric, text, text, text, uuid), public.bol_issue(text), public.bol_cancel_pending(text),
  public.bol_void(text, text), public.bol_reprint(text), public.bol_day(date, text), public.bol_me(), public.bol_print_log(text[], text, boolean, text),
  public.bol_history(text, date, date, uuid, uuid, int), public.bol_trip_state(text, date, text), public.bol_block(text, date, text, int, int, text[], text),
  public.bol_unblock(uuid[], text), public.bol_window_save(uuid, text, text, boolean), public.bol_window_assign(uuid, uuid, boolean), public.bol_windows_list(),
  public.bol_cash_open(uuid, numeric), public.bol_cash_current(), public.bol_cash_close(numeric, text), public.bol_cash_list(date, date, uuid, uuid), public.bol_cash_detail(uuid),
  public.bol_discount_request(text, date, text, int, int, text[], text), public.bol_discount_mine(), public.bol_discount_cancel(uuid),
  public.bol_discount_list(date, date, uuid, text), public.bol_discount_decide(uuid, boolean, text, numeric, text, int), public.bol_discount_reissue(uuid),
  public.bol_discount_revoke(uuid, text), public.bol_discount_unlock(text), public.coach_list(), public.coach_save(text, int, jsonb, text, text, boolean),
  public.coach_validate(text, boolean), public.trip_assign(text, date, text, text, text, text, text, boolean), public.trip_assign_resolve(uuid, text),
  public.trip_assignments_list(date, date, boolean), public.bol_device_register(uuid, text), public.bol_offline_assign(uuid, text, date, text, text[], int, text),
  public.bol_offline_package(uuid), public.bol_offline_sync(uuid, jsonb), public.bol_offline_reconcile(uuid, uuid[]), public.bol_offline_resolve(uuid, text),
  public.bol_offline_review_close(uuid, text), public.bol_offline_overview(), public.quota_assign(text, date, text, text, int, text[], text) to authenticated;
-- La web pública reserva y ve los asientos como siempre.
grant execute on function public.book_seats(text, date, text, int, int, text[], jsonb, text, text) to anon, authenticated;
-- funciones puras que usan las demás (no muestran datos)
grant execute on function public.bol_place(jsonb, int), public.bol_last_idx(jsonb), public.bol_pre_count(jsonb), public.bol_offset(jsonb, text, int), public.bol_fare(jsonb, int, int),
  public.bol_discount_norm(text), public.bol_sees_window(jsonb, uuid, text, uuid) to authenticated;

-- 11) AUDITORÍA ---------------------------------------------------------------------------------------------
-- Las tablas nuevas entran en la auditoría general (si ya está instalada).
do $$
begin
  if to_regprocedure('public.audit_attach_all()') is not null then perform public.audit_attach_all(); end if;
end $$;
