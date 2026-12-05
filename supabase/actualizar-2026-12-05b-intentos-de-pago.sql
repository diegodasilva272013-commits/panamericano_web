-- =====================================================================================
--  PANAMERICANO · ACTUALIZACIÓN 2026-12-05b: queda registrado cada intento de pago online
--  Pegar TODO este archivo en: Supabase > SQL Editor > New query > Run.
--
--  Va DESPUÉS de actualizar-2026-12-05-plazo-de-pago.sql. Trae SOLO lo nuevo:
--  cada vez que alguien intenta pagar con Mercado Pago queda una fila: reserva, resultado (aprobado, rechazado…),
--  el motivo que informa Mercado Pago, el importe y la tarjeta o medio usado. Un intento = una fila (los avisos
--  repetidos de Mercado Pago actualizan la misma fila, no la duplican).
--  Así la empresa ve en el ERP (Cobros → "No pudieron pagar") a quién se le rechazó el pago y puede llamarlo.
--  Se puede volver a ejecutar sin problema: no borra nada.
-- =====================================================================================

create table if not exists public.payment_attempts (
  id           uuid primary key default gen_random_uuid(),
  at           timestamptz not null default now(),          -- cuándo se vio el intento por primera vez
  updated_at   timestamptz not null default now(),
  code         text not null,                                -- reserva
  provider     text not null,
  provider_ref text not null,                                -- número de operación en el proveedor
  status       text not null,                                -- approved, rejected, cancelled, in_process, refunded…
  reason       text not null default '',                     -- motivo que informa el proveedor (por ejemplo cc_rejected_insufficient_amount)
  amount       numeric,
  method       text not null default '',                     -- master, visa, account_money…
  unique (provider, provider_ref)
);
create index if not exists payment_attempts_code_idx on public.payment_attempts (code);
create index if not exists payment_attempts_at_idx on public.payment_attempts (at desc);
alter table public.payment_attempts enable row level security;
revoke all on public.payment_attempts from anon, authenticated;
grant select on public.payment_attempts to authenticated;
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'payment_attempts' and policyname = 'admin ve intentos de pago') then
    create policy "admin ve intentos de pago" on public.payment_attempts for select to authenticated using (public.is_admin());
  end if;
end
$$;

-- Lo llama solo el servidor de pagos, con lo que respondió el proveedor al consultarle el pago.
create or replace function public.pay_attempt(p_code text, p_provider text, p_ref text, p_status text, p_reason text, p_amount numeric, p_method text) returns void
language sql security definer set search_path = public as
$$
  insert into payment_attempts(code, provider, provider_ref, status, reason, amount, method)
  values (p_code, p_provider, p_ref, coalesce(p_status, ''), coalesce(p_reason, ''), p_amount, coalesce(p_method, ''))
  on conflict (provider, provider_ref) do update set status = excluded.status, reason = excluded.reason, amount = excluded.amount, method = excluded.method, updated_at = now();
$$;
revoke all on function public.pay_attempt(text, text, text, text, text, numeric, text) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.pay_attempt(text, text, text, text, text, numeric, text) to service_role;
    grant select, insert, update on public.payment_attempts to service_role;
  end if;
end
$$;
