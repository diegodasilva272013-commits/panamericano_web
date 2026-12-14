-- =====================================================================================
--  PANAMERICANO · VENTANILLA AUTOMÁTICA PARA CADA VENDEDOR (2026-12-14c)
--  Va después de la puesta en marcha (06). Solo agrega; se puede volver a correr; no cambia datos que ya existen.
--  Cuando la administración da de alta un vendedor de mostrador o le cambia la boletería (Gestión → Usuarios y permisos o
--  Boletería → Vendedores), queda asignado a la ventanilla activa de su boletería si todavía no tiene una ahí. Así puede abrir su
--  caja y vender sin otro paso. Y cuando se crea o se reactiva la ventanilla de una boletería, quedan asignados los vendedores
--  de esa boletería que todavía no tienen ventanilla.
--  No quita asignaciones: si un vendedor cambia de boletería, la ventanilla anterior se le saca a mano en Boletería → Ventanillas.
--  Volver atrás: drop trigger ventanilla_automatica on public.staff; drop trigger vendedores_automaticos on public.bol_windows;
--  drop function public.bol_staff_auto_window(), public.bol_window_auto_staff().
-- =====================================================================================

create or replace function public.bol_staff_auto_window() returns trigger language plpgsql security definer set search_path = public as
$$
declare v_win uuid;
begin
  if not new.active or new.role <> 'boleteria' or btrim(coalesce(new.boleteria, '')) = '' then return new; end if;
  -- ya tiene una ventanilla activa en su boletería: no se toca
  if exists (select 1 from bol_window_users u join bol_windows w on w.id = u.window_id
              where u.user_id = new.user_id and w.active and lower(btrim(w.boleteria)) = lower(btrim(new.boleteria))) then
    return new;
  end if;
  select w.id into v_win from bol_windows w where w.active and lower(btrim(w.boleteria)) = lower(btrim(new.boleteria)) order by w.name limit 1;
  if v_win is not null then
    insert into bol_window_users (window_id, user_id, assigned_by) values (v_win, new.user_id, auth.uid()) on conflict do nothing;
  end if;
  return new;
end;
$$;
drop trigger if exists ventanilla_automatica on public.staff;
create trigger ventanilla_automatica after insert or update of active, role, boleteria on public.staff
  for each row execute function public.bol_staff_auto_window();

create or replace function public.bol_window_auto_staff() returns trigger language plpgsql security definer set search_path = public as
$$
begin
  if not new.active then return new; end if;
  insert into bol_window_users (window_id, user_id, assigned_by)
  select new.id, s.user_id, auth.uid() from staff s
   where s.active and s.role = 'boleteria' and lower(btrim(s.boleteria)) = lower(btrim(new.boleteria))
     and not exists (select 1 from bol_window_users u join bol_windows w on w.id = u.window_id
                      where u.user_id = s.user_id and w.active and lower(btrim(w.boleteria)) = lower(btrim(s.boleteria)))
  on conflict do nothing;
  return new;
end;
$$;
drop trigger if exists vendedores_automaticos on public.bol_windows;
create trigger vendedores_automaticos after insert or update of active, boleteria on public.bol_windows
  for each row execute function public.bol_window_auto_staff();

revoke all on function public.bol_staff_auto_window(), public.bol_window_auto_staff() from public, anon, authenticated;

-- los vendedores que ya existen y todavía no tienen ventanilla en su boletería (hoy ninguno en producción)
insert into public.bol_window_users (window_id, user_id)
select (select w.id from public.bol_windows w where w.active and lower(btrim(w.boleteria)) = lower(btrim(s.boleteria)) order by w.name limit 1), s.user_id
  from public.staff s
 where s.active and s.role = 'boleteria'
   and exists (select 1 from public.bol_windows w where w.active and lower(btrim(w.boleteria)) = lower(btrim(s.boleteria)))
   and not exists (select 1 from public.bol_window_users u join public.bol_windows w on w.id = u.window_id
                    where u.user_id = s.user_id and w.active and lower(btrim(w.boleteria)) = lower(btrim(s.boleteria)))
on conflict do nothing;
