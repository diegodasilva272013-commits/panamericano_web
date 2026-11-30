-- =====================================================================================
--  PANAMERICANO · Horarios de paso de los coches DIRECTOS (los que pasó la empresa en el PDF "HORARIOS PANAMERICANO DIRECTOS")
--  Pegar TODO este archivo en: Supabase > SQL Editor > New query > Run.
--
--  Carga, en cada servicio, la hora a la que cada coche directo pasa por cada parada (campo "passes" del servicio, el mismo
--  que se edita en el panel: Horarios → el servicio → "Horario de paso por salida"). La boletería usa esas horas para
--  mostrar a qué hora pasa y a qué hora llega cada coche, y para no vender si el coche "NO ENTRA" en una parada.
--  - Solo AGREGA horarios de paso; no cambia las salidas, las paradas, las tarifas ni nada más de la web.
--  - Se puede volver a ejecutar: lo que ya estaba cargado de esas salidas se reemplaza por lo mismo.
--  - Después de ejecutarlo se puede ver y editar todo en el panel, sin necesidad de volver acá.
--
--  Notas del PDF:
--  · Los dos primeros coches de la ida (Jujuy 0:15 y 2:15) vienen de Perico (23:15 y 1:15). Perico no es parada de este servicio en la web.
--  · Los directos no figuran en Purmamarca ni Maimará: esas paradas quedan sin horario cargado (no se inventa).
--  · Vuelta de las 3:00: el coche NO ENTRA en Tilcara (se carga como "no").
--  · La empresa pone La Quiaca 13:20 en la vuelta y la web publica 13:15: esa columna está al final, comentada, para cargarla
--    cuando se confirme cuál es la hora correcta.
-- =====================================================================================

update public.site_content
   set data = jsonb_set(data, '{routes}', (
     select jsonb_agg(
              case r ->> 'id'
                when 'jj-lq' then jsonb_set(r, '{passes}', coalesce(r -> 'passes', '{}'::jsonb) || '{"00:15":{"Tilcara":"01:45","Humahuaca":"02:15","Abra Pampa":"03:30","La Quiaca":"04:45"},"02:15":{"Tilcara":"03:45","Humahuaca":"04:15","Abra Pampa":"06:00","La Quiaca":"06:50"},"09:30":{"Tilcara":"10:55","Humahuaca":"11:30","Abra Pampa":"12:50","La Quiaca":"13:40"},"13:15":{"Tilcara":"14:35","Humahuaca":"15:15","Abra Pampa":"16:30","La Quiaca":"17:15"},"15:00":{"Tilcara":"16:30","Humahuaca":"17:15","Abra Pampa":"18:30","La Quiaca":"19:15"},"20:10":{"Tilcara":"21:30","Humahuaca":"22:30","Abra Pampa":"23:30","La Quiaca":"00:45"}}'::jsonb)
                when 'lq-jj' then jsonb_set(r, '{passes}', coalesce(r -> 'passes', '{}'::jsonb) || '{"03:00":{"Abra Pampa":"03:45","Humahuaca":"05:00","Tilcara":"no","San Salvador de Jujuy":"07:00"},"09:20":{"Abra Pampa":"10:00","Humahuaca":"11:00","Tilcara":"11:45","San Salvador de Jujuy":"13:15"},"14:15":{"Abra Pampa":"15:00","Humahuaca":"16:20","Tilcara":"17:00","San Salvador de Jujuy":"18:40"},"16:00":{"Abra Pampa":"17:00","Humahuaca":"18:30","Tilcara":"19:00","San Salvador de Jujuy":"20:50"}}'::jsonb)
                else r
              end order by ord)
       from jsonb_array_elements(data -> 'routes') with ordinality as x(r, ord)))
 where id = 'main' and jsonb_typeof(data -> 'routes') = 'array';

-- Cuando se confirme que la vuelta sale a las 13:20 (hoy la web dice 13:15), agregar esa salida en el panel y correr esto:
-- update public.site_content set data = jsonb_set(data, '{routes}', (select jsonb_agg(case r ->> 'id' when 'lq-jj'
--   then jsonb_set(r, '{passes}', coalesce(r -> 'passes', '{}'::jsonb) || '{"13:20":{"Abra Pampa":"14:00","Humahuaca":"15:30","Tilcara":"16:15","San Salvador de Jujuy":"17:50"}}'::jsonb) else r end order by ord)
--   from jsonb_array_elements(data -> 'routes') with ordinality as x(r, ord))) where id = 'main';

-- Para comprobar:
select r ->> 'id' as servicio, jsonb_object_keys(r -> 'passes') as salida
  from public.site_content, jsonb_array_elements(data -> 'routes') r
 where id = 'main' and r ? 'passes' order by 1, 2;
