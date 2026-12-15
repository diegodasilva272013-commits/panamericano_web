-- =====================================================================================
--  PANAMERICANO · VENTANILLAS QUE VENDEN PASAJES DE TODAS LAS LOCALIDADES (2026-12-15c)
--  Va después de actualizar-2026-12-15b-descuentos-sin-codigo.sql. Se puede volver a correr. No borra nada ni cambia ventas.
--
--  Pedido de la empresa: la boletería de San Salvador de Jujuy tiene que poder vender cualquier pasaje (que suba en Perico,
--  Tilcara, Humahuaca, La Quiaca, etc.), no solo los que suben en San Salvador.
--
--  Antes: la regla estaba fija en la base. bol_sell y bol_discount_request rechazaban todo pasaje cuya parada de subida no
--  fuera la boletería de la ventanilla («Desde la boletería de X solo se venden pasajes que suben en X»), y la pantalla de
--  boletería solo listaba las salidas que suben en esa boletería.
--  Ahora: cada ventanilla tiene la opción «Vende pasajes de todas las localidades» (bol_windows.sells_all), que la
--  administración prende o apaga en Gestión → Ventanillas (queda en el registro de Usuarios y permisos y en la auditoría).
--  Con la opción prendida, la ventanilla vende pasajes que suben en cualquier parada; la venta, el cobro y la caja quedan
--  en ESA ventanilla (su boletería, su caja, su facturación). No ve ventas, cajas ni historial de otras ventanillas.
--  Con la opción apagada (todas las demás) nada cambia.
--  Se prende en las ventanillas activas de San Salvador de Jujuy (pedido de la empresa del 15/12/2026).
--
--  Se mantiene igual: horarios, salidas directas, tarifas, asientos por coche, descuentos con aprobación, auditoría y permisos.
--  Volver atrás: revertir-2026-12-15c-boleterias-venden-todo.sql.
-- =====================================================================================

begin;

-- 0) RESPALDO: ventanillas y las funciones que cambian, tal como están antes de esta actualización ------------------------
create schema if not exists respaldo_20261215c_venden_todo;
revoke all on schema respaldo_20261215c_venden_todo from public, anon, authenticated;
create table if not exists respaldo_20261215c_venden_todo.bol_windows as select * from public.bol_windows;
create table if not exists respaldo_20261215c_venden_todo.funciones as
  select p.oid::regprocedure::text as firma, pg_get_functiondef(p.oid) as definicion, p.proacl::text as permisos, now() as tomado
    from pg_proc p
   where p.oid in ('public.bol_ctx(boolean,text)'::regprocedure,
                   'public.bol_sell(text,date,text,integer,integer,text[],jsonb,numeric,text,text,text,uuid)'::regprocedure,
                   'public.bol_discount_request(text,date,text,integer,integer,text[],text,numeric)'::regprocedure,
                   'public.bol_windows_list()'::regprocedure)
      or (p.proname = 'bol_window_save' and p.pronamespace = 'public'::regnamespace);

-- 1) LA OPCIÓN POR VENTANILLA ------------------------------------------------------------------------------------------
alter table public.bol_windows add column if not exists sells_all boolean not null default false;
comment on column public.bol_windows.sells_all is
  'true: la ventanilla vende pasajes que suben en cualquier parada (no solo en su boletería). La venta y el cobro quedan en esta ventanilla.';

-- 2) EL CONTEXTO DE QUIEN VENDE avisa si su ventanilla vende todo (lo usan la venta, los descuentos y la pantalla) ----------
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
    return v_me || jsonb_build_object('boleteria', w.boleteria, 'window_id', w.id, 'window', w.name, 'caja', s.id, 'caja_opened_at', s.opened_at,
                                      'sells_all', coalesce(w.sells_all, false));
  end if;
  if p_need_caja then raise exception 'CAJA:Primero abrí tu caja: sin caja abierta no se puede vender, bloquear ni pedir descuentos.'; end if;
  return v_me || jsonb_build_object('caja', null, 'window_id', null, 'window', null);
