-- APLICAR solo después de cotejar la base real y generar respaldo privado.
-- La caja y sus ventas NO se tocan. La venta desde otras localidades es
-- exclusiva de las ventanillas físicas de San Salvador de Jujuy.
begin;
create or replace function public.bol_window_central_scope() returns trigger
language plpgsql set search_path=public as $$
begin
  new.sells_all := lower(btrim(new.boleteria)) = 'san salvador de jujuy';
  return new;
end;
$$;
revoke all on function public.bol_window_central_scope() from public, anon, authenticated;
drop trigger if exists bol_window_central_scope on public.bol_windows;
create trigger bol_window_central_scope before insert or update of boleteria,sells_all
on public.bol_windows for each row execute function public.bol_window_central_scope();
update public.bol_windows
set sells_all=lower(btrim(boleteria))='san salvador de jujuy'
where sells_all is distinct from (lower(btrim(boleteria))='san salvador de jujuy');

-- La venta ya tiene una regla para admin con caja no central. Asegurar
-- la misma condición al pedir descuento (no permitir bypass al admin).
do $$
declare
 f text;
 old text := $q$if lower(btrim(public.bol_place(v_route, p_from))) <> lower(btrim(v_ctx ->> 'boleteria')) and not (v_ctx ->> 'admin')::boolean
     and not coalesce((v_ctx ->> 'sells_all')::boolean, false) then$q$;
 replacement text := $q$if lower(btrim(public.bol_place(v_route, p_from))) <> lower(btrim(v_ctx ->> 'boleteria'))
     and not coalesce((v_ctx ->> 'sells_all')::boolean, false) then$q$;
begin
 f:=pg_get_functiondef('public.bol_discount_request(text,date,text,integer,integer,text[],text,numeric)'::regprocedure);
 if position(replacement in f)=0 then
  if (length(f)-length(replace(f,old,'')))/length(old)<>1 then raise exception 'Definición distinta: revisar bol_discount_request antes de aplicar';end if;
  execute replace(f,old,replacement);
 end if;
end;
$$;
commit;
