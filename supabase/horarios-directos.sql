-- =====================================================================================
--  PANAMERICANO · Qué coches paran en cada parada y a qué hora pasan los DIRECTOS
--  (según el PDF "HORARIOS PANAMERICANO DIRECTOS" y lo explicado por la empresa)
--  Pegar TODO este archivo en: Supabase > SQL Editor > New query > Run.
--
--  Carga, salida por salida, el campo "passes" del servicio: la hora a la que cada coche directo pasa por cada parada y,
--  con "no", las paradas donde un coche NO entra. Es el mismo dato que se ve y se edita en el panel:
--  Horarios → el servicio → Datos del servicio → "Horario de paso por salida".
--  Efectos:
--   · La web (horarios y reservas) y la boletería solo ofrecen un coche en las paradas donde de verdad entra.
--     Ejemplo: al elegir Purmamarca desde Jujuy, solo aparecen las 6:15, 10:45 y 17:00.
--   · La boletería muestra a qué hora pasa y a qué hora llega cada directo, y no vende ahí si el coche no entra.
--  - Solo AGREGA ese dato; no cambia las salidas, las paradas, las tarifas ni nada más de la web.
--  - Solo se cargan salidas que el servicio ya tiene publicadas. Se puede volver a ejecutar: lo ya cargado de esas salidas se une con esto.
--
--  Lo que dijo la empresa y se cargó:
--  · Los directos (ida: 0:15, 2:15, 9:30, 13:15, 15:00, 20:10 · vuelta: 3:00, 9:20, 14:15, 16:00) no entran en Purmamarca ni en Maimará.
--  · De las salidas de Jujuy a La Quiaca que NO son directas, ninguna entra en Purmamarca: ahí paran solo el servicio de las 6:15
--    (a Iruya) y los de las 10:45 y 17:00 (a Hipólito Yrigoyen). El de las 9:00 va directo a Iruya y no entra en Purmamarca.
--  · Vuelta de las 3:00: el coche NO ENTRA en Tilcara.
--  · Perico: los coches de Jujuy 0:15 y 2:15 vienen de Perico (23:15 y 1:15); las vueltas de las 14:15 y 16:00 siguen hasta Perico (19:30 y 21:30).
--  · Se empieza con los servicios directos: las salidas comunes de Jujuy → La Quiaca y de La Quiaca → Jujuy se marcan como "no se muestra en la web"
--    (se pueden volver a mostrar en el panel: Horario de paso por salida → columna "En la web"). La boletería las sigue viendo.
--  Pendiente de confirmar (no se cargó): Maimará en las salidas comunes, y la vuelta de las 13:20 (el PDF dice 13:20 y la web 13:15, que queda visible).
-- =====================================================================================