end;
$$;

-- 3) VENTA y PEDIDO DE DESCUENTO: la regla «solo pasajes que suben en tu boletería» no aplica a una ventanilla que vende todo.
-- Se cambian solo esas condiciones, sobre la definición que está en la base (así no se pisa nada de lo que ya tiene).
do $do$
declare
  v_def text; v_old text; v_new text; v_n int;
  v_cambios text[][] := array[
    -- [función, texto actual, texto nuevo]
    array['public.bol_sell(text,date,text,integer,integer,text[],jsonb,numeric,text,text,text,uuid)',
          $q$  -- cada ventanilla vende los pasajes que suben en su boletería (el guarda vende donde esté el coche)
  if not (v_ctx ->> 'admin')::boolean and not v_guard and lower(btrim(v_from_name)) <> lower(btrim(v_bol)) then$q$,
          $q$  -- cada ventanilla vende los pasajes que suben en su boletería, salvo la que vende pasajes de todas las localidades
  -- (bol_windows.sells_all); el guarda vende donde esté el coche
  if not (v_ctx ->> 'admin')::boolean and not v_guard and not coalesce((v_ctx ->> 'sells_all')::boolean, false) and lower(btrim(v_from_name)) <> lower(btrim(v_bol)) then$q$],
    array['public.bol_sell(text,date,text,integer,integer,text[],jsonb,numeric,text,text,text,uuid)',
          $q$  if (v_ctx ->> 'admin')::boolean and not v_guard and lower(btrim(v_from_name)) <> lower(btrim(v_bol)) and v_win is not null then$q$,
          $q$  if (v_ctx ->> 'admin')::boolean and not v_guard and not coalesce((v_ctx ->> 'sells_all')::boolean, false) and lower(btrim(v_from_name)) <> lower(btrim(v_bol)) and v_win is not null then$q$],
    array['public.bol_discount_request(text,date,text,integer,integer,text[],text,numeric)',
          $q$  if lower(btrim(public.bol_place(v_route, p_from))) <> lower(btrim(v_ctx ->> 'boleteria')) and not (v_ctx ->> 'admin')::boolean then$q$,
          $q$  if lower(btrim(public.bol_place(v_route, p_from))) <> lower(btrim(v_ctx ->> 'boleteria')) and not (v_ctx ->> 'admin')::boolean
     and not coalesce((v_ctx ->> 'sells_all')::boolean, false) then$q$]];
  i int;
begin
  for i in 1 .. array_length(v_cambios, 1) loop
    v_def := pg_get_functiondef(v_cambios[i][1]::regprocedure);
    v_old := v_cambios[i][2]; v_new := v_cambios[i][3];
    if position(v_new in v_def) > 0 then continue; end if;   -- ya aplicado
    v_n := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
    if v_n <> 1 then raise exception '% no tiene la regla esperada una sola vez (la tiene % veces): no se cambia nada', v_cambios[i][1], v_n; end if;
    execute replace(v_def, v_old, v_new);
  end loop;
end;
$do$;

-- 4) GESTIÓN → VENTANILLAS: la lista muestra la opción y guardar la recibe (si no se manda, queda como estaba) ----------------
create or replace function public.bol_windows_list() returns jsonb language plpgsql stable security definer set search_path = public as
$$
declare v_all boolean := public.has_any_perm(array['usuarios.ver', 'boleteria.ventas']);
begin
  if auth.uid() is null then raise exception 'SESION:Tu sesión venció. Volvé a entrar.'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'boleteria', w.boleteria, 'active', w.active, 'sells_all', w.sells_all,
      'users', coalesce((select jsonb_agg(jsonb_build_object('user_id', u.user_id, 'name', public.bol_name(u.user_id)) order by public.bol_name(u.user_id))
                          from bol_window_users u where u.window_id = w.id), '[]'::jsonb),
      'open', (select count(*) from bol_cash_sessions c where c.window_id = w.id and c.closed_at is null)) order by w.boleteria, w.name)
    from bol_windows w
   where v_all or public.has_perm('boleteria.supervisar')
      or (w.active and exists (select 1 from bol_window_users u where u.window_id = w.id and u.user_id = auth.uid()))), '[]'::jsonb);
