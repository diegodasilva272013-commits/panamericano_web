-- =====================================================================================
--  PANAMERICANO · ACTUALIZACIÓN 2026-12-13b: auditoría de todos los cambios en la base
--  Va DESPUÉS de actualizar-2026-12-13-usuarios-y-permisos.sql (usa sus permisos).
--  Pegar TODO este archivo en: Supabase > SQL Editor > New query > Run. Se puede volver a ejecutar.
--
--  Qué hace:
--    · Crea public.audit_log: una fila por cada alta, cambio o baja en cualquier tabla del sistema
--      (reservas, cobros, gastos, pagos online, boletos, avisos, flota, la web, usuarios y permisos…).
--      Guarda cuándo, quién (o desde dónde: la web, el servidor de pagos, la base), qué tabla, qué fila,
--      y los datos de antes y de después (en un cambio, solo lo que cambió).
--    · Registra también los inicios de sesión, altas, bloqueos, cambios de contraseña y bajas de cuentas
--      (sin guardar nunca la contraseña).
--    · Agrega el permiso "Ver la auditoría" (auditoria.ver) y se lo da al perfil Administración completa.
--      Los administradores generales lo tienen siempre.
--    · La pantalla ERP > Auditoría lee el registro con public.audit_list (filtros por fecha, tabla, acción,
--      persona, origen y texto). Nadie puede escribir, cambiar ni borrar el registro desde la aplicación.
--
--  Lo que NO cambia: no borra ni cambia ninguna fila existente, ni las reglas (RLS) de las tablas.
--  Si algo falla al registrar, la operación de la persona sigue igual (queda un aviso en los registros de Postgres).
--
--  Tablas que NO se auditan a propósito (no son cambios hechos por personas y llenarían el registro):
--    gps_positions, vehicle_state, gps_unknown_devices (lo que mandan los GPS cada pocos segundos)
--    y site_content_history (ya es la copia de cada cambio de la web, que sí se audita en site_content).
--  Para sumarlas: select public.audit_attach('gps_positions');
--  Una tabla nueva se suma con: select public.audit_attach_all();
--  Volver atrás: supabase/revertir-2026-12-13b-auditoria.sql (no borra el registro: lo guarda aparte).
-- =====================================================================================

-- 1) EL REGISTRO ---------------------------------------------------------------------------------------
create table if not exists public.audit_log (
  id      bigint generated always as identity primary key,
  at      timestamptz not null default clock_timestamp(),
  tx      bigint not null default txid_current(),                 -- mismo número = misma operación (una venta toca varias tablas)
  tabla   text not null,
  accion  text not null check (accion in ('alta', 'cambio', 'baja')),
  fila    text,                                                    -- la clave de la fila (id, código…)
  actor   uuid,                                                    -- la persona, si se sabe
  via     text not null,                                           -- usuario | web | servidor | cuentas | base
  origen  text not null default '',                                -- qué llamó (por ejemplo /rpc/pay_register)
  antes   jsonb,
  despues jsonb
);
create index if not exists audit_log_at_idx on public.audit_log (at desc);
create index if not exists audit_log_tabla_idx on public.audit_log (tabla, at desc);
create index if not exists audit_log_actor_idx on public.audit_log (actor, at desc);
alter table public.audit_log enable row level security;
-- nadie lo escribe, cambia ni borra directo (tampoco el servidor con la clave de servicio): se escribe solo,
-- con los disparadores, y se lee con audit_list. El servidor solo puede leerlo.
revoke all on public.audit_log from public, anon, authenticated, service_role;
grant select on public.audit_log to service_role;

-- 2) QUIÉN HIZO EL CAMBIO ------------------------------------------------------------------------------
-- La persona que está conectada (ERP, boletería, a bordo); si el pedido viene del servidor (clave de servicio),
-- la persona que el servidor dice en el encabezado x-actor (api/users.js y api/staff.js lo mandan). Ese encabezado
-- solo vale cuando el pedido trae la clave de servicio: desde el navegador nadie puede hacerse pasar por otro.
create or replace function public.audit_who(out actor uuid, out via text, out origen text) language plpgsql stable security definer set search_path = public as
$$
declare v_claims jsonb; v_role text; v_x text;
begin
  begin v_claims := nullif(current_setting('request.jwt.claims', true), '')::jsonb; exception when others then v_claims := null; end;
  v_role := v_claims ->> 'role';
  actor := auth.uid();
  if actor is null and v_role = 'service_role' then
    begin v_x := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-actor'; exception when others then v_x := null; end;
    if v_x ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then actor := v_x::uuid; end if;
  end if;
  via := case
    when v_role = 'authenticated' then 'usuario'
    when v_role = 'anon' then 'web'
    when v_role = 'service_role' then 'servidor'
    when session_user::text = 'supabase_auth_admin' then 'cuentas'
    else 'base' end;
  origen := left(coalesce(nullif(current_setting('request.path', true), ''), ''), 120);
