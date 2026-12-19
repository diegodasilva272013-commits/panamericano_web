-- Vuelve los horarios a como estaban antes del 19/12/2026 (respaldo en public.respaldo_20261219_horarios).
-- El 19/12 se sacó «Retirada» (route.retired) de las salidas que la migración horarios_y_tarifas_2026 del 14/12 había dado de
-- baja solo por no ser directas. Quedó dada de baja únicamente La Quiaca 13:15 (la planilla la reemplazó por 13:20).
-- Ojo: esto pisa todo el contenido de la web con el respaldo; si el panel guardó cambios después, revisá antes de correrlo.
begin;
update public.site_content c set data = b.data from public.respaldo_20261219_horarios b where c.id = 'main' and b.id = 'main';
commit;
