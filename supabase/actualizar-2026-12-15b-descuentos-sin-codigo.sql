-- =====================================================================================
--  PANAMERICANO · DESCUENTOS APROBADOS SIN PASAR CÓDIGOS (2026-12-15b)
--  Va después de actualizar-2026-12-15-descuentos-libres.sql. Se puede volver a correr. No borra ni cambia datos.
--
--  Antes: al aprobar, el administrador veía un código de 16 caracteres y se lo tenía que pasar a la ventanilla (por fuera del
--  sistema), que lo escribía para usar el descuento.
--  Ahora: el administrador aprueba dentro del sistema y la autorización queda habilitada directamente en la caja de la ventanilla
--  que la pidió. La ventanilla recibe el aviso «descuento aprobado» en su pantalla y cobra. No se ve ni se copia ningún código.
--  Se mantiene: un solo uso, atado a esa ventanilla, esa caja, esa salida, ese tramo y esos asientos, vencimiento, y auditoría
--  (quién pidió, quién aprobó, en qué venta se usó). El secreto interno de 80 bits se sigue generando y se guarda solo su huella.
--  La venta (bol_sell) no cambia: ya exigía la autorización habilitada en la misma caja.
--  Volver atrás: revertir-2026-12-15b-descuentos-sin-codigo.sql.
-- =====================================================================================

begin;

create or replace function public.bol_discount_decide(p_id uuid, p_approve boolean, p_kind text default null, p_value numeric default null, p_note text default '', p_minutes int default null) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('boleteria.descuentos'); d bol_discount_requests; v_amount numeric; v_min int; v_cap numeric := (public.bol_cfg() ->> 'discountMaxPct')::numeric; v_fare numeric;
begin
  perform public.bol_discount_expire();
  select * into d from bol_discount_requests where id = p_id for update;
  if not found then raise exception 'DATOS:No existe esa solicitud.'; end if;
  if d.status <> 'pendiente' then raise exception 'ESTADO:Esa solicitud ya está %.', d.status; end if;
  if d.requested_by = v_me then raise exception 'PERMISO:No podés autorizar un descuento que pediste vos.'; end if;
  if not coalesce(p_approve, false) then
    update bol_discount_requests set status = 'rechazada', decided_by = v_me, decided_at = now(), decision_note = left(btrim(coalesce(p_note, '')), 300) where id = d.id;
    insert into bol_discount_events (request_id, actor, action, detail) values (d.id, v_me, 'rechazo', jsonb_build_object('note', btrim(coalesce(p_note, ''))));
    return jsonb_build_object('request', public.bol_discount_row(d.id), 'code', null);
  end if;
  if p_kind is null or p_kind not in ('monto', 'porcentaje', 'precio') or p_value is null or p_value <= 0 then
    raise exception 'DATOS:Indicá el descuento: precio por pasaje, monto o porcentaje.';
  end if;
  v_fare := round(d.original_total / d.pax, 2);
  if p_kind = 'porcentaje' then
    if p_value >= 100 then raise exception 'DATOS:El porcentaje tiene que ser menor a 100.'; end if;
    if v_cap is not null and p_value > v_cap then raise exception 'DATOS:El tope de descuento es %%%.', v_cap; end if;
    v_amount := round(d.original_total * p_value / 100, 2);
  elsif p_kind = 'precio' then
    if round(p_value, 2) >= v_fare then raise exception 'DATOS:El precio por pasaje tiene que ser menor que la tarifa ($ %).', v_fare; end if;
    v_amount := d.original_total - round(p_value, 2) * d.pax;
    if v_cap is not null and v_amount > round(d.original_total * v_cap / 100, 2) then raise exception 'DATOS:El tope de descuento es %%% del total.', v_cap; end if;
  else
    v_amount := round(p_value, 2);
    if v_cap is not null and v_amount > round(d.original_total * v_cap / 100, 2) then raise exception 'DATOS:El tope de descuento es %%% del total.', v_cap; end if;
  end if;
  if v_amount <= 0 or v_amount >= d.original_total then raise exception 'DATOS:El descuento tiene que ser mayor a 0 y menor que el total (%).', d.original_total; end if;
  v_min := greatest(5, least(coalesce(p_minutes, (public.bol_cfg() ->> 'discountMinutes')::int, 60), 1440));
  update bol_discount_requests set status = 'aprobada', decided_by = v_me, decided_at = now(), decision_note = left(btrim(coalesce(p_note, '')), 300),
         kind = p_kind, value = round(p_value, 2), discount_amount = v_amount, expires_at = now() + make_interval(mins => v_min) where id = d.id returning * into d;
  -- la autorización se genera (secreto de 80 bits, solo su huella en la base) y queda habilitada en la caja que pidió:
  -- nadie la ve ni la copia; la ventanilla recibe el aviso y la usa al cobrar esa venta.
  perform public.bol_discount_newcode(d.id, d.expires_at);
  update bol_discount_codes set status = 'desbloqueada', unlocked_by = v_me, unlocked_at = now(), unlocked_session = d.cash_session_id
   where request_id = d.id and status = 'activa';
  insert into bol_discount_events (request_id, actor, action, detail) values
    (d.id, v_me, 'aprobacion', jsonb_build_object('kind', p_kind, 'value', round(p_value, 2), 'discount_amount', v_amount, 'final_total', d.original_total - v_amount,
                                                   'requested_price', d.requested_price, 'pax', d.pax, 'minutes', v_min)),
    (d.id, v_me, 'emision', jsonb_build_object('expires_at', d.expires_at, 'entrega', 'habilitada en la caja que la pidió'));
  return jsonb_build_object('request', public.bol_discount_row(d.id), 'code', null);
