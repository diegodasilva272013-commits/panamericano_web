-- =====================================================================================
--  PANAMERICANO · ACTUALIZACIÓN 2026-12-05: el plazo para pagar vale solo para lo que se paga online
--  Pegar TODO este archivo en: Supabase > SQL Editor > New query > Run.
--
--  Va DESPUÉS de actualizar-2026-12-03b-venta-sin-senal.sql. Trae SOLO lo nuevo:
--  el pasaje de la web se paga en el momento. Si no se paga dentro de los "Minutos para pagar" del panel,
--  el asiento se libera solo y hay que hacer la compra de nuevo.
--  Mientras un viaje todavía no tiene tarifa cargada (no se puede pagar online y lo confirma la boletería),
--  esa reserva NO vence: así el plazo se puede activar ya, sin cancelar lo que se confirma por WhatsApp.
--  Se puede volver a ejecutar sin problema: no borra nada.
-- =====================================================================================

create or replace function public.web_hold_only_with_fare() returns trigger language plpgsql as
$$
begin
  if new.source = 'web' and new.fare is null then new.hold_expires_at := null; end if;
  return new;
end;
$$;

drop trigger if exists trg_web_hold_only_with_fare on public.reservations;
create trigger trg_web_hold_only_with_fare before insert on public.reservations
  for each row execute function public.web_hold_only_with_fare();
