-- =====================================================================================
--  PANAMERICANO · HORARIOS Y TARIFAS 2026: quedan solo los servicios directos de la planilla
--  Fuente aprobada: «horarios y tarifas 2026.XLS» (PANAMERICANO DE JUJUY S.A., SERVICIOS DIRECTO - TERMINAL A TERMINAL
--  y TARIFAS), recibida el 14/12/2026 junto con sus tres imágenes. Va DESPUÉS de actualizar-2026-12-14-boleteria-operacion.sql.
--  Se puede volver a ejecutar: deja siempre lo mismo (no duplica salidas, paradas ni tarifas).
--
--  Lo que queda a la venta (todo lo demás sale de la oferta, sin borrar nada):
--   · Ida Perico / San Salvador de Jujuy → La Quiaca (jj-lq): 00:15, 02:15, 09:30, 13:15, 15:00 y 20:10.
--       Perico sube a las 23:15 del día ANTERIOR (coche de las 00:15) y a las 00:15 (coche de las 02:15). Es el mismo viaje
--       y el mismo inventario que la salida de Jujuy. Las demás salidas no pasan por Perico.
--       Paradas: Tilcara, Humahuaca, Abra Pampa y La Quiaca. Purmamarca y Maimará no figuran: los directos no entran.
--   · Vuelta La Quiaca → San Salvador de Jujuy / Perico (lq-jj): 03:00, 09:20, 13:20, 14:15 y 16:00.
--       La de las 03:00 no entra en Tilcara. Siguen hasta Perico la de las 13:20 (18:30), 14:15 (19:30) y 16:00 (21:30).
--       La planilla dice 13:20: la salida de las 13:15 que había en la web queda retirada y se suma la de las 13:20.
--   · Tarifas por tramo (route.pairFares), tal cual la planilla. La planilla trae la ida y aclara «El valor de la tarifa es el
--     mismo importe, sin importar en cuál de estas localidades se inicie el viaje»: la vuelta lleva el mismo importe para el
--     mismo par de localidades (La Quiaca → Jujuy = Jujuy → La Quiaca = $ 27.000). Jujuy ↔ Perico no tiene tarifa: no se vende.
--   · Con «Solo directos» (booking.directOnly) prendido, se venden únicamente esas salidas y esos tramos con tarifa.
--  Lo que sale de la oferta: las demás salidas de Jujuy ↔ La Quiaca y todos los demás servicios (Iruya, Hipólito Yrigoyen,
--  Mina El Aguilar, salidas desde Tilcara, Perico por Palpalá). Quedan en route.times y se marcan en route.retired:
--  el historial, las ventas ya hechas y los reportes no cambian. Panel → Historial guarda la versión anterior del contenido.
-- =====================================================================================

begin;

-- La planilla, tal cual («x» = ese coche no pasa por ahí → "no"). Las paradas que la planilla no nombra (Purmamarca,
-- Maimará) quedan "no" en las salidas directas.
create temp table planilla_2026 on commit drop as select $json${
  "jj-lq": {
    "direct": ["00:15", "02:15", "09:30", "13:15", "15:00", "20:10"],
    "pre": ["Perico"], "addStops": [], "noEntra": ["Purmamarca", "Maimará"],
    "passes": {
      "00:15": {"Perico": "23:15", "Tilcara": "01:45", "Humahuaca": "02:15", "Abra Pampa": "03:30", "La Quiaca": "04:45"},
      "02:15": {"Perico": "00:15", "Tilcara": "03:45", "Humahuaca": "04:15", "Abra Pampa": "06:00", "La Quiaca": "06:50"},
      "09:30": {"Perico": "no", "Tilcara": "10:55", "Humahuaca": "11:30", "Abra Pampa": "12:50", "La Quiaca": "13:40"},
      "13:15": {"Perico": "no", "Tilcara": "14:35", "Humahuaca": "15:15", "Abra Pampa": "16:30", "La Quiaca": "17:15"},
      "15:00": {"Perico": "no", "Tilcara": "16:30", "Humahuaca": "17:15", "Abra Pampa": "18:30", "La Quiaca": "19:15"},
      "20:10": {"Perico": "no", "Tilcara": "21:30", "Humahuaca": "22:30", "Abra Pampa": "23:30", "La Quiaca": "00:45"}
    },
    "pairFares": {
      "Perico": {"Tilcara": 14000, "Humahuaca": 19000, "Abra Pampa": 27000, "La Quiaca": 30000},
      "San Salvador de Jujuy": {"Tilcara": 9000, "Humahuaca": 12000, "Abra Pampa": 21000, "La Quiaca": 27000},
      "Tilcara": {"Humahuaca": 4500, "Abra Pampa": 14500, "La Quiaca": 21000},
      "Humahuaca": {"Abra Pampa": 10000, "La Quiaca": 17000},
      "Abra Pampa": {"La Quiaca": 6000}
    },
    "to": "La Quiaca", "note": "Servicio directo de terminal a terminal: Tilcara, Humahuaca, Abra Pampa y La Quiaca."
  },
  "lq-jj": {
    "direct": ["03:00", "09:20", "13:20", "14:15", "16:00"],
    "pre": [], "addStops": ["Perico"], "noEntra": ["Maimará", "Purmamarca"],
    "passes": {
      "03:00": {"Abra Pampa": "03:45", "Humahuaca": "05:00", "Tilcara": "no", "San Salvador de Jujuy": "07:00", "Perico": "no"},
      "09:20": {"Abra Pampa": "10:00", "Humahuaca": "11:00", "Tilcara": "11:45", "San Salvador de Jujuy": "13:15", "Perico": "no"},
      "13:20": {"Abra Pampa": "14:00", "Humahuaca": "15:20", "Tilcara": "16:15", "San Salvador de Jujuy": "17:50", "Perico": "18:30"},
      "14:15": {"Abra Pampa": "15:00", "Humahuaca": "16:20", "Tilcara": "17:00", "San Salvador de Jujuy": "18:40", "Perico": "19:30"},
      "16:00": {"Abra Pampa": "17:00", "Humahuaca": "18:30", "Tilcara": "19:00", "San Salvador de Jujuy": "20:50", "Perico": "21:30"}
    },
    "pairFares": {
      "La Quiaca": {"Abra Pampa": 6000, "Humahuaca": 17000, "Tilcara": 21000, "San Salvador de Jujuy": 27000, "Perico": 30000},
      "Abra Pampa": {"Humahuaca": 10000, "Tilcara": 14500, "San Salvador de Jujuy": 21000, "Perico": 27000},
      "Humahuaca": {"Tilcara": 4500, "San Salvador de Jujuy": 12000, "Perico": 19000},
      "Tilcara": {"San Salvador de Jujuy": 9000, "Perico": 14000}
    },
    "note": "Servicio directo de terminal a terminal hacia Jujuy; algunas salidas siguen hasta Perico."
  }
}$json$::jsonb as p;

