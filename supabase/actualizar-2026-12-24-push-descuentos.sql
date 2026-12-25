-- Web Push de administración. Sin suscripciones, claves ni envíos preconfigurados.
-- Activar solamente después de comprobar endpoint, permisos y dispositivo real.
begin;
create table if not exists public.bol_push_config_state (
 singleton boolean primary key default true check(singleton),
 enabled boolean not null default false,
 public_key text check(public_key is null or public_key ~ '^[A-Za-z0-9_-]{87}$')
);
insert into public.bol_push_config_state(singleton) values(true) on conflict do nothing;
create table if not exists public.bol_push_subscriptions (
 id uuid primary key default gen_random_uuid(),
 endpoint text not null unique,
 user_id uuid not null,
 session_id uuid not null,
 generation uuid not null default gen_random_uuid(),
 p256dh text not null,
 auth_key text not null,
 active boolean not null default true,
 registered_at timestamptz not null default clock_timestamp(),
 updated_at timestamptz not null default clock_timestamp()
);
create index if not exists bol_push_sub_user_idx on public.bol_push_subscriptions(user_id) where active;
create table if not exists public.bol_push_events (
 request_id uuid primary key references public.bol_discount_requests(id) on delete cascade,
 created_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null default clock_timestamp()+interval '15 minutes',
 expanded_at timestamptz
);
create table if not exists public.bol_push_deliveries (
 id uuid primary key default gen_random_uuid(),
 request_id uuid not null references public.bol_push_events(request_id) on delete cascade,
 subscription_id uuid not null references public.bol_push_subscriptions(id) on delete cascade,
 generation uuid not null,
 user_id uuid not null,
 state text not null default 'pending' check(state in ('pending','claimed','sent','retry','skipped','failed')),
 attempts integer not null default 0 check(attempts between 0 and 5),
 next_attempt_at timestamptz not null default clock_timestamp(),
 lease uuid,
 lease_until timestamptz,
 completed_at timestamptz,
 result_code text,
 unique(request_id,subscription_id,generation)
);
create index if not exists bol_push_delivery_due_idx on public.bol_push_deliveries(state,next_attempt_at);
create table if not exists public.bol_push_dispatch_nonces (
 nonce uuid primary key, accepted_at timestamptz not null default clock_timestamp()
);
alter table public.bol_push_config_state enable row level security;
alter table public.bol_push_subscriptions enable row level security;
alter table public.bol_push_events enable row level security;
alter table public.bol_push_deliveries enable row level security;
alter table public.bol_push_dispatch_nonces enable row level security;
revoke all on public.bol_push_config_state,public.bol_push_subscriptions,public.bol_push_events,public.bol_push_deliveries,public.bol_push_dispatch_nonces from public,anon,authenticated;

-- Sesión real del usuario que se suscribió; cerrar/suspender acceso impide futuros envíos.
create or replace function public.bol_push_session_ok(p_uid uuid,p_session uuid) returns boolean
language sql stable security definer set search_path=public,auth as $$
 select p_uid is not null and p_session is not null
 and not public.acc_blocked(p_uid)
 and public.acc_user_has_perm(p_uid,'boleteria.descuentos')
 and exists(select 1 from auth.sessions s join auth.users u on u.id=s.user_id
   where s.id=p_session and s.user_id=p_uid and (s.not_after is null or s.not_after>now())
     and (u.banned_until is null or u.banned_until<now()) and u.deleted_at is null)
