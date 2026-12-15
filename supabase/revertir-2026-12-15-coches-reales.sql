-- Vuelve atrás actualizar-2026-12-15-coches-reales.sql. Correr solo si hace falta.
-- 1) Las tres funciones vuelven exactamente a como estaban (copia tomada antes del cambio).
-- 2) Se sacan los coches que cargó la planilla, salvo los que ya estén asignados a alguna salida (esos quedan, para no
--    dejar salidas sin mapa; se avisa cuáles).
do $$
declare f record; v_kept text;
begin
  if to_regclass('respaldo_20261215_coches.funciones') is null then raise exception 'No está el respaldo respaldo_20261215_coches'; end if;
  for f in select definicion from respaldo_20261215_coches.funciones loop execute f.definicion; end loop;

  select string_agg(c.number, ', ' order by c.number) into v_kept from public.coaches c
   where c.source = 'Planilla de coches de la empresa enviada por Diego el 14/12/2026 (interno, capacidad y ubicación de butacas)'
     and exists (select 1 from public.trip_assignments a where a.coach_id = c.id);
  delete from public.coaches c
   where c.source = 'Planilla de coches de la empresa enviada por Diego el 14/12/2026 (interno, capacidad y ubicación de butacas)'
     and not exists (select 1 from public.trip_assignments a where a.coach_id = c.id)
     and not exists (select 1 from respaldo_20261215_coches.coaches b where b.number = c.number);
  if v_kept is not null then raise notice 'Quedan cargados (tienen salidas asignadas): %', v_kept; end if;
end $$;