end;
$$;


-- Renovar la autorización (por ejemplo, si hubo un problema): la anterior deja de servir y la nueva queda habilitada en la misma caja.
create or replace function public.bol_discount_reissue(p_id uuid) returns jsonb language plpgsql security definer set search_path = public as
$$
declare v_me uuid := public.acc_require('boleteria.descuentos'); d bol_discount_requests;
begin
  perform public.bol_discount_expire();
  select * into d from bol_discount_requests where id = p_id for update;
  if not found then raise exception 'DATOS:No existe esa solicitud.'; end if;
  if d.status <> 'aprobada' then raise exception 'ESTADO:Solo se renueva una autorización aprobada y sin usar (esta está %).', d.status; end if;
  update bol_discount_codes set status = 'reemplazada' where request_id = d.id and status in ('activa', 'desbloqueada');
  perform public.bol_discount_newcode(d.id, d.expires_at);
  update bol_discount_codes set status = 'desbloqueada', unlocked_by = v_me, unlocked_at = now(), unlocked_session = d.cash_session_id
   where request_id = d.id and status = 'activa';
  insert into bol_discount_events (request_id, actor, action, detail) values (d.id, v_me, 'reemplazo', jsonb_build_object('expires_at', d.expires_at, 'entrega', 'habilitada en la caja que la pidió'));
  return jsonb_build_object('request', public.bol_discount_row(d.id), 'code', null);
end;
$$;

-- La venta no cambia de lógica; solo el mensaje cuando la autorización no está habilitada en la caja que cobra
-- (ya no hay código que ingresar: se habilita sola en la caja que pidió el descuento).
do $do$
declare v_def text := pg_get_functiondef('public.bol_sell(text,date,text,integer,integer,text[],jsonb,numeric,text,text,text,uuid)'::regprocedure);
  v_old text := $q$'DESCUENTO:Primero ingresá el código de la autorización en esta caja.'$q$;
  v_new text := $q$'DESCUENTO:Esa autorización está habilitada en la caja que pidió el descuento: se cobra desde ahí.'$q$;
begin
  if position(v_new in v_def) > 0 then return; end if;   -- ya aplicado
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then raise exception 'bol_sell no tiene el mensaje esperado una sola vez: no se cambia nada'; end if;
  execute replace(v_def, v_old, v_new);
end;
$do$;

commit;
