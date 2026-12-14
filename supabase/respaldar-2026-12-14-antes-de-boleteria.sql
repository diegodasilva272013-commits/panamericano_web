-- =====================================================================================
--  PANAMERICANO · RESPALDO antes de actualizar-2026-12-14-boleteria-operacion.sql
--  Correr ANTES de la actualización (Supabase > SQL Editor > Run). No cambia nada de lo que usa la web: solo copia.
--  Deja en el esquema respaldo_20261214 (sin acceso para la web ni para los usuarios):
--    _functions    → el texto exacto y los permisos de cada función de public
--    _constraints  → las reglas (check) de reservas, cobros y boletos
--    _policies     → las reglas de acceso (RLS)
--    copia de reservations, payments, tickets, site_content y de los permisos (acc_*), con sus filas
--  Con esto, revertir-2026-12-14-boleteria-operacion.sql deja la base como estaba, sin perder lo cargado después.
--  Se puede volver a correr: reemplaza el respaldo anterior solo si todavía no se aplicó la actualización.
-- =====================================================================================
begin;
do $r$
declare t text;
begin
  if to_regclass('public.bol_cash_sessions') is not null then
    raise exception 'La actualización de boletería ya está aplicada: este respaldo tiene que tomarse ANTES. No se cambió nada.';
  end if;
  create schema if not exists respaldo_20261214;
  revoke all on schema respaldo_20261214 from public, anon, authenticated;

  drop table if exists respaldo_20261214._functions;
  create table respaldo_20261214._functions as
    select p.proname, p.oid::regprocedure::text as signature, pg_get_functiondef(p.oid) as definition, p.proacl::text[] as acl,
           md5(pg_get_functiondef(p.oid)) as hash
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prokind = 'f'
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e');   -- sin las de extensiones

  drop table if exists respaldo_20261214._constraints;
  create table respaldo_20261214._constraints as
    select c.conrelid::regclass::text as tbl, c.conname, pg_get_constraintdef(c.oid) as definition
      from pg_constraint c where c.contype = 'c' and c.conrelid in ('public.reservations'::regclass, 'public.payments'::regclass, 'public.tickets'::regclass);

  drop table if exists respaldo_20261214._policies;
  create table respaldo_20261214._policies as select * from pg_policies where schemaname in ('public', 'storage');

  foreach t in array array['reservations', 'payments', 'tickets', 'site_content', 'acc_permissions', 'acc_role_permissions', 'acc_user_overrides'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop table if exists respaldo_20261214.%I', t);
      execute format('create table respaldo_20261214.%I as table public.%I', t, t);
    end if;
  end loop;

  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'respaldo_20261214' and c.relkind = 'r' loop
    execute format('revoke all on respaldo_20261214.%I from public, anon, authenticated', t);
  end loop;
end
$r$;

-- control: cuántas funciones, reglas y filas quedaron guardadas
select (select count(*) from respaldo_20261214._functions) as funciones, (select count(*) from respaldo_20261214._constraints) as reglas_check,
       (select count(*) from respaldo_20261214._policies) as reglas_acceso, (select count(*) from respaldo_20261214.reservations) as reservas,
       (select count(*) from respaldo_20261214.tickets) as boletos, (select count(*) from respaldo_20261214.payments) as cobros;
commit;