-- PASO 1 · SOLO MIRAR: ventas, reservas, bloqueos y cupos vivos de viajes futuros que dejan de ofrecerse (otra salida,
-- otro servicio, o un tramo sin tarifa en la planilla). NO se cancelan: quedan como están y hay que avisar o reubicar.
select r.route_id as servicio, r.trip_date as fecha, r.trip_time as salida, r.from_name as sube, r.to_name as baja, r.source as canal,
       count(*) as asientos, string_agg(r.code, ', ') as codigos
  from public.reservations r, planilla_2026 x
 where r.status <> 'cancelada' and r.trip_date >= (now() at time zone 'America/Argentina/Jujuy')::date
   and not (x.p ? r.route_id
            and x.p -> r.route_id -> 'direct' ? r.trip_time
            and coalesce((x.p -> r.route_id -> 'pairFares' -> r.from_name ->> r.to_name)::numeric, 0) > 0)
 group by 1, 2, 3, 4, 5, 6 order by 2, 3;

-- PASO 2 · PUBLICAR (con la aprobación de la empresa; Diego la dio el 14/12 al mandar la planilla).
do $cotejo$
declare v_routes jsonb := '[]'::jsonb; r jsonb; p jsonb; v_times jsonb; v_stops jsonb; v_passes jsonb; t text; s text; v_no jsonb;
begin
  for r in select x.r from site_content c, jsonb_array_elements(c.data -> 'routes') with ordinality x(r, ord) where c.id = 'main' order by x.ord loop
    select x.p -> (r ->> 'id') into p from planilla_2026 x;
    if p is null then
      -- servicio que no está en la planilla: todas sus salidas quedan retiradas (siguen en la lista, para el historial)
      r := r || jsonb_build_object('retired', coalesce(r -> 'times', '[]'::jsonb), 'direct', '[]'::jsonb);
    else
      -- salidas: las de antes + las de la planilla que falten, sin repetir, en orden
      select jsonb_agg(distinct e.v order by e.v) into v_times
        from jsonb_array_elements_text(coalesce(r -> 'times', '[]'::jsonb) || (p -> 'direct')) e(v);
      -- paradas: las de antes + las nuevas al final (Perico en la vuelta), sin repetir
      v_stops := coalesce(r -> 'stops', '[]'::jsonb);
      for s in select jsonb_array_elements_text(p -> 'addStops') loop
        if not v_stops ? s then v_stops := v_stops || to_jsonb(s); end if;
      end loop;
      -- horas de paso de cada directo: las de la planilla mandan; las paradas que la planilla no nombra quedan "no"
      v_passes := coalesce(r -> 'passes', '{}'::jsonb);
      select coalesce(jsonb_object_agg(e.v, 'no'), '{}'::jsonb) into v_no from jsonb_array_elements_text(p -> 'noEntra') e(v);
      for t in select jsonb_array_elements_text(p -> 'direct') loop
        v_passes := v_passes || jsonb_build_object(t, coalesce(v_passes -> t, '{}'::jsonb) || v_no || (p -> 'passes' -> t));
      end loop;
      r := r || jsonb_build_object(
        'times', v_times, 'stops', v_stops, 'pre', p -> 'pre', 'passes', v_passes,
        'direct', p -> 'direct',
        'retired', (select coalesce(jsonb_agg(e.v order by e.v), '[]'::jsonb) from jsonb_array_elements_text(v_times) e(v) where not (p -> 'direct') ? e.v),
        'pairFares', p -> 'pairFares', 'note', p -> 'note');
      if p ? 'to' then r := r || jsonb_build_object('to', p -> 'to'); end if;
      if jsonb_array_length(p -> 'pre') = 0 then r := r - 'pre'; end if;
    end if;
    v_routes := v_routes || jsonb_build_array(r);
  end loop;

  update site_content c
     set data = jsonb_set(jsonb_set(c.data, '{routes}', v_routes), '{booking,directOnly}', 'true'::jsonb)
   where c.id = 'main';
