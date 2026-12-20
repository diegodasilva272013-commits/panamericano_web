-- Ventanilla: cerrar la venta al llegar al minuto de embarque publicado.
-- No cambia ventas, reservas, caja ni reglas de a bordo.
begin;
do $patch$
declare
  f regprocedure := 'public.bol_sell(text,date,text,integer,integer,text[],jsonb,numeric,text,text,text,uuid)'::regprocedure;
  body text := pg_get_functiondef(f);
  old text := $old$elsif v_now > v_dep + (case when v_mins is not null then make_interval(mins => v_mins + 15) else interval '8 hours' end) then$old$;
  new text := $new$elsif (v_mins is not null and v_now >= v_dep + make_interval(mins => v_mins))
     or (v_mins is null and v_now > v_dep + interval '8 hours') then$new$;
begin
  if strpos(body, new) > 0 then return; end if;
  if (length(body) - length(replace(body, old, ''))) <> length(old) then
    raise exception 'No se reconoce el control de horario en bol_sell; no se aplicó ningún cambio.';
  end if;
  execute replace(body, old, new);
end
$patch$;
commit;