end;
$$;

-- La versión de 4 datos queda como está (la usa la pantalla actual: no toca la opción). Se agrega la de 5 datos, que la pantalla nueva
-- llama con p_sells_all; como p_sells_all no tiene valor por defecto, no hay ambigüedad entre las dos. No se borra nada.
create or replace function public.bol_window_save(p_id uuid, p_name text, p_boleteria text, p_active boolean, p_sells_all boolean) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('usuarios.administrar'); w bol_windows; v_old bol_windows;
begin
  if length(btrim(coalesce(p_name, ''))) < 2 then raise exception 'DATOS:Escribí el nombre de la ventanilla.'; end if;
  if length(btrim(coalesce(p_boleteria, ''))) < 2 then raise exception 'DATOS:Elegí la boletería de la ventanilla.'; end if;
  if p_id is null then
    insert into bol_windows (name, boleteria, active, created_by, sells_all) values (btrim(p_name), btrim(p_boleteria), coalesce(p_active, true), v_me, coalesce(p_sells_all, false)) returning * into w;
  else
    select * into v_old from bol_windows where id = p_id for update;
    if not found then raise exception 'DATOS:Esa ventanilla no existe.'; end if;
    if v_old.boleteria <> btrim(p_boleteria) and exists (select 1 from bol_cash_sessions where window_id = p_id and closed_at is null) then
      raise exception 'ESTADO:Hay cajas abiertas en esa ventanilla: no se le puede cambiar la boletería.';
    end if;
    update bol_windows set name = btrim(p_name), boleteria = btrim(p_boleteria), active = coalesce(p_active, true), sells_all = coalesce(p_sells_all, sells_all)
     where id = p_id returning * into w;
  end if;
  insert into acc_log (actor, actor_name, action, detail) values (v_me, public.acc_actor_name(v_me), 'ventanilla',
    jsonb_build_object('ventanilla', w.name, 'antes', case when v_old.id is null then null else to_jsonb(v_old) - 'created_by' end, 'despues', to_jsonb(w) - 'created_by'));
  return to_jsonb(w);
exception when unique_violation then raise exception 'DATOS:Ya hay una ventanilla con ese nombre.';
end;
$$;
revoke all on function public.bol_window_save(uuid, text, text, boolean, boolean) from public, anon;
grant execute on function public.bol_window_save(uuid, text, text, boolean, boolean) to authenticated;

-- 5) PEDIDO DE LA EMPRESA: las ventanillas activas de San Salvador de Jujuy venden pasajes de todas las localidades ----------
-- (es un dato, no una regla: la administración lo cambia en Gestión → Ventanillas)
update public.bol_windows set sells_all = true
 where active and not sells_all and lower(btrim(boleteria)) = lower('San Salvador de Jujuy');
insert into acc_log (actor, actor_name, action, detail)
select null, 'Actualización 2026-12-15c', 'ventanilla',
       jsonb_build_object('ventanilla', w.name, 'boleteria', w.boleteria, 'vende_todas_las_localidades', true, 'motivo', 'Pedido de la empresa del 15/12/2026')
  from public.bol_windows w
 where w.sells_all and lower(btrim(w.boleteria)) = lower('San Salvador de Jujuy')
   and not exists (select 1 from acc_log l where l.action = 'ventanilla' and l.actor_name = 'Actualización 2026-12-15c' and l.detail ->> 'ventanilla' = w.name);

commit;