end
$cotejo$;

-- PASO 3 · COMPROBAR. Tiene que dar: ida 00:15 02:15 09:30 13:15 15:00 20:10 con Perico 23:15 y 00:15; vuelta 03:00 09:20 13:20
-- 14:15 16:00 con Perico 18:30 19:30 21:30; 00:15, 02:15 y 13:20 una sola vez; 14 tramos con tarifa en la ida y 14 en la vuelta;
-- los demás servicios sin ninguna salida a la venta; directOnly = true. Si algo no da, la transacción se cancela.
do $chk$
declare v jsonb; v_ida jsonb; v_vta jsonb; v_otros int;
begin
  select c.data into v from site_content c where c.id = 'main';
  select r into v_ida from jsonb_array_elements(v -> 'routes') r where r ->> 'id' = 'jj-lq';
  select r into v_vta from jsonb_array_elements(v -> 'routes') r where r ->> 'id' = 'lq-jj';
  if v -> 'booking' ->> 'directOnly' is distinct from 'true' then raise exception 'COTEJO: «Solo directos» no quedó prendido.'; end if;
  if v_ida -> 'direct' is distinct from '["00:15", "02:15", "09:30", "13:15", "15:00", "20:10"]'::jsonb then raise exception 'COTEJO: directos de ida %', v_ida -> 'direct'; end if;
  if v_vta -> 'direct' is distinct from '["03:00", "09:20", "13:20", "14:15", "16:00"]'::jsonb then raise exception 'COTEJO: directos de vuelta %', v_vta -> 'direct'; end if;
  if v_ida -> 'passes' -> '00:15' ->> 'Perico' is distinct from '23:15' or v_ida -> 'passes' -> '02:15' ->> 'Perico' is distinct from '00:15' then raise exception 'COTEJO: Perico de ida'; end if;
  if v_vta -> 'passes' -> '13:20' ->> 'Perico' is distinct from '18:30' or v_vta -> 'passes' -> '16:00' ->> 'Perico' is distinct from '21:30' then raise exception 'COTEJO: Perico de vuelta'; end if;
  if (select count(*) from jsonb_array_elements_text(v_ida -> 'times') t where t in ('00:15', '02:15')) <> 2
     or (select count(*) from jsonb_array_elements_text(v_vta -> 'times') t where t = '13:20') <> 1 then raise exception 'COTEJO: salidas repetidas'; end if;
  if (select count(*) from jsonb_each(v_ida -> 'pairFares') a, jsonb_each(a.value) b) <> 14
     or (select count(*) from jsonb_each(v_vta -> 'pairFares') a, jsonb_each(a.value) b) <> 14 then raise exception 'COTEJO: cantidad de tramos con tarifa'; end if;
  select count(*) into v_otros from jsonb_array_elements(v -> 'routes') r, jsonb_array_elements_text(r -> 'times') t
   where not coalesce(r -> 'retired', '[]'::jsonb) ? t and not coalesce(r -> 'direct', '[]'::jsonb) ? t;
  if v_otros > 0 then raise exception 'COTEJO: quedaron % salidas a la venta fuera de la planilla.', v_otros; end if;
end
$chk$;

select r ->> 'id' as servicio, r -> 'direct' as directos, jsonb_array_length(coalesce(r -> 'retired', '[]'::jsonb)) as retiradas,
       r -> 'stops' as paradas, r -> 'pre' as antes_del_origen,
       (select count(*) from jsonb_each(coalesce(r -> 'pairFares', '{}'::jsonb)) a, jsonb_each(a.value) b) as tramos_con_tarifa
  from site_content c, jsonb_array_elements(c.data -> 'routes') r where c.id = 'main';
commit;
