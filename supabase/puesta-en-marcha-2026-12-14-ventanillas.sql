-- =====================================================================================
--  PANAMERICANO · PUESTA EN MARCHA DE LA BOLETERÍA (2026-12-14)
--  Va después de actualizar-2026-12-14-boleteria-operacion.sql y del cotejo de horarios. Solo agrega; se puede volver a correr.
--  Todo sale de lo que ya está en la base (nada escrito a mano):
--   1. Una ventanilla «<boletería> · Ventanilla 1» por cada lugar donde hoy se vende un servicio directo y que tiene boletería:
--      las boleterías del contacto de la web (content.boleterias) y las paradas anteriores al origen (Perico), siempre que
--      algún servicio directo salga o pare ahí. Una boletería sin servicios a la venta (por ejemplo Iruya hoy) no lleva ventanilla.
--   2. Cada vendedor de mostrador activo (staff, role = boleteria) queda asignado a la ventanilla de su boletería.
--   3. El permiso «Autorizar descuentos» ya lo tienen los administradores generales (tabla admins: todos los permisos) y el
--      perfil «Administración completa» (lo agregó la actualización). No hace falta tocar nada.
--  No crea usuarios ni contraseñas: los vendedores se dan de alta en Gestión → Administración → Usuarios y permisos.
--  Volver atrás: las ventanillas sin cajas se desactivan en Gestión → Boletería → Ventanillas.
-- =====================================================================================

with c as (select data from public.site_content where id = 'main'),
r as (select x.r from c, jsonb_array_elements(coalesce(c.data -> 'routes', '[]'::jsonb)) x(r)
       where jsonb_array_length(coalesce(x.r -> 'direct', '[]'::jsonb)) > 0),
-- lugares donde sube gente en una salida directa: el origen, las paradas anteriores al origen y las paradas intermedias
-- (no la última) donde algún directo para
sube as (
  select r.r ->> 'from' as lugar from r
  union
  select p from r, jsonb_array_elements_text(coalesce(r.r -> 'pre', '[]'::jsonb)) p
   where exists (select 1 from jsonb_array_elements_text(r.r -> 'direct') t
                  where coalesce(lower(btrim(r.r -> 'passes' -> t ->> p)), 'no') not in ('', 'no', 'x', 'no entra'))
  union
  select s.v from r, jsonb_array_elements_text(r.r -> 'stops') with ordinality s(v, i)
   where s.i < jsonb_array_length(r.r -> 'stops')
     and exists (select 1 from jsonb_array_elements_text(r.r -> 'direct') t
                  where coalesce(lower(btrim(r.r -> 'passes' -> t ->> s.v)), '') not in ('no', 'x', 'no entra'))),
-- con boletería: las del contacto de la web, más las paradas anteriores al origen (Perico)
bol as (
  select b ->> 'name' as lugar from c, jsonb_array_elements(coalesce(c.data -> 'boleterias', '[]'::jsonb)) b
  union
  select p from r, jsonb_array_elements_text(coalesce(r.r -> 'pre', '[]'::jsonb)) p)
insert into public.bol_windows (name, boleteria, active)
select distinct btrim(bol.lugar) || ' · Ventanilla 1', btrim(bol.lugar), true
  from bol join sube on lower(btrim(sube.lugar)) = lower(btrim(bol.lugar))
 where not exists (select 1 from public.bol_windows w where lower(btrim(w.boleteria)) = lower(btrim(bol.lugar)))
on conflict (name) do nothing;

-- cada vendedor de mostrador activo, a la ventanilla de su boletería (si hay más de una, a la primera por nombre)
insert into public.bol_window_users (window_id, user_id)
select (select w.id from public.bol_windows w where w.active and lower(btrim(w.boleteria)) = lower(btrim(s.boleteria)) order by w.name limit 1), s.user_id
  from public.staff s
 where s.active and s.role = 'boleteria'
   and exists (select 1 from public.bol_windows w where w.active and lower(btrim(w.boleteria)) = lower(btrim(s.boleteria)))
   and not exists (select 1 from public.bol_window_users u join public.bol_windows w on w.id = u.window_id
                    where u.user_id = s.user_id and w.active)
on conflict do nothing;
