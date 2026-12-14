-- =====================================================================================
--  PANAMERICANO · FACTURACIÓN POR VENTANILLA (2026-12-14b)
--  Va después de actualizar-2026-12-14-boleteria-operacion.sql. Solo agrega; se puede volver a correr.
--
--  Las ventas de cada ventanilla ya entran a la facturación general (cada venta deja su cobro en public.payments con la
--  boletería, la ventanilla y la caja). Esto agrega dos cosas:
--   1. bol_window_names(): el nombre de cada ventanilla para quien ve cobros, finanzas o ventas, así Gestión muestra y filtra
--      por ventanilla en Cobros, Finanzas y Ventas de boletería.
--   2. Los cobros y devoluciones de una caja de boletería no se pueden borrar ni cambiar desde el navegador (Gestión → Cobros o la
--      ficha de la reserva): cambiarían la caja de ese turno, ya cerrada o no. Se devuelve anulando el boleto, que deja la
--      devolución en la caja de quien anula. Las funciones de la boletería (que corren con su propio usuario en la base) siguen igual.
--  Volver atrás: drop trigger caja_protegida on public.payments; drop function public.payments_caja_protegida(),
--  public.bol_window_names(). No cambia datos.
-- =====================================================================================

create or replace function public.bol_window_names() returns jsonb language plpgsql stable security definer set search_path = public as
$$
begin
  if auth.uid() is null then raise exception 'SESION:Tu sesión venció. Volvé a entrar.'; end if;
  if not public.has_any_perm(array['cobros.ver', 'finanzas.ver', 'boleteria.ventas', 'usuarios.ver']) then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'boleteria', w.boleteria, 'active', w.active) order by w.boleteria, w.name)
                     from bol_windows w), '[]'::jsonb);
end;
$$;
revoke all on function public.bol_window_names() from public, anon;
grant execute on function public.bol_window_names() to authenticated;

create or replace function public.payments_caja_protegida() returns trigger language plpgsql as
$$
begin
  -- solo frena lo que llega directo desde el navegador; las funciones de la base corren con su dueño y siguen igual
  if current_user not in ('authenticated', 'anon') then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'INSERT' then
    if new.cash_session_id is not null or new.window_id is not null then
      raise exception 'CAJA:Los cobros de una caja de boletería los registra la boletería al vender.';
    end if;
    return new;
  end if;
  if old.cash_session_id is not null or old.window_id is not null then
    if tg_op = 'DELETE' then
      raise exception 'CAJA:Ese cobro es de una caja de boletería y no se borra. Para devolver, anulá el boleto en Boletería → Ventas de boletería.';
    end if;
    if (new.code, new.kind, new.amount, new.method, new.paid_at, new.boleteria, new.window_id, new.cash_session_id)
       is distinct from (old.code, old.kind, old.amount, old.method, old.paid_at, old.boleteria, old.window_id, old.cash_session_id) then
      raise exception 'CAJA:Ese cobro es de una caja de boletería y no se cambia. Para devolver, anulá el boleto en Boletería → Ventas de boletería.';
    end if;
  elsif tg_op = 'UPDATE' and (new.cash_session_id is not null or new.window_id is not null) then
    raise exception 'CAJA:Un cobro no se pasa a una caja de boletería a mano.';
  end if;
  return new;
end;
$$;
drop trigger if exists caja_protegida on public.payments;
create trigger caja_protegida before insert or update or delete on public.payments for each row execute function public.payments_caja_protegida();
