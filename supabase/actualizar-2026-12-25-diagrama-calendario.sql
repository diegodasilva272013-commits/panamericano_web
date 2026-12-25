-- Complemento a diagrama-concurrencia: el editor compartido tampoco puede
-- crear un solapamiento de asignaciones al cambiar horarios/recorridos.
-- Una salida con recursos asignados se deja explícitamente pendiente (sin
-- plazas a la venta) antes de retirarla, sólo si no hay reservas activas.
create or replace function public.pan_diagram_route_active(r jsonb,d date,t text)
returns boolean language plpgsql immutable set search_path=pg_catalog,public as $$
declare label text:=public.pan_diagram_name(r->'days'->>t);
 dayn int:=extract(dow from d)::int; k text;
 names text[]:=array['dom','lun','mar','mie','jue','vie','sab']; named boolean:=false;
begin
 if r is null or d is null or t is null or not(coalesce(r->'times','[]'::jsonb)?t) or coalesce(r->'retired','[]'::jsonb)?t then return false;end if;
 if label like '%lunes a viernes%' then return dayn between 1 and 5; end if;
 if label like '%fines de semana%' or label like '%sabados y domingos%' then return dayn in (0,6); end if;
 foreach k in array names loop if label~('\m'||k) then named:=true;end if;end loop;
 return not named or label~('\m'||names[dayn+1]);
end;
$$;

-- El UPDATE de site_content ya retiene el lock de la fila de calendario.
-- trip_assign_checked / trip_assign toman FOR SHARE antes de escribir.
-- No pedir el lock global de diagramación aquí: invertiría el orden de locks.
create or replace function public.pan_diagram_schedule_guard()
returns trigger language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare a record; b record; oldr jsonb; newr jsonb; other_r jsonb;
 oldspan tsrange; newsp tsrange; other_span tsrange; now_j timestamp:=public.jujuy_now();
 old_active boolean; new_active boolean; why text;
begin
 if old.id<>'main' or new.id<>'main' or old.data->'routes' is not distinct from new.data->'routes' then return new;end if;
 for a in select x.* from public.trip_assignments x
  where x.replaced_at is null and x.trip_date>=now_j::date-1 and
   (x.coach_id is not null or btrim(x.coach_number)<>'' or public.pan_diagram_name(x.driver_name)<>'' or public.pan_diagram_name(x.guard_name)<>'')
 loop
  select r into oldr from jsonb_array_elements(coalesce(old.data->'routes','[]'::jsonb)) r where r->>'id'=a.route_id limit 1;
  select r into newr from jsonb_array_elements(coalesce(new.data->'routes','[]'::jsonb)) r where r->>'id'=a.route_id limit 1;
  if oldr is not distinct from newr then continue;end if;
  old_active:=public.pan_diagram_route_active(oldr,a.trip_date,a.trip_time);
  new_active:=public.pan_diagram_route_active(newr,a.trip_date,a.trip_time);
  oldspan:=public.pan_diagram_span(oldr,a.trip_date,a.trip_time);
  newsp:=public.pan_diagram_span(newr,a.trip_date,a.trip_time);
  -- No bloquear la edición de un horario recurrente por viajes ya finalizados.
  if oldspan is not null and upper(oldspan)<=now_j then continue;end if;
  if old_active and not new_active then
   raise exception 'DIAGRAMA:La salida % · % · % tiene recursos asignados. Dejala pendiente desde Diagramación antes de retirar el horario; si tiene asientos ocupados, resolvelos primero.',a.route_id,a.trip_date,a.trip_time;
  end if;
  if not new_active or (old_active=new_active and oldspan is not distinct from newsp) then continue;end if;
  if oldspan is not null and newsp is null then
   raise exception 'DIAGRAMA:El cambio deja sin llegada comprobable la salida asignada % · % · %. Completá su horario de llegada.',a.route_id,a.trip_date,a.trip_time;
  end if;
  for b in select x.* from public.trip_assignments x where x.replaced_at is null and x.id<>a.id
   and x.trip_date>=now_j::date-1
   and ((a.coach_number<>'' and x.coach_number=a.coach_number)
       or (public.pan_diagram_name(a.driver_name)<>'' and public.pan_diagram_name(a.driver_name) in (public.pan_diagram_name(x.driver_name),public.pan_diagram_name(x.guard_name)))
       or (public.pan_diagram_name(a.guard_name)<>'' and public.pan_diagram_name(a.guard_name) in (public.pan_diagram_name(x.driver_name),public.pan_diagram_name(x.guard_name))))
  loop
   select r into other_r from jsonb_array_elements(coalesce(new.data->'routes','[]'::jsonb)) r where r->>'id'=b.route_id limit 1;
   if not public.pan_diagram_route_active(other_r,b.trip_date,b.trip_time) then continue;end if;
   other_span:=public.pan_diagram_span(other_r,b.trip_date,b.trip_time);
   why:=case when a.coach_number<>'' and a.coach_number=b.coach_number then 'el mismo interno '||a.coach_number else 'el mismo personal' end;
   if newsp is not null and other_span is not null and newsp&&other_span then
    raise exception 'DIAGRAMA:El nuevo horario superpone % en % · % · % y % · % · %. Reasigná primero el coche o personal.',why,a.route_id,a.trip_date,a.trip_time,b.route_id,b.trip_date,b.trip_time;
   elsif (newsp is null or other_span is null) and abs(a.trip_date-b.trip_date)<=1 then
    raise exception 'DIAGRAMA:No podemos comprobar disponibilidad de % por una llegada sin horario. Completá el horario antes de publicar.',why;
   end if;
  end loop;
 end loop;
 return new;