update public.site_content
   set data = jsonb_set(data, '{routes}', (
     select jsonb_agg(
              case r ->> 'id'
                when 'jj-lq' then jsonb_set(jsonb_set(r, '{passes}', coalesce(r -> 'passes', '{}'::jsonb) || coalesce((select jsonb_object_agg(k, coalesce(r -> 'passes' -> k, '{}'::jsonb) || v) from jsonb_each('{"00:15":{"Tilcara":"01:45","Humahuaca":"02:15","Abra Pampa":"03:30","La Quiaca":"04:45","Purmamarca":"no","Maimará":"no","Perico":"23:15"},"02:15":{"Tilcara":"03:45","Humahuaca":"04:15","Abra Pampa":"06:00","La Quiaca":"06:50","Purmamarca":"no","Maimará":"no","Perico":"01:15"},"09:30":{"Tilcara":"10:55","Humahuaca":"11:30","Abra Pampa":"12:50","La Quiaca":"13:40","Purmamarca":"no","Maimará":"no"},"13:15":{"Tilcara":"14:35","Humahuaca":"15:15","Abra Pampa":"16:30","La Quiaca":"17:15","Purmamarca":"no","Maimará":"no"},"15:00":{"Tilcara":"16:30","Humahuaca":"17:15","Abra Pampa":"18:30","La Quiaca":"19:15","Purmamarca":"no","Maimará":"no"},"20:10":{"Tilcara":"21:30","Humahuaca":"22:30","Abra Pampa":"23:30","La Quiaca":"00:45","Purmamarca":"no","Maimará":"no"},"04:45":{"Purmamarca":"no"},"06:15":{"Purmamarca":"no"},"07:45":{"Purmamarca":"no"},"08:30":{"Purmamarca":"no"},"09:00":{"Purmamarca":"no"},"10:45":{"Purmamarca":"no"},"11:00":{"Purmamarca":"no"},"14:15":{"Purmamarca":"no"},"17:00":{"Purmamarca":"no"},"18:00":{"Purmamarca":"no"},"19:00":{"Purmamarca":"no"},"23:00":{"Purmamarca":"no"}}'::jsonb) as n(k, v) where r -> 'times' ? k), '{}'::jsonb)), '{hide}', coalesce((select jsonb_agg(distinct x) from jsonb_array_elements_text(coalesce(r -> 'hide', '[]'::jsonb) || '["04:45","06:15","07:45","08:30","09:00","10:45","11:00","14:15","17:00","18:00","19:00","23:00"]'::jsonb) as u(x) where r -> 'times' ? x), '[]'::jsonb))
                when 'lq-jj' then jsonb_set(jsonb_set(r, '{passes}', coalesce(r -> 'passes', '{}'::jsonb) || coalesce((select jsonb_object_agg(k, coalesce(r -> 'passes' -> k, '{}'::jsonb) || v) from jsonb_each('{"03:00":{"Abra Pampa":"03:45","Humahuaca":"05:00","Tilcara":"no","San Salvador de Jujuy":"07:00","Purmamarca":"no","Maimará":"no"},"09:20":{"Abra Pampa":"10:00","Humahuaca":"11:00","Tilcara":"11:45","San Salvador de Jujuy":"13:15","Purmamarca":"no","Maimará":"no"},"14:15":{"Abra Pampa":"15:00","Humahuaca":"16:20","Tilcara":"17:00","San Salvador de Jujuy":"18:40","Purmamarca":"no","Maimará":"no","Perico":"19:30"},"16:00":{"Abra Pampa":"17:00","Humahuaca":"18:30","Tilcara":"19:00","San Salvador de Jujuy":"20:50","Purmamarca":"no","Maimará":"no","Perico":"21:30"}}'::jsonb) as n(k, v) where r -> 'times' ? k), '{}'::jsonb)), '{hide}', coalesce((select jsonb_agg(distinct x) from jsonb_array_elements_text(coalesce(r -> 'hide', '[]'::jsonb) || '["07:15","10:40","18:00","19:30","21:00","23:00"]'::jsonb) as u(x) where r -> 'times' ? x), '[]'::jsonb))
                when 'jj-hy' then jsonb_set(r, '{passes}', coalesce(r -> 'passes', '{}'::jsonb) || coalesce((select jsonb_object_agg(k, coalesce(r -> 'passes' -> k, '{}'::jsonb) || v) from jsonb_each('{"09:00":{"Purmamarca":"no"}}'::jsonb) as n(k, v) where r -> 'times' ? k), '{}'::jsonb))
                else r
              end order by ord)
       from jsonb_array_elements(data -> 'routes') with ordinality as x(r, ord)))
 where id = 'main' and jsonb_typeof(data -> 'routes') = 'array';

-- Para comprobar (debe listar las salidas con su horario de paso):
select r ->> 'id' as servicio, p.key as salida, p.value as paradas
  from public.site_content, jsonb_array_elements(data -> 'routes') r, jsonb_each(r -> 'passes') p
 where id = 'main' and r ? 'passes' order by 1, 2;
