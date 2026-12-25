-- Infraestructura de avisos: extensiones disponibles en el proyecto existente.
-- No envía nada mientras bol_push_config_state.enabled=false.
-- Requiere la primera migración, un endpoint Vercel probado y claves privadas en Vault.
begin;
create extension if not exists pg_net;
create extension if not exists pg_cron;

create or replace function public.bol_push_wake_if_due() returns boolean
language plpgsql security definer set search_path=public,extensions,vault,net as $$
declare t timestamptz:=clock_timestamp(); ts bigint:=extract(epoch from t)::bigint; nonce uuid:=gen_random_uuid(); key text; sig text;
begin
 if not exists(select 1 from bol_push_config_state where singleton and enabled and public_key is not null) then return false; end if;
 if not exists(
   select 1 from bol_push_events e join bol_discount_requests r on r.id=e.request_id
    where e.expanded_at is null and e.expires_at>t and r.status='pendiente'
      and exists(select 1 from bol_push_subscriptions s where s.active and s.registered_at<=e.created_at and s.user_id<>r.requested_by and public.bol_push_session_ok(s.user_id,s.session_id))
 ) and not exists(
   select 1 from bol_push_deliveries d join bol_push_events e on e.request_id=d.request_id join bol_discount_requests r on r.id=e.request_id
    join bol_push_subscriptions s on s.id=d.subscription_id
   where e.expires_at>t and r.status='pendiente' and s.active and s.generation=d.generation and s.user_id=d.user_id and public.bol_push_session_ok(s.user_id,s.session_id)
      and d.attempts<5 and ((d.state in ('pending','retry') and d.next_attempt_at<=t) or (d.state='claimed' and d.lease_until<=t))
 ) then return false; end if;
 -- Limit one wake per transaction, even if several requests were created together.
 if current_setting('panamericano.push_woken',true)='yes' then return false; end if;
 select decrypted_secret into key from vault.decrypted_secrets where name='pan_push_dispatch_hmac';
 if key is null then return false; end if;
 sig:=encode(extensions.hmac(convert_to(ts::text||':'||nonce::text,'UTF8'),convert_to(key,'UTF8'),'sha256'),'hex');
 perform net.http_post(url:='https://panamericanoweb.vercel.app/api/push/dispatch',
   body:=jsonb_build_object('ts',ts,'nonce',nonce,'signature',sig),
   headers:='{"Content-Type":"application/json"}'::jsonb,timeout_milliseconds:=10000);
 perform set_config('panamericano.push_woken','yes',true);
 return true;
exception when others then
 -- No bloquear una solicitud financiera por un problema en el canal opcional de avisos.
 return false;
end; $$;
create or replace function public.bol_push_wake_event() returns trigger
language plpgsql security definer set search_path=public as $$
begin
 -- Deferred: consult current status, not the initial pending row.
 if exists(select 1 from bol_discount_requests where id=new.request_id and status='pendiente') then
   perform public.bol_push_wake_if_due();
 end if;
 return new;
end; $$;
drop trigger if exists bol_push_wake_insert on public.bol_push_events;
create constraint trigger bol_push_wake_insert after insert on public.bol_push_events
 deferrable initially deferred for each row execute function public.bol_push_wake_event();
create or replace function public.bol_push_tick() returns boolean
language plpgsql security definer set search_path=public as $$
begin
 -- No invocar Vercel si no hay pedidos pendientes para dispositivos autorizados.
 delete from bol_push_dispatch_nonces where accepted_at<clock_timestamp()-interval '5 minutes';
 delete from bol_push_events where expires_at<clock_timestamp()-interval '7 days';
 return public.bol_push_wake_if_due();
end; $$;
revoke all on function public.bol_push_wake_if_due(),public.bol_push_wake_event(),public.bol_push_tick() from public,anon,authenticated;
select cron.schedule('panamericano-push-descuentos','* * * * *', $cron$select public.bol_push_tick()$cron$);
commit;