$$;
create or replace function public.bol_push_own_session() returns uuid
language sql stable security definer set search_path=public,auth as $$
 select case when coalesce(auth.jwt()->>'session_id','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 then (auth.jwt()->>'session_id')::uuid else null end
$$;
create or replace function public.bol_push_endpoint_ok(p_endpoint text) returns boolean
language sql immutable set search_path=public as $$
 select coalesce(length(p_endpoint) between 25 and 2048
 and p_endpoint ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)/[^[:space:]#]+$'
 and p_endpoint !~ '[[:cntrl:]]',false)
$$;
create or replace function public.bol_push_config() returns jsonb
language plpgsql stable security definer set search_path=public,auth as $$
declare c bol_push_config_state;
begin
 if not public.bol_push_session_ok(auth.uid(),public.bol_push_own_session()) then
   return jsonb_build_object('enabled',false);
 end if;
 select * into c from bol_push_config_state where singleton;
 return jsonb_build_object('enabled',coalesce(c.enabled and c.public_key is not null,false),'public_key',case when c.enabled then c.public_key else null end);
end; $$;
create or replace function public.bol_push_register(p_endpoint text,p_p256dh text,p_auth_key text) returns jsonb
language plpgsql security definer set search_path=public,auth as $$
declare uid uuid:=auth.uid(); sid uuid:=public.bol_push_own_session(); prior bol_push_subscriptions; row_id uuid;
begin
 if not public.bol_push_session_ok(uid,sid) then raise exception 'PERMISO:Acceso de administración requerido.'; end if;
 if not exists(select 1 from bol_push_config_state where singleton and enabled and public_key is not null) then raise exception 'ESTADO:Los avisos cerrados aún no están habilitados.'; end if;
 if not public.bol_push_endpoint_ok(p_endpoint) or coalesce(p_p256dh,'') !~ '^[A-Za-z0-9_-]{87}$' or coalesce(p_auth_key,'') !~ '^[A-Za-z0-9_-]{22}$' then
  raise exception 'DATOS:Suscripción de notificaciones no compatible.';
 end if;
 -- Serializar el límite de equipos y el cambio explícito de cuenta (un endpoint no puede tener dos propietarios).
 perform pg_advisory_xact_lock(hashtextextended('bol-push-user:'||uid::text,0));
 perform pg_advisory_xact_lock(hashtextextended('bol-push-endpoint:'||p_endpoint,0));
 select * into prior from bol_push_subscriptions where endpoint=p_endpoint for update;
 if (prior.id is null or prior.user_id<>uid or not prior.active) and
   (select count(*) from bol_push_subscriptions s where s.user_id=uid and s.active and public.bol_push_session_ok(s.user_id,s.session_id))>=8 then raise exception 'ESTADO:Hay ocho dispositivos activos para esta cuenta. Desactivá uno antes.'; end if;
 if prior.id is not null and prior.user_id=uid and prior.session_id=sid and prior.active and prior.p256dh=p_p256dh and prior.auth_key=p_auth_key then
   update bol_push_subscriptions set updated_at=clock_timestamp() where id=prior.id returning id into row_id;
 else
   insert into bol_push_subscriptions(endpoint,user_id,session_id,p256dh,auth_key)
   values(p_endpoint,uid,sid,p_p256dh,p_auth_key)
   on conflict(endpoint) do update set user_id=excluded.user_id,session_id=excluded.session_id,p256dh=excluded.p256dh,auth_key=excluded.auth_key,
      generation=gen_random_uuid(),active=true,registered_at=clock_timestamp(),updated_at=clock_timestamp()
   returning id into row_id;
 end if;
 return jsonb_build_object('active',true,'id',row_id);
end; $$;
create or replace function public.bol_push_status(p_endpoint text) returns boolean
language sql stable security definer set search_path=public,auth as $$
 select exists(select 1 from public.bol_push_subscriptions s where s.endpoint=p_endpoint and s.active and s.user_id=auth.uid()
 and s.session_id=public.bol_push_own_session() and public.bol_push_session_ok(s.user_id,s.session_id))
$$;
create or replace function public.bol_push_unregister(p_endpoint text) returns boolean
language plpgsql security definer set search_path=public,auth as $$
begin
 if auth.uid() is null then return false; end if;
 update bol_push_subscriptions set active=false,updated_at=clock_timestamp()
 where endpoint=p_endpoint and user_id=auth.uid() and session_id=public.bol_push_own_session();
 return found;
end; $$;

-- La solicitud se conserva aunque un proveedor de notificaciones no esté disponible.
-- No backfill; el administrador directo puede insertar y aprobar dentro de la misma transacción.
create or replace function public.bol_push_enqueue() returns trigger
language plpgsql security definer set search_path=public as $$
begin
 if new.status='pendiente' and exists(select 1 from bol_push_config_state where singleton and enabled) then
  insert into bol_push_events(request_id) values(new.id) on conflict do nothing;
 end if;
 return new;
end; $$;
drop trigger if exists bol_push_enqueue_discount on public.bol_discount_requests;
create trigger bol_push_enqueue_discount after insert on public.bol_discount_requests for each row execute function public.bol_push_enqueue();

-- Solo el servidor puede reclamar trabajos, previa verificación HMAC de la llamada programada.
-- El HMAC no es un token reusable, y la clave nunca viaja por la cola HTTP.
create or replace function public.bol_push_claim(p_ts bigint,p_nonce uuid,p_sig text) returns jsonb
language plpgsql security definer set search_path=public,extensions,vault as $$
declare c bol_push_config_state; hmac_key text; vapid_private text; sig text; j jsonb; v_lease uuid:=gen_random_uuid(); t timestamptz:=clock_timestamp();
begin
 if p_ts is null or p_nonce is null or abs(extract(epoch from t)::bigint-p_ts)>120 or coalesce(p_sig,'') !~ '^[a-f0-9]{64}$' then raise exception 'PERMISO:Firma de aviso inválida.'; end if;
 select decrypted_secret into hmac_key from vault.decrypted_secrets where name='pan_push_dispatch_hmac';
 if hmac_key is null then raise exception 'ESTADO:Notificaciones no configuradas.'; end if;
 sig:=encode(extensions.hmac(convert_to(p_ts::text||':'||p_nonce::text,'UTF8'),convert_to(hmac_key,'UTF8'),'sha256'),'hex');
 if extensions.digest(convert_to(sig,'UTF8'),'sha256')<>extensions.digest(convert_to(p_sig,'UTF8'),'sha256') then raise exception 'PERMISO:Firma de aviso inválida.'; end if;
 insert into bol_push_dispatch_nonces(nonce) values(p_nonce) on conflict do nothing;
 if not found then raise exception 'PERMISO:Aviso repetido.'; end if;
 delete from bol_push_dispatch_nonces where accepted_at<t-interval '5 minutes';
 select * into c from bol_push_config_state where singleton;
 if not coalesce(c.enabled and c.public_key is not null,false) then return jsonb_build_object('jobs','[]'::jsonb); end if;
 select decrypted_secret into vapid_private from vault.decrypted_secrets where name='pan_push_vapid_private';
 if vapid_private is null then raise exception 'ESTADO:Notificaciones no configuradas.'; end if;
 -- Tomar eventos sin expandir, sólo solicitudes que siguen pendientes tras confirmar la transacción.
 with selected as (
  select e.request_id from bol_push_events e join bol_discount_requests r on r.id=e.request_id
   where e.expanded_at is null and e.expires_at>t and r.status='pendiente'
   order by e.created_at limit 40 for update of e skip locked
 ), fanout as (
  insert into bol_push_deliveries(request_id,subscription_id,generation,user_id,next_attempt_at)
   select e.request_id,s.id,s.generation,s.user_id,t from selected x join bol_push_events e on e.request_id=x.request_id
    join bol_discount_requests r on r.id=e.request_id cross join bol_push_subscriptions s
    where s.active and s.registered_at<=e.created_at and s.user_id<>r.requested_by and public.bol_push_session_ok(s.user_id,s.session_id)
   on conflict do nothing returning request_id
 )
 update bol_push_events e set expanded_at=t where e.request_id in(select request_id from selected);
 -- Vencidos, revocados, autorizaciones resueltas o último intento agotado no se vuelven a reclamar.
 update bol_push_deliveries d set state='skipped',completed_at=t,result_code='not_pending'
 where d.state in ('pending','retry','claimed') and (d.state<>'claimed' or d.lease_until<=t)
 and (d.attempts>=5 or not exists(select 1 from bol_push_events e join bol_discount_requests r on r.id=e.request_id
   join bol_push_subscriptions s on s.id=d.subscription_id
   where e.request_id=d.request_id and e.expires_at>t and r.status='pendiente' and s.active and s.generation=d.generation and s.user_id=d.user_id
    and public.bol_push_session_ok(s.user_id,s.session_id)));
 with due as (
  select id from bol_push_deliveries d where attempts<5 and
   ((state in ('pending','retry') and next_attempt_at<=t) or (state='claimed' and lease_until<=t))
   order by next_attempt_at,id limit 20 for update skip locked
 ), claimed as (
  update bol_push_deliveries d set state='claimed',attempts=d.attempts+1,lease=v_lease,lease_until=t+interval '60 seconds'
  where d.id in(select id from due) returning d.id,d.request_id,d.lease,d.attempts
 )
 select coalesce(jsonb_agg(to_jsonb(claimed)),'[]'::jsonb) into j from claimed;
 return jsonb_build_object('jobs',j,'public_key',c.public_key,'private_key',vapid_private);
end; $$;

-- Revisar la autorización y el estado inmediatamente antes de cada envío externo.
create or replace function public.bol_push_authorize(p_delivery uuid,p_lease uuid) returns jsonb
language plpgsql security definer set search_path=public as $$
declare d bol_push_deliveries; s bol_push_subscriptions; t timestamptz:=clock_timestamp();
begin
 select * into d from bol_push_deliveries where id=p_delivery and lease=p_lease and state='claimed' and lease_until>t for update;
 if not found then return null; end if;
 select * into s from bol_push_subscriptions where id=d.subscription_id and generation=d.generation and user_id=d.user_id and active;
 if s.id is null or not public.bol_push_session_ok(s.user_id,s.session_id)
 or not exists(select 1 from bol_push_config_state where singleton and enabled)
 or not exists(select 1 from bol_push_events e join bol_discount_requests r on r.id=e.request_id where e.request_id=d.request_id and e.expires_at>t and r.status='pendiente') then
   update bol_push_deliveries set state='skipped',completed_at=t,result_code='not_pending' where id=d.id;
   return null;
 end if;
 return jsonb_build_object('endpoint',s.endpoint,'keys',jsonb_build_object('p256dh',s.p256dh,'auth',s.auth_key),'request_id',d.request_id);
end; $$;
create or replace function public.bol_push_finish(p_delivery uuid,p_lease uuid,p_result text) returns boolean
language plpgsql security definer set search_path=public as $$
declare d bol_push_deliveries; t timestamptz:=clock_timestamp();
begin
 if p_result is null or p_result not in ('sent','gone','retry','failed') then raise exception 'DATOS:Resultado de aviso inválido.'; end if;
 select * into d from bol_push_deliveries where id=p_delivery and lease=p_lease and state='claimed' for update;
 if not found then return false; end if;
 if p_result='gone' then
   update bol_push_subscriptions set active=false,updated_at=t where id=d.subscription_id and generation=d.generation;
 end if;
 if p_result='retry' and d.attempts<5 then
   update bol_push_deliveries set state='retry',next_attempt_at=t+make_interval(secs=>least(300,15*(2^d.attempts)::int)),result_code='retry',lease=null,lease_until=null where id=d.id;
 else
   update bol_push_deliveries set state=case p_result when 'sent' then 'sent' when 'gone' then 'skipped' else 'failed' end,completed_at=t,result_code=p_result where id=d.id;
 end if;
 return true;
end; $$;

revoke all on function public.bol_push_session_ok(uuid,uuid), public.bol_push_own_session(), public.bol_push_endpoint_ok(text),
 public.bol_push_config(),public.bol_push_register(text,text,text),public.bol_push_status(text),public.bol_push_unregister(text),public.bol_push_enqueue(),
 public.bol_push_claim(bigint,uuid,text),public.bol_push_authorize(uuid,uuid),public.bol_push_finish(uuid,uuid,text)
 from public,anon,authenticated;
grant execute on function public.bol_push_config(),public.bol_push_register(text,text,text),public.bol_push_status(text),public.bol_push_unregister(text) to authenticated;
grant execute on function public.bol_push_claim(bigint,uuid,text),public.bol_push_authorize(uuid,uuid),public.bol_push_finish(uuid,uuid,text) to service_role;
commit;
