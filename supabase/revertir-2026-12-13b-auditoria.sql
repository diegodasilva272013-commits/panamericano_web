-- =====================================================================================
--  PANAMERICANO · VOLVER ATRÁS la actualización 2026-12-13b (auditoría)
--  Deja la base como estaba antes de actualizar-2026-12-13b-auditoria.sql, sin perder nada:
--    · saca los disparadores de auditoría de todas las tablas (y de auth.users);
--    · el registro (public.audit_log) NO se borra: pasa al esquema respaldo_20261213 con la fecha y hora en el nombre;
--    · borra las funciones audit_*;
--    · saca el permiso "Ver la auditoría" (antes guarda una copia de a quién estaba dado).
--  Todo en una sola transacción: si algo falla, no cambia nada.
--  Si también hay que volver atrás usuarios y permisos, correr ESTE primero y después revertir-2026-12-13-usuarios-y-permisos.sql.
-- =====================================================================================
begin;

create schema if not exists respaldo_20261213;
revoke all on schema respaldo_20261213 from public, anon, authenticated;

-- 1) disparadores
do $$
declare r record;
begin
  for r in select t.tgrelid::regclass::text as tbl from pg_trigger t join pg_proc p on p.oid = t.tgfoid
            where t.tgname = 'auditoria' and p.proname in ('audit_row', 'audit_auth_user') loop
    execute format('drop trigger auditoria on %s', r.tbl);
  end loop;
end $$;

-- 2) el registro se guarda aparte (no se borra)
do $$
declare v_sfx text := to_char(clock_timestamp(), 'YYYYMMDD_HH24MISS_US'); v_name text := 'audit_log_' || v_sfx; r record;
begin
  if to_regclass('public.audit_log') is not null then
    -- sus índices y su contador también cambian de nombre, para poder guardar otro registro más adelante
    for r in select c.relname from pg_index i join pg_class c on c.oid = i.indexrelid where i.indrelid = 'public.audit_log'::regclass loop
      execute format('alter index public.%I rename to %I', r.relname, left(r.relname, 30) || '_' || v_sfx);
    end loop;
    for r in select s.relname from pg_depend d join pg_class s on s.oid = d.objid and s.relkind = 'S'
              where d.refobjid = 'public.audit_log'::regclass and d.deptype in ('a', 'i') loop
      execute format('alter sequence public.%I rename to %I', r.relname, left(r.relname, 30) || '_' || v_sfx);
    end loop;
    execute format('alter table public.audit_log rename to %I', v_name);
    execute format('alter table public.%I set schema respaldo_20261213', v_name);
    execute format('revoke all on respaldo_20261213.%I from public, anon, authenticated, service_role', v_name);
  end if;
end $$;

-- 3) el permiso (primero una copia de a quién estaba dado)
do $$
declare v_name text := 'revertido_auditoria_permiso_' || to_char(clock_timestamp(), 'YYYYMMDD_HH24MISS_US');
begin
  if to_regclass('public.acc_permissions') is null then return; end if;
  execute format($q$create table respaldo_20261213.%I as
    select 'perfil' as tipo, role_id as quien, null::boolean as dado from public.acc_role_permissions where perm = 'auditoria.ver'
    union all select 'persona', user_id::text, allow from public.acc_user_overrides where perm = 'auditoria.ver'$q$, v_name);
  execute format('revoke all on respaldo_20261213.%I from public, anon, authenticated, service_role', v_name);
  delete from public.acc_user_overrides where perm = 'auditoria.ver';
  delete from public.acc_role_permissions where perm = 'auditoria.ver';
  delete from public.acc_permissions where key = 'auditoria.ver';
end $$;

-- 4) funciones
drop function if exists public.audit_list(timestamptz, timestamptz, text, text, uuid, text, text, bigint, int);
drop function if exists public.audit_status();
drop function if exists public.audit_attach_all();
drop function if exists public.audit_attach(text);
drop function if exists public.audit_excluded();
drop function if exists public.audit_auth_user();
drop function if exists public.audit_row();
drop function if exists public.audit_who();

-- 5) control: no queda nada de la auditoría en public
do $$
begin
  if exists (select 1 from pg_trigger where tgname = 'auditoria')
     or exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname like 'audit\_%')
     or to_regclass('public.audit_log') is not null then
    raise exception 'La vuelta atrás no quedó completa: no se cambió nada.';
  end if;
end $$;

commit;
