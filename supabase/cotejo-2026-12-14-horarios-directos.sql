-- =====================================================================================
--  PANAMERICANO · COTEJO DE HORARIOS 2026-12-14: vender únicamente servicios directos
--  Fuente: PDF «HORARIOS PANAMERICANO DIRECTOS», página 1 (verificada en el handoff de implementación) y lo que la empresa
--  ya había informado (supabase/horarios-directos.sql). NO publicar sin la aprobación de Panamericano.
--  Va DESPUÉS de actualizar-2026-12-14-boleteria-operacion.sql. Se puede volver a ejecutar (no duplica nada).
--
--  Qué cambia en el contenido de la web (routes y booking), cotejando por recorrido y sentido, nunca por hora suelta:
--   · Ida San Salvador de Jujuy → La Quiaca (jj-lq):
--       directos: 00:15, 02:15, 09:30, 13:15, 15:00 (PDF pág. 1) y 20:10 (directo ya cargado; sus horas de paso son de la pág. 2,
--       que sigue pendiente de confirmar: NO se tocan);
--       Perico pasa a ser parada ANTERIOR al origen: 23:15 del día anterior (salida de las 00:15) y 01:15 (salida de las 02:15),
--       con el mismo viaje e inventario que la salida de Jujuy;
--       retiradas de la oferta (siguen en la lista de salidas para no perder el historial): 10:45, 11:00, 14:15, 17:00, 18:00,
--       19:00 y 23:00.
--   · Vuelta La Quiaca → San Salvador de Jujuy (lq-jj): directos 03:00, 09:20, 13:15 (*), 14:15 y 16:00. La 14:15 de la vuelta
--     NO se retira aunque coincida con una hora retirada de la ida. (*) El PDF dice 13:20 y la web 13:15: queda 13:15 hasta que
--     la empresa confirme.
--   · booking.directOnly = true: la web y la boletería venden solo esos directos, de terminal a terminal.
--  Lo que NO cambia: no borra salidas, horarios de paso, paradas ni tarifas; no toca otros recorridos (Iruya, Yrigoyen, El
--  Aguilar, Tilcara...). Con «solo directos» prendido esos recorridos dejan de ofrecerse (no son directos): si la empresa
--  quiere seguir vendiéndolos, hay que marcarlos como directos o apagar «solo directos».
--  Pendiente (no se carga): tarifa Perico → La Quiaca (route.preFares; sin ella, la boletería escribe el precio a mano) y la
--  vuelta hasta Perico (la pág. 1 trae 18:30, 19:30 y 21:30, pero esta etapa solo pide vender desde Perico).
-- =====================================================================================

-- PASO 1 · SOLO MIRAR (ejecutar y revisar antes del paso 2): ventas, reservas, bloqueos y cupos vivos en salidas futuras que
-- dejan de ofrecerse. No se cancelan: quedan como están y hay que avisar a esos pasajeros o reubicarlos.
select r.route_id as servicio, r.trip_date as fecha, r.trip_time as salida, r.source as canal, count(*) as asientos, string_agg(r.code, ', ') as codigos
  from public.reservations r
 where r.status <> 'cancelada' and r.trip_date >= (now() at time zone 'America/Argentina/Jujuy')::date
   and ((r.route_id = 'jj-lq' and r.trip_time not in ('00:15', '02:15', '09:30', '13:15', '15:00', '20:10'))
     or (r.route_id = 'lq-jj' and r.trip_time not in ('03:00', '09:20', '13:15', '14:15', '16:00'))
     or (r.route_id not in ('jj-lq', 'lq-jj')))
 group by 1, 2, 3, 4 order by 2, 3;

-- PASO 2 · PUBLICAR (con la aprobación de la empresa). El historial de la web guarda la versión anterior (Panel → Historial).
begin;
update public.site_content c
   set data = jsonb_set(jsonb_set(c.data, '{booking,directOnly}', 'true'::jsonb), '{routes}', (
     select jsonb_agg(
       case x.r ->> 'id'
         when 'jj-lq' then
           x.r
           -- 00:15 y 02:15 en la lista de salidas una sola vez (no se duplican si ya están)
           || jsonb_build_object('times', (select jsonb_agg(t order by t) from (select distinct t from jsonb_array_elements_text(coalesce(x.r -> 'times', '[]'::jsonb) || '["00:15", "02:15"]'::jsonb) t) u))
           || jsonb_build_object('pre', (select jsonb_agg(distinct p) from jsonb_array_elements_text(coalesce(x.r -> 'pre', '[]'::jsonb) || '["Perico"]'::jsonb) p))
           || jsonb_build_object('direct', (select jsonb_agg(distinct t order by t) from jsonb_array_elements_text(coalesce(x.r -> 'direct', '[]'::jsonb) || '["00:15", "02:15", "09:30", "13:15", "15:00", "20:10"]'::jsonb) t))
           || jsonb_build_object('retired', (select jsonb_agg(distinct t order by t) from jsonb_array_elements_text(coalesce(x.r -> 'retired', '[]'::jsonb) || '["10:45", "11:00", "14:15", "17:00", "18:00", "19:00", "23:00"]'::jsonb) t
                                              where x.r -> 'times' ? t))
           -- hora de paso por Perico de las dos salidas que vienen de ahí (PDF pág. 1); lo ya cargado se respeta
           || jsonb_build_object('passes', coalesce(x.r -> 'passes', '{}'::jsonb)
                || jsonb_build_object('00:15', jsonb_build_object('Perico', '23:15') || coalesce(x.r -> 'passes' -> '00:15', '{}'::jsonb))
                || jsonb_build_object('02:15', jsonb_build_object('Perico', '01:15') || coalesce(x.r -> 'passes' -> '02:15', '{}'::jsonb)))
         when 'lq-jj' then
           x.r || jsonb_build_object('direct', (select jsonb_agg(distinct t order by t) from jsonb_array_elements_text(coalesce(x.r -> 'direct', '[]'::jsonb) || '["03:00", "09:20", "13:15", "14:15", "16:00"]'::jsonb) t
                                                 where x.r -> 'times' ? t))
         else x.r
       end order by x.ord)
     from jsonb_array_elements(c.data -> 'routes') with ordinality as x(r, ord)))
 where c.id = 'main' and jsonb_typeof(c.data -> 'routes') = 'array';

-- PASO 3 · COMPROBAR (debe dar: directos de ida 00:15 02:15 09:30 13:15 15:00 20:10; Perico antes del origen; 7 retiradas;
-- vuelta con 03:00 09:20 13:15 14:15 16:00; 00:15 y 02:15 una sola vez cada una; directOnly = true).
select r ->> 'id' as servicio, r -> 'direct' as directos, r -> 'retired' as retiradas, r -> 'pre' as antes_del_origen,
       (select count(*) from jsonb_array_elements_text(r -> 'times') t where t in ('00:15', '02:15')) as veces_00_15_y_02_15,
       r -> 'passes' -> '00:15' ->> 'Perico' as perico_00_15, r -> 'passes' -> '02:15' ->> 'Perico' as perico_02_15,
       c.data -> 'booking' ->> 'directOnly' as solo_directos
  from public.site_content c, jsonb_array_elements(c.data -> 'routes') r
 where c.id = 'main' and r ->> 'id' in ('jj-lq', 'lq-jj');
commit;
