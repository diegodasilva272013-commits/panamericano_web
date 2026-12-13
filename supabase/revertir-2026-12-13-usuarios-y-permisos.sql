-- =====================================================================================
--  PANAMERICANO · VOLVER ATRÁS la actualización 2026-12-13 (usuarios y permisos)
--  Solo si hace falta deshacer actualizar-2026-12-13-usuarios-y-permisos.sql.
--  Pegar TODO en Supabase > SQL Editor > Run. Corre en una sola transacción: o hace todo o no hace nada.
--
--  Usa el respaldo que se tomó antes de aplicar la actualización, dentro de la misma base:
--    respaldo_20261213._policies   → las reglas (RLS) tal como estaban, incluidas las de storage.objects
--    respaldo_20261213._functions  → el texto exacto de cada función tal como estaba
--    respaldo_20261213.<tabla>     → copia de cada tabla de public con sus filas (no hace falta para esto:
--                                    la actualización no cambia filas; queda por si hay que recuperar datos)
--
--  Qué hace:
--    1. Guarda en respaldo_20261213.revertido_* lo que se haya cargado en las tablas nuevas (usuarios, perfiles,
--       registro), para no perderlo si después se vuelve a aplicar.
--    2. Saca las reglas nuevas «permiso: ...» y vuelve a poner las de antes, iguales a las del respaldo.
--    3. Vuelve a poner las funciones que la actualización cambió, con el texto del respaldo.
--    4. Borra las funciones y tablas nuevas acc_* (ya copiadas en el paso 1).
--  No toca reservas, cobros, pagos, boletos, contenido ni usuarios de Supabase.
-- =====================================================================================
begin;

do $rev$
declare r record; v_roles text;
begin
  if to_regclass('respaldo_20261213._policies') is null or to_regclass('respaldo_20261213._functions') is null then
    raise exception 'No está el respaldo respaldo_20261213: no se puede volver atrás con este archivo.';
  end if;

  -- 1) copia de lo cargado en las tablas nuevas
  for r in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'acc\_%' loop
    execute format('drop table if exists respaldo_20261213.%I', 'revertido_' || r.relname);
    execute format('create table respaldo_20261213.%I as table public.%I', 'revertido_' || r.relname, r.relname);
    execute format('revoke all on respaldo_20261213.%I from public, anon, authenticated', 'revertido_' || r.relname);
  end loop;

  -- 2) reglas: fuera las nuevas, vuelven las de antes
  for r in select schemaname, tablename, policyname from pg_policies
            where schemaname in ('public', 'storage') and policyname like 'permiso: %' loop
    execute format('drop policy %I on %I.%I', r.policyname, r.schemaname, r.tablename);
  end loop;
  for r in select * from respaldo_20261213._policies b
            where not exists (select 1 from pg_policies p where p.schemaname = b.schemaname and p.tablename = b.tablename and p.policyname = b.policyname) loop
    select string_agg(case when x = 'public' then 'public' else quote_ident(x) end, ', ') into v_roles from unnest(r.roles::text[]) x;
    execute format('create policy %I on %I.%I as %s for %s to %s %s %s', r.policyname, r.schemaname, r.tablename, r.permissive, r.cmd, v_roles,
                   case when r.qual is not null then 'using (' || r.qual || ')' else '' end,
                   case when r.with_check is not null then 'with check (' || r.with_check || ')' else '' end);
  end loop;

  -- 3) funciones que la actualización cambió: vuelven a su texto anterior
  for r in select definition from respaldo_20261213._functions
            where proname in ('bol_seller', 'quota_assign', 'quota_release', 'notice_post', 'notice_resolve', 'notice_list', 'fleet_daily', 'fleet_ack_alert') loop
    execute r.definition;
  end loop;

  -- 4) funciones y tablas nuevas
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and (p.proname like 'acc\_%' or p.proname in ('has_perm', 'has_any_perm'))
              and not exists (select 1 from respaldo_20261213._functions f where f.proname = p.proname) loop
    execute format('drop function %s cascade', r.sig);
  end loop;
  drop table if exists public.acc_user_overrides, public.acc_user_roles, public.acc_role_permissions, public.acc_users, public.acc_roles, public.acc_permissions, public.acc_log;
end
$rev$;

-- control: tienen que quedar las mismas reglas que en el respaldo (si no, la transacción se cancela)
do $chk$
declare v_faltan int; v_sobran int;
begin
  select count(*) into v_faltan from respaldo_20261213._policies b
   where not exists (select 1 from pg_policies p where p.schemaname = b.schemaname and p.tablename = b.tablename and p.policyname = b.policyname
                       and p.cmd = b.cmd and p.qual is not distinct from b.qual and p.with_check is not distinct from b.with_check);
  select count(*) into v_sobran from pg_policies p where p.schemaname in ('public', 'storage')
     and not exists (select 1 from respaldo_20261213._policies b where p.schemaname = b.schemaname and p.tablename = b.tablename and p.policyname = b.policyname);
  if v_faltan > 0 or v_sobran > 0 then raise exception 'Volver atrás no quedó igual al respaldo (faltan %, sobran % reglas). No se cambió nada.', v_faltan, v_sobran; end if;
end
$chk$;

commit;
