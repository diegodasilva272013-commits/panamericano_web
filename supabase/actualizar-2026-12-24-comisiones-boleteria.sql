-- Comisiones por boleto de mostrador. No configura tasas, no toca ventas históricas ni modifica el efectivo esperado.
-- Las reglas se versionan por boletería física (no por origen del pasajero). Las anulaciones se registran aparte.
-- Antes de aplicar en producción, verificar definiciones vigentes, respaldo y pruebas.
begin;
insert into public.acc_permissions(key,app,area,label,help,requires,sort) values
 ('boleteria.comisiones','erp','Boletería','Configurar comisiones','Administra reglas por boletería y su vigencia. No modifica cobros ni tasas históricas.','{boleteria.ventas}',38)
on conflict(key) do nothing;
insert into public.acc_role_permissions(role_id,perm)
 select id,'boleteria.comisiones' from public.acc_roles where id='administracion'
on conflict do nothing;

create table if not exists public.bol_commission_rules (
 id uuid primary key default gen_random_uuid(),
 branch_key text not null,
 boleteria text not null,
 kind text not null check(kind in ('fixed','percent','disabled')),
 basis text check(basis in ('list','net')),
 rate numeric(12,2),
 effective_at timestamptz not null default clock_timestamp(),
 created_by uuid not null,
 reason text not null check(length(btrim(reason)) between 3 and 300),
 check(branch_key=lower(btrim(boleteria))),
 check((kind='disabled' and rate is null and basis is null) or
       (kind='fixed' and rate is not null and rate>=0 and rate<=10000000 and basis is null) or
       (kind='percent' and rate is not null and rate>=0 and rate<=100 and basis is not null))
);
create index if not exists bol_commission_rule_latest_idx on public.bol_commission_rules(branch_key,effective_at desc,id desc);
create table if not exists public.bol_ticket_commissions (
 ticket_id uuid primary key references public.tickets(id) on delete restrict,
 rule_id uuid references public.bol_commission_rules(id) on delete restrict,
 cash_session_id uuid not null references public.bol_cash_sessions(id) on delete restrict,
 boleteria text not null,
 state text not null check(state in ('configured','disabled','unconfigured','offline_review','attribution_review')),
 list_fare numeric(12,2),
 net_fare numeric(12,2),
 basis_amount numeric(12,2),
 amount numeric(12,2),
 calculated_at timestamptz not null default clock_timestamp(),
 check((state='configured' and rule_id is not null and amount is not null and amount>=0)
  or (state='disabled' and rule_id is not null and amount=0)
  or (state in ('unconfigured','offline_review','attribution_review') and amount is null))
);
create index if not exists bol_ticket_commission_cash_idx on public.bol_ticket_commissions(cash_session_id);
create table if not exists public.bol_commission_reversals (
 ticket_id uuid primary key references public.bol_ticket_commissions(ticket_id) on delete restrict,
 reversed_at timestamptz not null,
 reversed_by uuid,
 reversal_cash_session_id uuid references public.bol_cash_sessions(id) on delete restrict
);
create index if not exists bol_commission_reversal_cash_idx on public.bol_commission_reversals(reversal_cash_session_id);
alter table public.bol_commission_rules enable row level security;
alter table public.bol_ticket_commissions enable row level security;
alter table public.bol_commission_reversals enable row level security;
revoke all on public.bol_commission_rules, public.bol_ticket_commissions, public.bol_commission_reversals from public,anon,authenticated;

-- Lock común para emisión de un lote y modificación de su regla. No bloquea otras sucursales.
create or replace function public.bol_commission_lock(p_key text) returns void
language sql volatile security definer set search_path=public as $$
 select pg_advisory_xact_lock(hashtextextended('boleteria-comision:'||p_key,0));
