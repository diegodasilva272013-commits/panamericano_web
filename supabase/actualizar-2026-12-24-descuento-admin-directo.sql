-- Descuento inmediato SOLO para administración con caja propia abierta.
-- No cobra ni emite boletos: conserva la autorización auditable de un uso.
-- Aplicar después de verificar la definición real y respaldar la base.
begin;

-- Conservar la función vigente sin reemplazar sus demás controles. El único
-- caso de decisión propia admitido es un admin aprobando en su propia caja.
do $do$
declare
 v_def text := pg_get_functiondef('public.bol_discount_decide(uuid,boolean,text,numeric,text,integer)'::regprocedure);
 v_old text := $old$if d.requested_by = v_me then raise exception 'PERMISO:No podés autorizar un descuento que pediste vos.'; end if;$old$;
 v_new text := $new$if d.requested_by = v_me and not (
    coalesce(p_approve, false) and exists (
      select 1 from (select public.bol_ctx(false) as c) x
      where coalesce((c ->> 'admin')::boolean, false)
        and c ->> 'role' <> 'guarda'
        and c ->> 'caja' = d.cash_session_id::text
        and c ->> 'window_id' = d.window_id::text
    )
  ) then raise exception 'PERMISO:No podés autorizar un descuento que pediste vos.'; end if;$new$;
begin
 if position(v_new in v_def)>0 then return; end if;
 if (length(v_def)-length(replace(v_def,v_old,'')))/length(v_old)<>1 then
   raise exception 'Definición de bol_discount_decide distinta: revisar antes de aplicar.';
 end if;
 execute replace(v_def,v_old,v_new);
end
$do$;

-- Detección de disponibilidad: el frontend puede convivir con una base anterior.
create or replace function public.bol_discount_direct_ready() returns boolean
language plpgsql stable security definer set search_path=public as $$
declare c jsonb;
begin
 if auth.uid() is null or not public.has_perm('boleteria.descuentos') then return false; end if;
 c:=public.bol_ctx(false);
 return coalesce((c->>'admin')::boolean,false)
   and c->>'role'<>'guarda' and c->>'caja' is not null and c->>'window_id' is not null;
end;
$$;
revoke all on function public.bol_discount_direct_ready() from public, anon;
grant execute on function public.bol_discount_direct_ready() to authenticated;

-- Una transacción: no queda solicitud pendiente visible ni autorización parcial.
-- Reutiliza request y decide (tarifa real, límites vigentes, asientos y auditoría).
create or replace function public.bol_discount_direct(
 p_route text,p_date date,p_time text,p_from int,p_to int,p_seats text[],
 p_reason text,p_price numeric
) returns jsonb language plpgsql security definer set search_path=public as $$
declare
 v_me uuid:=public.acc_require('boleteria.descuentos');
 c jsonb:=public.bol_ctx(true);
 v_route jsonb; v_request jsonb; d bol_discount_requests;
 v_seats text[]; v_price numeric;
begin
 if not coalesce((c->>'admin')::boolean,false) or c->>'role'='guarda'
   or c->>'caja' is null or c->>'window_id' is null then
   raise exception 'PERMISO:Solo Administración con su caja abierta aplica descuentos directos.';
 end if;
 if p_price is null or p_price<=0 then raise exception 'DATOS:Indicá el precio final por pasaje.'; end if;
 v_price:=round(p_price,2);
 if v_price<=0 or length(btrim(coalesce(p_reason,'')))<3 then
   raise exception 'DATOS:Indicá precio válido y motivo del descuento.';
 end if;
 v_route:=public.bol_route(p_route);
 if v_route is null then raise exception 'DATOS:El servicio no existe.'; end if;
 if lower(btrim(public.bol_place(v_route,p_from))) is distinct from lower(btrim(c->>'boleteria'))
   and not (lower(btrim(c->>'boleteria'))='san salvador de jujuy'
       and coalesce((c->>'sells_all')::boolean,false)) then
   raise exception 'PERMISO:Esta caja solo vende pasajes desde su localidad.';
 end if;
 -- Bloqueo por caja para dos solicitudes simultáneas; no bloquea otras cajas.
 perform 1 from public.bol_cash_sessions where id=(c->>'caja')::uuid
   and user_id=v_me and window_id=(c->>'window_id')::uuid and closed_at is null for update;
 if not found then raise exception 'CAJA:La caja activa cambió o se cerró.'; end if;
 perform pg_advisory_xact_lock(hashtextextended('bol_discount_direct:'||(c->>'caja'),0));
 perform public.bol_discount_expire();
 select array_agg(x order by x) into v_seats from unnest(p_seats) x;
 -- En un reintento, recuperar la autorización idéntica que aún esté vigente.
 select * into d from public.bol_discount_requests
 where requested_by=v_me and window_id=(c->>'window_id')::uuid
   and cash_session_id=(c->>'caja')::uuid and route_id=p_route and trip_date=p_date
   and trip_time=p_time and from_idx=p_from and to_idx=p_to and seats=v_seats
   and requested_price=v_price and reason=btrim(p_reason)
   and (status='pendiente' or (status='aprobada' and kind='precio' and value=v_price and expires_at>now()))
 order by (status='aprobada') desc,created_at desc limit 1 for update;
 if found and d.status='aprobada' then return public.bol_discount_row(d.id); end if;
 if not found then
   v_request:=public.bol_discount_request(p_route,p_date,p_time,p_from,p_to,p_seats,p_reason,v_price);
   d.id:=(v_request->>'id')::uuid;
 end if;
 return public.bol_discount_decide(d.id,true,'precio',v_price,
   'Descuento directo del administrador: '||left(btrim(p_reason),250),null)->'request';
end;
$$;
revoke all on function public.bol_discount_direct(text,date,text,integer,integer,text[],text,numeric) from public, anon;
grant execute on function public.bol_discount_direct(text,date,text,integer,integer,text[],text,numeric) to authenticated;

commit;