end;
$$;

-- 3) EL DISPARADOR DE CADA TABLA ----------------------------------------------------------------------
-- Argumentos: 1) columnas de la clave separadas por coma; 2) columnas que no se copian (por ejemplo una clave secreta).
create or replace function public.audit_row() returns trigger language plpgsql security definer set search_path = public as
$$
declare v_old jsonb; v_new jsonb; v_a jsonb; v_d jsonb; k text; v_pk text[]; v_mask text[]; v_fila text; w record;
begin
  begin
    v_pk := string_to_array(coalesce(nullif(TG_ARGV[0], ''), 'id'), ',');
    v_mask := case when TG_NARGS > 1 and TG_ARGV[1] <> '' then string_to_array(TG_ARGV[1], ',') else '{}'::text[] end;
    if TG_OP <> 'INSERT' then v_old := to_jsonb(OLD); end if;
    if TG_OP <> 'DELETE' then v_new := to_jsonb(NEW); end if;
    if TG_OP = 'UPDATE' then
      select jsonb_object_agg(o.key, o.value), jsonb_object_agg(o.key, v_new -> o.key) into v_a, v_d
        from jsonb_each(v_old) o where (v_new -> o.key) is distinct from o.value;
      -- se guardó igual: no cambió nada (o solo la hora de "actualizado", que la tabla pone sola al guardar)
      if v_a is null or (v_a - 'updated_at') = '{}'::jsonb then return null; end if;
    else
      v_a := v_old; v_d := v_new;
    end if;
    foreach k in array v_mask loop
      if v_a ? k then v_a := jsonb_set(v_a, array[k], '"(oculto)"'); end if;
      if v_d ? k then v_d := jsonb_set(v_d, array[k], '"(oculto)"'); end if;
    end loop;
    select string_agg(coalesce(coalesce(v_new, v_old) ->> c, ''), ' / ') into v_fila from unnest(v_pk) c;
    select * into w from public.audit_who();
    insert into audit_log (tabla, accion, fila, actor, via, origen, antes, despues)
    values (TG_TABLE_NAME, case TG_OP when 'INSERT' then 'alta' when 'UPDATE' then 'cambio' else 'baja' end, v_fila, w.actor, w.via, w.origen, v_a, v_d);
  exception when others then
    raise warning 'auditoria: no se pudo registrar % en %: %', TG_OP, TG_TABLE_NAME, sqlerrm;
  end;
  return null;
end;
$$;

-- 4) CUENTAS (auth.users): solo lo que sirve y nunca la contraseña ------------------------------------
create or replace function public.audit_auth_user() returns trigger language plpgsql security definer set search_path = public as
$$
declare v_o jsonb; v_n jsonb; v_a jsonb; v_d jsonb; w record; v_actor uuid; v_via text;
begin
  begin
    if TG_OP <> 'INSERT' then v_o := jsonb_build_object('email', OLD.email, 'telefono', OLD.phone, 'bloqueado_hasta', OLD.banned_until, 'borrada', OLD.deleted_at, 'ultimo_ingreso', OLD.last_sign_in_at); end if;
    if TG_OP <> 'DELETE' then v_n := jsonb_build_object('email', NEW.email, 'telefono', NEW.phone, 'bloqueado_hasta', NEW.banned_until, 'borrada', NEW.deleted_at, 'ultimo_ingreso', NEW.last_sign_in_at); end if;
    if TG_OP = 'UPDATE' then
      select jsonb_object_agg(o.key, o.value), jsonb_object_agg(o.key, v_n -> o.key) into v_a, v_d
        from jsonb_each(v_o) o where (v_n -> o.key) is distinct from o.value;
      if OLD.encrypted_password is distinct from NEW.encrypted_password then
        v_a := coalesce(v_a, '{}'::jsonb) || '{"contrasena": "anterior"}'; v_d := coalesce(v_d, '{}'::jsonb) || '{"contrasena": "cambiada"}';
      end if;
      if v_a is null then return null; end if;
    else
      v_a := v_o; v_d := v_n;
    end if;
    select * into w from public.audit_who();
    v_actor := w.actor; v_via := w.via;
    -- un inicio de sesión lo hace la propia persona
    if TG_OP = 'UPDATE' and v_actor is null and v_d ? 'ultimo_ingreso' and (v_d - 'ultimo_ingreso') = '{}'::jsonb then v_actor := NEW.id; v_via := 'cuentas'; end if;
    insert into audit_log (tabla, accion, fila, actor, via, origen, antes, despues)
    values ('auth.users', case TG_OP when 'INSERT' then 'alta' when 'UPDATE' then 'cambio' else 'baja' end, coalesce(NEW.id, OLD.id)::text, v_actor, v_via, w.origen, v_a, v_d);
  exception when others then
    raise warning 'auditoria: no se pudo registrar % en auth.users: %', TG_OP, sqlerrm;
  end;
  return null;