end;
$$;

drop trigger if exists pan_diagram_schedule_guard on public.site_content;
create trigger pan_diagram_schedule_guard before update of data on public.site_content for each row execute function public.pan_diagram_schedule_guard();

-- Quitar una asignación NO vuelve al plano genérico: publica una versión
-- pendiente con coach_id NULL (bol_seatmap devuelve pendiente, sin venta).
-- El historial y la nota quedan en trip_assignments; no toca reservas/cobros.
create or replace function public.trip_unassign_checked(p_route text,p_date date,p_time text,p_expected uuid,p_reason text)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare me uuid:=public.acc_require('servicios.diagrama'); a public.trip_assignments; reason text:=btrim(coalesce(p_reason,''));
 r jsonb; inicio timestamp; previo int:=0; off int; n int;
begin
 if p_expected is null or p_route is null or p_date is null or p_time is null then raise exception 'DATOS:Seleccioná la asignación que querés dejar pendiente.';end if;
 if length(reason)<3 or length(reason)>300 then raise exception 'DATOS:Indicá el motivo (3 a 300 caracteres).';end if;
 perform pg_advisory_xact_lock(hashtextextended('pan-diagram-writer-v1',0));
 perform 1 from public.site_content where id='main' for share;
 perform pg_advisory_xact_lock(public.pan_diagram_trip_key(p_route,p_date,p_time));
 select * into a from public.trip_assignments where route_id=p_route and trip_date=p_date and trip_time=p_time and replaced_at is null;
 if a.id is distinct from p_expected then
  if a.id is not null and a.coach_id is null and a.coach_number='' and a.driver_name='' and a.guard_name='' and a.message='Sin coche · '||reason then
   return jsonb_build_object('assignment',public.trip_assignment_json(a),'map',public.bol_seatmap(p_route,p_date,p_time),'already',true);
  end if;
  raise exception 'VERSION:La salida cambió en otra sesión. Actualizá antes de dejarla pendiente.';
 end if;
 r:=public.bol_route(p_route);
 if r is null or p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then raise exception 'DATOS:La salida no está en el horario.';end if;
 inicio:=p_date+p_time::time;
 n:=public.bol_pre_count(r);
 if n>0 then for i in 1..n loop
  off:=public.bol_offset(r,p_time,-i);
  if off is not null then previo:=least(previo,off);end if;
 end loop;end if;
 if inicio+make_interval(mins=>previo)<=public.jujuy_now() then raise exception 'DIAGRAMA:No se puede quitar el coche de una salida que ya comenzó (incluidas las paradas previas).';end if;
 if exists(select 1 from public.reservations r where r.route_id=p_route and r.trip_date=p_date and r.trip_time=p_time and r.status<>'cancelada') then
  raise exception 'CONFLICTO:Hay asientos ocupados o apartados. Reasigná a un coche que conserve todas las plazas antes de cambiar el horario.';
 end if;
 if a.coach_id is null and a.coach_number='' and a.driver_name='' and a.guard_name='' then
  return jsonb_build_object('assignment',public.trip_assignment_json(a),'map',public.bol_seatmap(p_route,p_date,p_time),'already',true);
 end if;
 return public.trip_assign(p_route,p_date,p_time,'','','','Sin coche · '||reason,false);
end;
$$;

revoke all on function public.pan_diagram_route_active(jsonb,date,text),public.pan_diagram_schedule_guard() from public,anon,authenticated;
revoke all on function public.trip_unassign_checked(text,date,text,uuid,text) from public,anon,authenticated;
grant execute on function public.trip_unassign_checked(text,date,text,uuid,text) to authenticated;
