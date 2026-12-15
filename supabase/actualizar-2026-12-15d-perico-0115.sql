-- Panamericano · Perico: corrección recibida el 15/12 para el directo de Jujuy de las 02:15.
-- Aplicar después del cotejo del 14/12. No volver a ejecutar ese cotejo después de este ajuste.
-- No crea viajes ni mueve reservas: solo corrige la hora de embarque en Perico en el mismo servicio.
begin;
do $perico$
declare
  v_data jsonb;
  v_route jsonb;
  v_matches integer;
  v_index text;
  v_previous text;
  v_confirmed constant text := '01:15';
begin
  select data into v_data from public.site_content where id = 'main' for update;
  if jsonb_typeof(v_data -> 'routes') is distinct from 'array' then
    raise exception 'Perico: no se encontró el cuadro de horarios publicado.';
  end if;

  select count(*), min((i - 1)::text) into v_matches, v_index
    from jsonb_array_elements(v_data -> 'routes') with ordinality as x(r, i)
   where r ->> 'from' = 'San Salvador de Jujuy'
     and (r -> 'stops') ? 'La Quiaca'
     and (r -> 'pre') ? 'Perico'
     and (r -> 'direct') ? '02:15';
  if v_matches <> 1 then
    raise exception 'Perico: se esperaba un único servicio directo de San Salvador de Jujuy a La Quiaca con Perico antes del origen, se encontraron %.', v_matches;
  end if;

  v_route := v_data -> 'routes' -> v_index::int;
  if not coalesce((v_route -> 'times') ? '02:15', false)
     or not coalesce((v_route -> 'pre') ? 'Perico', false)
     or v_route #>> '{passes,00:15,Perico}' is distinct from '23:15' then
    raise exception 'Perico: no se reconocen ambos viajes del cotejo. Revisar el panel antes de aplicar.';
  end if;
  v_previous := v_route #>> '{passes,02:15,Perico}';
  if v_previous = v_confirmed then
    return; -- el panel ya tiene la hora correcta
  end if;
  if v_previous is distinct from '00:15' then
    raise exception 'Perico: la hora actual no coincide con el dato anterior esperado (00:15). Revisar antes de sobrescribir.';
  end if;

  update public.site_content
     set data = jsonb_set(v_data, array['routes', v_index, 'passes', '02:15', 'Perico'], to_jsonb(v_confirmed), false)
   where id = 'main';
end
$perico$;
commit;
