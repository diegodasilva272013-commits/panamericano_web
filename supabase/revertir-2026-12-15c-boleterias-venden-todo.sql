-- =====================================================================================
--  PANAMERICANO · VOLVER ATRÁS «VENTANILLAS QUE VENDEN PASAJES DE TODAS LAS LOCALIDADES» (2026-12-15c)
--  Vuelve a que cada ventanilla venda solo los pasajes que suben en su boletería. No cambia ventas, boletos ni cobros:
--  lo ya vendido queda como está. La columna bol_windows.sells_all queda (apagada y sin uso) para no borrar datos.
--  Hay que volver atrás también la web (la pantalla nueva manda p_sells_all al guardar una ventanilla).
-- =====================================================================================

begin;

do $do$
declare r record;
begin
  if to_regclass('respaldo_20261215c_venden_todo.funciones') is null then
    raise exception 'No está el respaldo respaldo_20261215c_venden_todo: no se cambia nada.';
  end if;
  -- la versión nueva de guardar ventanilla (con p_sells_all) se reemplaza por la de antes
  drop function if exists public.bol_window_save(uuid, text, text, boolean, boolean);
  for r in select firma, definicion from respaldo_20261215c_venden_todo.funciones loop
    execute r.definicion;
  end loop;
end;
$do$;

revoke all on function public.bol_window_save(uuid, text, text, boolean) from public, anon;
grant execute on function public.bol_window_save(uuid, text, text, boolean) to authenticated;

-- la opción queda apagada en todas las ventanillas
update public.bol_windows set sells_all = false where sells_all;

commit;
