-- =====================================================================================
--  PANAMERICANO · VOLVER ATRÁS la actualización 2026-12-14 (operación de boletería)
--  Solo si hace falta deshacer actualizar-2026-12-14-boleteria-operacion.sql. Necesita el respaldo
--  respaldo_20261214 que deja respaldar-2026-12-14-antes-de-boleteria.sql (tomado ANTES de la actualización).
--  Pegar TODO en Supabase > SQL Editor > Run. Una sola transacción: o hace todo o no hace nada.
--  Si también se publicó el cotejo de horarios, volver el contenido de la web desde Panel → Historial (o apagar
--  «Solo directos» en Panel → Reservas): este archivo no toca los horarios.
--
--  Qué hace, sin borrar datos:
--    1. Copia a respaldo_20261214.revertido_<tabla>_<fecha> todo lo cargado en las tablas nuevas (ventanillas, cajas,
--       impresiones, bloqueos, descuentos, coches, diagramación, equipos y ventas sin internet) y lo que se saca de
--       los permisos.
--    2. Los asientos BLOQUEADOS y APARTADOS para vender sin internet (no son ventas) se liberan: quedan como
--       reservas canceladas con la nota «liberado al volver atrás», copiadas antes. Ventas, cobros y boletos no se tocan.
--    3. Vuelven las funciones con el texto y los permisos del respaldo; se borran las funciones y tablas nuevas.
--    4. Vuelven las reglas de reservas si ninguna fila las contradice. Si hubo bloqueos o ventas desde Perico, quedan
--       las reglas nuevas (aceptan también esos canales y paradas), que no molestan a la web anterior.
--    5. Las columnas nuevas (ventanilla, caja, descuento, número local) quedan en las tablas: no se borran para no
--       perder qué ventanilla y qué caja vendió cada boleto. La web anterior no las usa.
-- =====================================================================================
begin;

do $rev$
declare r record; v_sfx text := to_char(clock_timestamp(), 'YYYYMMDD_HH24MISS'); v_n int; a text;
  v_new text[] := array['bol_offline_sales', 'bol_offline_quotas', 'bol_devices', 'bol_sale_discounts', 'bol_discount_events', 'bol_discount_codes',
                        'bol_discount_requests', 'bol_seat_blocks', 'ticket_prints', 'bol_cash_sessions', 'bol_window_users', 'bol_windows',
                        'trip_assignments', 'coaches'];
  v_perms text[] := array['boleteria.descuentos', 'boleteria.contingencia', 'servicios.coches', 'servicios.diagrama'];
begin
  if to_regclass('respaldo_20261214._functions') is null then
    raise exception 'No está el respaldo respaldo_20261214: no se puede volver atrás con este archivo. No se cambió nada.';
  end if;

  -- 1) copia de lo cargado en las tablas nuevas y de los permisos nuevos
  foreach a in array v_new loop
    if to_regclass('public.' || a) is not null then
      execute format('create table respaldo_20261214.%I as table public.%I', 'revertido_' || a || '_' || v_sfx, a);
      execute format('revoke all on respaldo_20261214.%I from public, anon, authenticated', 'revertido_' || a || '_' || v_sfx);
    end if;
  end loop;
  execute format('create table respaldo_20261214.%I as select * from public.reservations where source in (''bloqueo'', ''contingencia'')', 'revertido_reservas_liberadas_' || v_sfx);
  execute format('create table respaldo_20261214.%I as select * from public.acc_role_permissions where perm = any(%L)', 'revertido_acc_role_permissions_' || v_sfx, v_perms);
  if to_regclass('public.acc_user_overrides') is not null then
    execute format('create table respaldo_20261214.%I as select * from public.acc_user_overrides where perm = any(%L)', 'revertido_acc_user_overrides_' || v_sfx, v_perms);
    delete from public.acc_user_overrides where perm = any(v_perms);
  end if;
  delete from public.acc_role_permissions where perm = any(v_perms);
  delete from public.acc_permissions where key = any(v_perms);

  -- 2) bloqueos y apartados: se liberan (no son ventas)
  update public.reservations set status = 'cancelada',
         note = case when btrim(note) = '' then '' else note || ' · ' end || 'liberado al volver atrás la actualización de boletería'
   where source in ('bloqueo', 'contingencia') and status <> 'cancelada';

  -- 3) funciones: fuera las nuevas, vuelven las de antes con sus permisos
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prokind = 'f'
              and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
              and not exists (select 1 from respaldo_20261214._functions f where f.signature = p.oid::regprocedure::text) loop
    execute format('drop function %s cascade', r.sig);
  end loop;
  for r in select f.* from respaldo_20261214._functions f
            where not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                               where n.nspname = 'public' and p.oid::regprocedure::text = f.signature and md5(pg_get_functiondef(p.oid)) = f.hash) loop
    begin
      execute r.definition;
    exception when invalid_function_definition then   -- cambió lo que devuelve: se borra la nueva y vuelve la anterior
      execute format('drop function %s', r.signature);
      execute r.definition;
    end;
    execute format('revoke all on function %s from public, anon, authenticated, service_role', r.signature);
    for a in select x from unnest(coalesce(r.acl, array[]::text[])) x loop
      -- cada permiso guardado es «rol=X/dueño»: se vuelve a dar ejecutar a ese rol (vacío = public)
      if split_part(a, '=', 2) like 'X%' then
        execute format('grant execute on function %s to %s', r.signature,
                       case when split_part(a, '=', 1) = '' then 'public' else quote_ident(split_part(a, '=', 1)) end);
      end if;
    end loop;
    if r.acl is null then execute format('grant execute on function %s to public', r.signature); end if;
  end loop;

  -- tablas nuevas (ya copiadas en el paso 1)
  foreach a in array v_new loop
    execute format('drop table if exists public.%I cascade', a);
  end loop;

  -- 4) reglas de reservas: vuelven si ninguna fila las contradice
  for r in select * from respaldo_20261214._constraints loop
    begin
      execute format('alter table %s drop constraint if exists %I', r.tbl, r.conname);
      execute format('alter table %s add constraint %I %s', r.tbl, r.conname, r.definition);
    exception when check_violation then
      raise notice 'La regla % de % queda como la dejó la actualización: hay filas que la necesitan.', r.conname, r.tbl;
    end;
  end loop;
end
$rev$;

-- control: las funciones de public tienen que ser exactamente las del respaldo (si no, la transacción se cancela)
do $chk$
declare v_faltan int; v_sobran int;
begin
  select count(*) into v_faltan from respaldo_20261214._functions f
   where not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                      where n.nspname = 'public' and p.oid::regprocedure::text = f.signature and md5(pg_get_functiondef(p.oid)) = f.hash);
  select count(*) into v_sobran from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind = 'f' and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
     and not exists (select 1 from respaldo_20261214._functions f where f.signature = p.oid::regprocedure::text);
  if v_faltan > 0 or v_sobran > 0 then
    raise exception 'Volver atrás no quedó igual al respaldo (faltan %, sobran % funciones). No se cambió nada.', v_faltan, v_sobran;
  end if;
end
$chk$;

commit;