$$;
create or replace function public.bol_commission_save(p_boleteria text,p_kind text,p_basis text,p_rate numeric,p_reason text,p_expected uuid default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare actor uuid:=public.acc_require('boleteria.comisiones'); k text:=lower(btrim(p_boleteria)); name text; prev bol_commission_rules; fresh bol_commission_rules;
begin
 select min(btrim(w.boleteria)) into name from bol_windows w where lower(btrim(w.boleteria))=k;
 if name is null then raise exception 'DATOS:Boletería desconocida.'; end if;
 if p_kind is null or p_kind not in ('fixed','percent','disabled') or length(btrim(coalesce(p_reason,''))) not between 3 and 300 then
  raise exception 'DATOS:Elegí tipo y escribí el motivo del cambio.';
 end if;
 if (p_kind='disabled' and (p_rate is not null or p_basis is not null))
    or (p_kind='fixed' and (p_basis is not null or p_rate is null or p_rate<0 or p_rate>10000000 or round(p_rate,2)<>p_rate))
    or (p_kind='percent' and (p_basis is null or p_basis not in ('list','net') or p_rate is null or p_rate<0 or p_rate>100 or round(p_rate,2)<>p_rate))
 then raise exception 'DATOS:La tasa, el importe o la base de cálculo no son válidos.'; end if;
 perform public.bol_commission_lock(k);
 select * into prev from bol_commission_rules where branch_key=k order by effective_at desc,id desc limit 1;
 if prev.id is distinct from p_expected then raise exception 'CONFLICTO:La regla cambió. Actualizá antes de guardar.'; end if;
 insert into bol_commission_rules(branch_key,boleteria,kind,basis,rate,created_by,reason)
 values(k,name,p_kind,p_basis,p_rate,actor,btrim(p_reason)) returning * into fresh;
 return to_jsonb(fresh);
end; $$;
create or replace function public.bol_commission_rules_list() returns jsonb
language plpgsql stable security definer set search_path=public as $$
begin
 perform public.acc_require('boleteria.comisiones');
 return coalesce((select jsonb_agg(jsonb_build_object('boleteria',b.name,'current',(select to_jsonb(r) from bol_commission_rules r where r.branch_key=b.k order by r.effective_at desc,r.id desc limit 1),
   'history',coalesce((select jsonb_agg(to_jsonb(h)||jsonb_build_object('actor',public.bol_name(h.created_by)) order by h.effective_at desc,h.id desc) from
     (select * from bol_commission_rules r where r.branch_key=b.k order by r.effective_at desc,r.id desc limit 30) h),'[]'::jsonb)) order by b.name)
   from (select lower(btrim(w.boleteria)) k,min(btrim(w.boleteria)) name from bol_windows w group by 1) b),'[]'::jsonb);
end; $$;
create or replace function public.bol_commission_current() returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare c jsonb:=public.bol_ctx(true);
begin
 if c->>'role'='guarda' then raise exception 'PERMISO:La comisión corresponde a boletería física.'; end if;
 return (select to_jsonb(r)-'created_by'-'reason' from bol_commission_rules r where r.branch_key=lower(btrim(c->>'boleteria')) order by r.effective_at desc,r.id desc limit 1);
end; $$;
-- El precio neto está en NEW.price, la tarifa sin descuento en la reserva. Discount se actualiza después de ticket_issue.
create or replace function public.bol_commission_capture() returns trigger
language plpgsql security definer set search_path=public as $$
declare c bol_cash_sessions; r reservations; rule bol_commission_rules; base numeric; v_amount numeric; v_state text; k text;
begin
 if new.cash_session_id is null then return new; end if;
 -- Serializar con bol_cash_close para que no aparezca un boleto después de cerrar el arqueo.
 select * into c from bol_cash_sessions where id=new.cash_session_id for update;
 if c.id is null then raise exception 'CAJA:No existe la caja física del boleto.'; end if;
 if c.closed_at is not null then raise exception 'CAJA:La caja se cerró antes de emitir. Volvé a abrir una caja.'; end if;
 select * into r from reservations where id=new.reservation_id;
 if r.id is null then raise exception 'DATOS:El boleto no tiene reserva.'; end if;
 k:=lower(btrim(c.boleteria));
 perform public.bol_commission_lock(k);
 select * into rule from bol_commission_rules where branch_key=k order by effective_at desc,id desc limit 1;
 -- Sin hora fiable de emisión offline no liquidamos una tasa equivocada; se identifica para revisión.
 if c.boleteria is distinct from new.boleteria then v_state:='attribution_review';
 elsif nullif(r.offline_ref,'') is not null then v_state:='offline_review';
 elsif rule.id is null then v_state:='unconfigured';
 elsif rule.kind='disabled' then v_state:='disabled'; v_amount:=0;
 else
   v_state:='configured';
   if rule.kind='fixed' then v_amount:=rule.rate;
   else base:=case rule.basis when 'list' then r.fare else new.price end;
     if base is null or base<0 then v_state:='unconfigured'; else v_amount:=round(base*rule.rate/100,2); end if;
   end if;
 end if;
 insert into bol_ticket_commissions(ticket_id,rule_id,cash_session_id,boleteria,state,list_fare,net_fare,basis_amount,amount)
 values(new.id,rule.id,c.id,c.boleteria,v_state,r.fare,new.price,base,v_amount);
 return new;
end; $$;
drop trigger if exists bol_commission_capture_ticket on public.tickets;
create trigger bol_commission_capture_ticket after insert on public.tickets for each row execute function public.bol_commission_capture();

-- bol_void registra la devolución en la caja que efectivamente anula (puede no ser la que vendió).
-- Reversal usa ese contexto exacto; no genera otro movimiento financiero.
do $do$
declare d text:=pg_get_functiondef('public.bol_void(text,text)'::regprocedure);
 old text:='  update tickets set voided_at = now(), voided_by = auth.uid(), void_reason = btrim(p_reason) where id = t.id;';
 repl text:=$s$  update tickets set voided_at = now(), voided_by = auth.uid(), void_reason = btrim(p_reason) where id = t.id;
  insert into public.bol_commission_reversals(ticket_id,reversed_at,reversed_by,reversal_cash_session_id)
  select t.id,now(),auth.uid(),(v_ctx ->> 'caja')::uuid from public.bol_ticket_commissions tc where tc.ticket_id=t.id
  on conflict(ticket_id) do nothing;$s$;
begin
 if strpos(d,repl)>0 then return; end if;
 if (length(d)-length(replace(d,old,'')))/length(old)<>1 then raise exception 'Revisar definición bol_void vigente'; end if;
 execute replace(d,old,repl);
end $do$;
-- Foto temporal de emisión y anulaciones correspondientes al turno, sin modificar el arqueo.
create or replace function public.bol_commission_cash_data(p_session uuid) returns jsonb
language sql stable security definer set search_path=public as $$
 with s as(select * from bol_cash_sessions where id=p_session),
 issued as(
  select t.code,t.sale_code,t.seat,t.issued_at,t.price,coalesce(tc.state,'historic_unrecorded') state,tc.boleteria,tc.list_fare,tc.net_fare,tc.basis_amount,tc.amount,
   cr.kind,cr.basis,cr.rate,cr.effective_at,tc.rule_id
  from tickets t join s on t.cash_session_id=s.id
  left join bol_ticket_commissions tc on tc.ticket_id=t.id
  left join bol_commission_rules cr on cr.id=tc.rule_id where t.issued_at<=coalesce(s.closed_at,'infinity'::timestamptz)
 ),
 reversals as(
  select t.code,t.seat,t.sale_code,rv.reversed_at,tc.boleteria,tc.state,tc.amount,tc.rule_id
  from bol_commission_reversals rv join bol_ticket_commissions tc on tc.ticket_id=rv.ticket_id
  join tickets t on t.id=tc.ticket_id join s on rv.reversal_cash_session_id=s.id
  where rv.reversed_at<=coalesce(s.closed_at,'infinity'::timestamptz)
 )
 select jsonb_build_object('issued',coalesce((select jsonb_agg(to_jsonb(i) order by i.issued_at,i.code) from issued i),'[]'::jsonb),
  'reversals',coalesce((select jsonb_agg(to_jsonb(r) order by r.reversed_at,r.code) from reversals r),'[]'::jsonb),
  'earned',coalesce((select sum(amount) from issued),0),'reversed',coalesce((select sum(amount) from reversals),0),
  'unknown_issued',(select count(*) from issued where amount is null),'unknown_reversed',(select count(*) from reversals where amount is null),
  'net_accrued',coalesce((select sum(amount) from issued),0)-coalesce((select sum(amount) from reversals),0),
  'affects_cash',false)
$$;
create or replace function public.bol_commission_cash(p_session uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare s bol_cash_sessions;
begin
 if auth.uid() is null or public.acc_blocked(auth.uid()) then raise exception 'SESION:Sin acceso autorizado.'; end if;
 select * into s from bol_cash_sessions where id=p_session;
 if not found then raise exception 'DATOS:Esa caja no existe.'; end if;
 if s.user_id<>auth.uid() and not public.has_perm('boleteria.ventas') then raise exception 'PERMISO:Esa caja es de otra persona.'; end if;
 return public.bol_commission_cash_data(s.id);
end; $$;
-- Detalle de caja: una sola consulta, compatible con informes anteriores (sin comisión = histórico no registrado).
do $do$
declare d text:=pg_get_functiondef('public.bol_cash_detail(uuid)'::regprocedure);
 old text:='return public.bol_cash_json(s) || jsonb_build_object(';
 repl text:='return public.bol_cash_json(s) || jsonb_build_object(''commission'',public.bol_commission_cash_data(s.id)) || jsonb_build_object(';
begin
 if strpos(d,repl)>0 then return; end if;
 if (length(d)-length(replace(d,old,'')))/length(old)<>1 then raise exception 'Revisar definición bol_cash_detail vigente'; end if;
 execute replace(d,old,repl);
end $do$;
-- Rendición de comisiones por boletería ORIGEN DE LA CAJA, no por origen del viaje.
-- Incluye anulaciones sin caja asignada para que administración pueda conciliarlas manualmente.
create or replace function public.bol_commission_report(p_from date,p_to date,p_boleteria text default null) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare k text:=nullif(lower(btrim(p_boleteria)),'');
begin
 perform public.acc_require('boleteria.comisiones');
 if p_from is null or p_to is null or p_to<p_from or p_to-p_from>366 then
   raise exception 'DATOS:Elegí un período válido de hasta 367 días.';
 end if;
 return coalesce((with moves as (
    select lower(btrim(coalesce(tc.boleteria,t.boleteria))) branch_key,coalesce(tc.boleteria,t.boleteria) boleteria,tc.amount earned,0::numeric reversed,
      1 as issued,0 as reversed_count,(tc.amount is null)::int unknown_issued,0 as unknown_reversed,0 as without_cash
    from tickets t left join bol_ticket_commissions tc on tc.ticket_id=t.id
    where t.cash_session_id is not null and (t.issued_at at time zone 'America/Argentina/Jujuy')::date between p_from and p_to
    union all
    select lower(btrim(tc.boleteria)),tc.boleteria,0::numeric,tc.amount,0,1,0,(tc.amount is null)::int,(rv.reversal_cash_session_id is null)::int
    from bol_commission_reversals rv join bol_ticket_commissions tc on tc.ticket_id=rv.ticket_id
    where (rv.reversed_at at time zone 'America/Argentina/Jujuy')::date between p_from and p_to
    union all
    select lower(btrim(t.boleteria)),t.boleteria,0::numeric,null::numeric,0,1,0,1,0
    from tickets t where t.cash_session_id is not null and t.voided_at is not null
      and (t.voided_at at time zone 'America/Argentina/Jujuy')::date between p_from and p_to
      and not exists(select 1 from bol_commission_reversals rv where rv.ticket_id=t.id)
   ), grouped as (
    select min(m.boleteria) boleteria,sum(m.issued) issued,sum(m.reversed_count) reversed_count,
      coalesce(sum(m.earned),0) earned,coalesce(sum(m.reversed),0) reversed,
      coalesce(sum(m.earned),0)-coalesce(sum(m.reversed),0) net_accrued,
      sum(m.unknown_issued) unknown_issued,sum(m.unknown_reversed) unknown_reversed,sum(m.without_cash) without_cash
    from moves m where k is null or m.branch_key=k group by m.branch_key
   ) select jsonb_agg(to_jsonb(g) order by g.boleteria) from grouped g),'[]'::jsonb);
end; $$;
revoke all on function public.bol_commission_lock(text),public.bol_commission_capture(),public.bol_commission_cash_data(uuid),
 public.bol_commission_save(text,text,text,numeric,text,uuid),public.bol_commission_rules_list(),public.bol_commission_current(),public.bol_commission_cash(uuid),public.bol_commission_report(date,date,text)
 from public,anon,authenticated;
grant execute on function public.bol_commission_save(text,text,text,numeric,text,uuid),public.bol_commission_rules_list(),public.bol_commission_current(),public.bol_commission_cash(uuid),public.bol_commission_report(date,date,text) to authenticated;
commit;
