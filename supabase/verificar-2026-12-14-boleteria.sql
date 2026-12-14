-- =====================================================================================
--  PANAMERICANO · VERIFICAR el pase 2026-12-14 (boletería + horarios y tarifas 2026). SOLO LECTURA: no cambia nada.
--  Correr después de: respaldar-2026-12-14-antes-de-boleteria.sql → actualizar-2026-12-14-boleteria-operacion.sql →
--  cotejo-2026-12-14-horarios-directos.sql. Cada fila tiene que dar ok = true.
-- =====================================================================================
with c as (select data from public.site_content where id = 'main'),
ida as (select r from c, jsonb_array_elements(c.data -> 'routes') r where r ->> 'id' = 'jj-lq'),
vta as (select r from c, jsonb_array_elements(c.data -> 'routes') r where r ->> 'id' = 'lq-jj')
select * from (values
  ('respaldo tomado antes (respaldo_20261214)', to_regclass('respaldo_20261214._functions') is not null),
  ('respaldo: las reservas copiadas son las de antes', (select count(*) from respaldo_20261214.reservations) <= (select count(*) from public.reservations)),
  ('tablas nuevas creadas', to_regclass('public.bol_cash_sessions') is not null and to_regclass('public.bol_discount_codes') is not null
                            and to_regclass('public.coaches') is not null and to_regclass('public.bol_offline_sales') is not null),
  ('venta nueva con descuento (bol_sell)', to_regprocedure('public.bol_sell(text, date, text, integer, integer, text[], jsonb, numeric, text, text, text, uuid)') is not null),
  ('la venta vieja ya no existe', to_regprocedure('public.bol_sell(text, date, text, integer, integer, text[], jsonb, numeric, text, text, text)') is null),
  ('la web sigue reservando (book_seats para anon)', has_function_privilege('anon', 'public.book_seats(text, date, text, integer, integer, text[], jsonb, text, text)', 'execute')),
  ('las tablas nuevas no se leen desde el navegador', not has_table_privilege('authenticated', 'public.bol_discount_codes', 'select')
                                                     and not has_table_privilege('anon', 'public.bol_cash_sessions', 'select')),
  ('el código de descuento no se guarda en claro', not exists (select 1 from information_schema.columns where table_name = 'bol_discount_codes' and column_name in ('code', 'plain'))),
  ('permisos nuevos en el catálogo', (select count(*) from public.acc_permissions where key in ('boleteria.descuentos', 'boleteria.contingencia', 'servicios.coches', 'servicios.diagrama')) = 4),
  ('auditoría en las tablas nuevas', exists (select 1 from pg_trigger where tgname = 'auditoria' and tgrelid = 'public.bol_cash_sessions'::regclass)),
  ('venta sin internet apagada', coalesce((select (data -> 'booking' ->> 'offlineEnabled')::boolean from c), false) = false),
  ('solo directos prendido', (select data -> 'booking' ->> 'directOnly' from c) = 'true'),
  ('ida: 6 directos de la planilla', (select r -> 'direct' from ida) = '["00:15", "02:15", "09:30", "13:15", "15:00", "20:10"]'::jsonb),
  ('vuelta: 5 directos de la planilla', (select r -> 'direct' from vta) = '["03:00", "09:20", "13:20", "14:15", "16:00"]'::jsonb),
  ('Perico 23:15 (00:15) y 00:15 (02:15)', (select r -> 'passes' -> '00:15' ->> 'Perico' = '23:15' and r -> 'passes' -> '02:15' ->> 'Perico' = '00:15' from ida)),
  ('tarifas: Jujuy → La Quiaca $ 27.000 y Perico → La Quiaca $ 30.000', (select public.bol_fare(r, 0, 6) = 27000 and public.bol_fare(r, -1, 6) = 30000 from ida)),
  ('tarifa de vuelta La Quiaca → Perico $ 30.000', (select public.bol_fare(r, 0, 7) = 30000 from vta)),
  ('regla: Jujuy → Purmamarca no se vende', (select public.bol_offer_error(r, '09:30', 0, 1, 'boleteria') is not null from ida)),
  ('regla: la vuelta 13:15 está retirada', (select public.bol_offer_error(r, '13:15', 0, 6, 'boleteria') like 'NO_DISPONIBLE%' from vta)),
  ('regla: ningún otro servicio a la venta', not exists (select 1 from c, jsonb_array_elements(c.data -> 'routes') r, jsonb_array_elements_text(r -> 'times') t
                                                          where public.bol_offer_error(r, t, 0, public.bol_last_idx(r), 'web') is null and r ->> 'id' not in ('jj-lq', 'lq-jj'))),
  ('ventas y cobros anteriores intactos', (select count(*) from respaldo_20261214.reservations b where not exists (select 1 from public.reservations r where r.code = b.code and r.seat = b.seat)) = 0)
) as v(chequeo, ok);