end;
$$;

-- 5) QUÉ TABLAS SE AUDITAN -----------------------------------------------------------------------------
create or replace function public.audit_excluded() returns text[] language sql immutable set search_path = public as
$$ select array['audit_log', 'gps_positions', 'vehicle_state', 'gps_unknown_devices', 'site_content_history']; $$;

-- Suma una tabla de public al registro (con su clave y, para ticket_keys, sin copiar la clave secreta).
create or replace function public.audit_attach(p_table text) returns text language plpgsql security definer set search_path = public as
$$
declare v_oid oid := to_regclass('public.' || quote_ident(p_table)); v_pk text; v_mask text;
begin
  if v_oid is null or (select relkind from pg_class where oid = v_oid) <> 'r' then raise exception 'DATOS:No existe la tabla %.', p_table; end if;
  if p_table = 'audit_log' then raise exception 'DATOS:El registro no se audita a sí mismo.'; end if;
  select string_agg(a.attname, ',' order by k.ord) into v_pk
    from pg_index i cross join lateral unnest(i.indkey) with ordinality k(att, ord) join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.att
   where i.indrelid = v_oid and i.indisprimary;
  v_mask := case when p_table = 'ticket_keys' then 'secret' else '' end;
  execute format('drop trigger if exists auditoria on public.%I', p_table);
  execute format('create trigger auditoria after insert or update or delete on public.%I for each row execute function public.audit_row(%L, %L)', p_table, coalesce(v_pk, ''), v_mask);
  return p_table;
end;
$$;

-- Suma todas las tablas de public que todavía no están (menos las excluidas). Devuelve las que sumó.
create or replace function public.audit_attach_all() returns text[] language plpgsql security definer set search_path = public as
$$
declare r record; v_out text[] := '{}';
begin
  for r in select c.relname from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and not (c.relname = any (public.audit_excluded()))
              and not exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'auditoria')
            order by 1 loop
    perform public.audit_attach(r.relname); v_out := v_out || r.relname::text;
  end loop;
  return v_out;
end;
$$;

select public.audit_attach_all();

do $auth$
begin
  if to_regclass('auth.users') is null then return; end if;
  if (select count(*) from information_schema.columns where table_schema = 'auth' and table_name = 'users'
        and column_name in ('email', 'phone', 'banned_until', 'deleted_at', 'last_sign_in_at', 'encrypted_password')) < 6 then
    raise notice 'auditoria: auth.users no tiene las columnas de Supabase; no se auditan las cuentas.'; return;
  end if;
  drop trigger if exists auditoria on auth.users;
  create trigger auditoria after insert or update or delete on auth.users for each row execute function public.audit_auth_user();
exception when insufficient_privilege then
  raise notice 'auditoria: sin permiso para auditar auth.users; las cuentas se ven igual en el registro de usuarios y permisos.';
end $auth$;

-- 6) EL PERMISO ----------------------------------------------------------------------------------------
insert into public.acc_permissions (key, app, area, label, help, requires, sort) values
  ('auditoria.ver', 'erp', 'Administración', 'Ver la auditoría', 'Ve cada cambio que se hizo en la base: quién, cuándo, en qué tabla y qué cambió (reservas, cobros, pagos, boletos, usuarios, la web, la flota y todo lo demás).', '{}', 52)
on conflict (key) do update set app = excluded.app, area = excluded.area, label = excluded.label, help = excluded.help, requires = excluded.requires, sort = excluded.sort;
insert into public.acc_role_permissions (role_id, perm)
select 'administracion', 'auditoria.ver' where exists (select 1 from public.acc_roles where id = 'administracion')
on conflict do nothing;

