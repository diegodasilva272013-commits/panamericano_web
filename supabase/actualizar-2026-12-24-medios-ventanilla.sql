-- Mostrador: Efectivo, POS físico (débito/crédito/QR) y transferencia manual.
-- La pasarela web y los cobros de guarda no se cambian. No cambia ningún registro histórico.
-- Verificar definiciones y respaldo real antes de aplicar.
begin;

-- Ampliar el catálogo de movimientos sin recategorizar pagos antiguos.
do $do$
declare v_def text;
begin
 select pg_get_constraintdef(oid) into v_def from pg_constraint
 where conrelid='public.payments'::regclass and conname='payments_method_check';
 if v_def is null then raise exception 'No existe payments_method_check: revisar el esquema.'; end if;
 if v_def=$q$CHECK ((method = ANY (ARRAY['efectivo'::text, 'transferencia'::text, 'mercadopago'::text, 'tarjeta'::text, 'otro'::text, 'pos'::text])))$q$ then return; end if;
 if v_def<>$q$CHECK ((method = ANY (ARRAY['efectivo'::text, 'transferencia'::text, 'mercadopago'::text, 'tarjeta'::text, 'otro'::text])))$q$ then
   raise exception 'Restricción de métodos diferente; revisar antes de aplicar: %',v_def;
 end if;
 alter table public.payments drop constraint payments_method_check;
 alter table public.payments add constraint payments_method_check
   check(method in ('efectivo','transferencia','mercadopago','tarjeta','otro','pos'));
end
$do$;

-- Cambiar solo el catálogo permitido y los dos sitios donde se registra el
-- método, conservando la definición de venta que está vigente.
do $do$
declare v_def text:=pg_get_functiondef('public.bol_sell(text,date,text,integer,integer,text[],jsonb,numeric,text,text,text,uuid)'::regprocedure);
 old text; new text; n int; i int;
 changes text[][]:=array[
 array[$q$if p_method not in ('efectivo', 'mp_local', 'mp_qr') then raise exception 'DATOS:Elegí cómo cobra.'; end if;
  if p_method = 'mp_local' and btrim(coalesce(p_ref, '')) = '' then raise exception 'DATOS:Escribí el número de operación de Mercado Pago.'; end if;$q$,
 $q$if p_method is null or (v_guard and p_method not in ('efectivo', 'mp_local', 'mp_qr'))
    or (not v_guard and p_method not in ('efectivo','pos','transferencia')) then
    raise exception 'DATOS:En boletería elegí efectivo, POS o transferencia. Recargá la página si ves los medios anteriores.';
  end if;
  if p_method in ('mp_local','pos','transferencia') and btrim(coalesce(p_ref,''))='' then
    raise exception 'DATOS:Registrá la referencia del pago ya confirmado.';
  end if;$q$],
 array[$q$case when p_method = 'efectivo' then 'efectivo' else 'mercadopago' end$q$,
 $q$case p_method when 'efectivo' then 'efectivo' when 'pos' then 'pos' when 'transferencia' then 'transferencia' else 'mercadopago' end$q$],
 array[$q$case when p_method = 'mp_local' then ' · Mercado Pago del local' else '' end$q$,
 $q$case p_method when 'mp_local' then ' · Mercado Pago del local' when 'pos' then ' · POS local confirmado por operador' when 'transferencia' then ' · Transferencia confirmada por operador' else '' end$q$]
 ];
begin
 for i in 1..array_length(changes,1) loop
  old:=changes[i][1];new:=changes[i][2];n:=case when i=2 then 2 else 1 end;
  if (length(v_def)-length(replace(v_def,new,'')))/length(new)=n then continue;end if;
  if (length(v_def)-length(replace(v_def,old,'')))/length(old)<>n then raise exception 'bol_sell cambió en el fragmento %: revisar antes de aplicar',i;end if;
  v_def:=replace(v_def,old,new);
 end loop;
 execute v_def;
end
$do$;

-- Capacidad para frontend compatible con bases anteriores.
create or replace function public.bol_counter_payments_ready() returns boolean
language plpgsql stable security definer set search_path=public as $$
declare c jsonb;
begin
 if auth.uid() is null then return false; end if;
 c:=public.bol_ctx(false);
 return c->>'role'<>'guarda' and c->>'caja' is not null and c->>'window_id' is not null;
end;
$$;
revoke all on function public.bol_counter_payments_ready() from public,anon;
grant execute on function public.bol_counter_payments_ready() to authenticated;
commit;