-- 7) LEER EL REGISTRO (ERP > Auditoría) ----------------------------------------------------------------
-- Tablas sin auditar (que no están en la lista de excluidas): la pantalla las avisa para que nada quede afuera sin saberlo.
create or replace function public.audit_status() returns jsonb language sql stable security definer set search_path = public as
$$
  select jsonb_build_object(
    'auditadas', coalesce((select jsonb_agg(c.relname::text order by c.relname) from pg_class c join pg_trigger t on t.tgrelid = c.oid and t.tgname = 'auditoria'
                            where c.relnamespace = 'public'::regnamespace), '[]'::jsonb)
                 || case when exists (select 1 from pg_trigger t where t.tgname = 'auditoria' and t.tgrelid = to_regclass('auth.users')) then '["auth.users"]'::jsonb else '[]'::jsonb end,
    'excluidas', to_jsonb(public.audit_excluded()),
    'sin_auditar', coalesce((select jsonb_agg(c.relname::text order by c.relname) from pg_class c
                              where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and not (c.relname = any (public.audit_excluded()))
                                and not exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'auditoria')), '[]'::jsonb));
$$;

create or replace function public.audit_list(p_desde timestamptz default null, p_hasta timestamptz default null, p_tabla text default null,
  p_accion text default null, p_actor uuid default null, p_via text default null, p_buscar text default null,
  p_antes_de bigint default null, p_limite int default 200)
returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare
  v_desde timestamptz := coalesce(p_desde, now() - interval '7 days');
  v_hasta timestamptz := coalesce(p_hasta, now());
  v_lim int := greatest(1, least(coalesce(p_limite, 200), 500));
  v_q text := nullif(btrim(coalesce(p_buscar, '')), '');
begin
  perform public.acc_require('auditoria.ver');
  if v_hasta < v_desde then raise exception 'DATOS:La fecha "hasta" es anterior a "desde".'; end if;
  return (
    with f as (
      select a.* from audit_log a
       where a.at >= v_desde and a.at <= v_hasta
         and (p_tabla is null or a.tabla = p_tabla) and (p_accion is null or a.accion = p_accion)
         and (p_actor is null or a.actor = p_actor) and (p_via is null or a.via = p_via)
         and (v_q is null or a.fila ilike '%' || v_q || '%' or a.antes::text ilike '%' || v_q || '%' or a.despues::text ilike '%' || v_q || '%')),
    pg as (select * from f where p_antes_de is null or f.id < p_antes_de order by f.id desc limit v_lim + 1),
    nm as (select actor, nullif(public.acc_actor_name(actor), '') nombre from (select distinct actor from f where actor is not null) x)
    select jsonb_build_object(
      'desde', v_desde, 'hasta', v_hasta,
      'filas', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'at', p.at, 'tx', p.tx, 'tabla', p.tabla, 'accion', p.accion, 'fila', p.fila,
                 'actor', p.actor, 'nombre', nm.nombre, 'via', p.via, 'origen', p.origen, 'antes', p.antes, 'despues', p.despues) order by p.id desc)
               from (select * from pg order by id desc limit v_lim) p left join nm on nm.actor = p.actor), '[]'::jsonb),
      'mas', (select count(*) > v_lim from pg),
      'total', (select count(*) from f),
      'por_accion', coalesce((select jsonb_object_agg(accion, n) from (select accion, count(*) n from f group by 1) x), '{}'::jsonb),
      'por_tabla', coalesce((select jsonb_agg(jsonb_build_object('tabla', tabla, 'n', n) order by n desc, tabla) from (select tabla, count(*) n from f group by 1) x), '[]'::jsonb),
      'por_persona', coalesce((select jsonb_agg(jsonb_build_object('actor', x.actor, 'nombre', nm.nombre, 'via', x.via, 'n', x.n) order by x.n desc)
               from (select actor, via, count(*) n from f group by 1, 2) x left join nm on nm.actor = x.actor), '[]'::jsonb),
      'por_dia', coalesce((select jsonb_agg(jsonb_build_object('dia', d, 'n', n) order by d) from (select (at at time zone 'America/Argentina/Jujuy')::date d, count(*) n from f group by 1) x), '[]'::jsonb),
      'estado', public.audit_status()));
end;
$$;

-- permisos de las funciones: solo audit_list se llama desde el ERP (y controla el permiso adentro)
revoke all on function public.audit_who(), public.audit_row(), public.audit_auth_user(), public.audit_excluded(), public.audit_attach(text),
  public.audit_attach_all(), public.audit_status() from public, anon, authenticated;
grant execute on function public.audit_attach(text), public.audit_attach_all(), public.audit_status() to service_role;
revoke all on function public.audit_list(timestamptz, timestamptz, text, text, uuid, text, text, bigint, int) from public, anon;
grant execute on function public.audit_list(timestamptz, timestamptz, text, text, uuid, text, text, bigint, int) to authenticated, service_role;
