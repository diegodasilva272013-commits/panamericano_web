-- Candidato 25/12: control de cambios simultáneos y solapamiento real.
-- Ejecutar únicamente tras cotejar definiciones actuales, respaldo y QA nativa.
create or replace function public.pan_diagram_trip_key(p_route text,p_date date,p_time text)
returns bigint language sql immutable set search_path=pg_catalog as $$
 select hashtextextended('pan-diagram-trip:'||p_route||'|'||to_char(p_date,'YYYY-MM-DD')||'|'||p_time,0)
$$;
create or replace function public.pan_diagram_name(p_value text)
returns text language sql immutable set search_path=pg_catalog as $$
 select translate(lower(regexp_replace(btrim(coalesce(p_value,'')),'[[:space:]]+',' ','g')),'áéíóúü','aeiouu')
$$;
-- El intervalo parte de la parada previa más temprana (ej. Perico 23:15 para 00:15).
-- Sin llegada real en el horario publicado no inventa duración.
create or replace function public.pan_diagram_span(p_route jsonb,p_date date,p_time text)
returns tsrange language plpgsql immutable set search_path=pg_catalog,public as $$
declare base timestamp; fin int; ini int:=0; n int; off int;
begin
 if p_route is null or p_date is null or p_time is null or p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then return null; end if;
 base:=p_date+p_time::time;
 -- Algunas salidas terminan antes de la última parada del recorrido general.
 -- Saltar únicamente las paradas explícitamente "no entra" (-1), nunca una llegada desconocida.
 n:=public.bol_last_idx(p_route);
 if n>0 then for i in reverse n..1 loop
  off:=public.bol_offset(p_route,p_time,i);
  if off=-1 then continue; end if;
  if off is null or off<=0 then return null; end if;
  fin:=off;exit;
 end loop;end if;
 if fin is null then return null;end if;
 n:=public.bol_pre_count(p_route);
 if n>0 then for i in 1..n loop
  off:=public.bol_offset(p_route,p_time,-i);
  if off is not null then ini:=least(ini,off); end if;
 end loop; end if;
 return tsrange(base+make_interval(mins=>ini),base+make_interval(mins=>fin),'[)');
end;
$$;
create or replace function public.pan_diagram_validate_slot(p_route text,p_date date,p_time text,p_coach text,p_driver text,p_guard text)
returns void language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare r jsonb:=public.bol_route(p_route); a record; span tsrange; other_span tsrange;
 d text:=public.pan_diagram_name(left(btrim(coalesce(p_driver,'')),80));
 g text:=public.pan_diagram_name(left(btrim(coalesce(p_guard,'')),80));
 n text:=btrim(coalesce(p_coach,'')); why text;
begin
 if p_date is null or p_time is null or p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then raise exception 'DATOS:Fecha u horario inválido.'; end if;
 if r is null or not(coalesce(r->'times','[]'::jsonb)?p_time) or coalesce(r->'retired','[]'::jsonb)?p_time then raise exception 'DATOS:La salida ya no está en el horario vigente.'; end if;
 if d<>'' and d=g then raise exception 'DIAGRAMA:Chofer y guarda no pueden ser la misma persona.'; end if;
 span:=public.pan_diagram_span(r,p_date,p_time);
 for a in select x.* from public.trip_assignments x where x.replaced_at is null
   and (x.route_id,x.trip_date,x.trip_time)<>(p_route,p_date,p_time)
   and ((n<>'' and x.coach_number=n)
     or (d<>'' and d in (public.pan_diagram_name(x.driver_name),public.pan_diagram_name(x.guard_name)))
     or (g<>'' and g in (public.pan_diagram_name(x.driver_name),public.pan_diagram_name(x.guard_name))))
 loop
  other_span:=public.pan_diagram_span(public.bol_route(a.route_id),a.trip_date,a.trip_time);
  why:=case when n<>'' and a.coach_number=n then 'El interno '||n else 'El personal indicado' end;
  if span is not null and other_span is not null and span&&other_span then
    raise exception 'DIAGRAMA:% ya está asignado a % · % · %. Revisá los horarios, incluido el cruce de día.',why,a.route_id,a.trip_date,a.trip_time;
  elsif (span is null or other_span is null) and abs(a.trip_date-p_date)<=1 then
    raise exception 'DIAGRAMA:No se puede comprobar disponibilidad de %: falta llegada de una salida cercana (% · % · %). Completá los horarios.',why,a.route_id,a.trip_date,a.trip_time;
  end if;
 end loop;
end;
$$;
-- El escritor histórico queda serializado también durante la transición de despliegue.
-- Reemplazos deliberadamente limitados: si cambiaron las funciones en producción, abortar.
do $migration$
declare def text:=pg_get_functiondef('public.trip_assign(text,date,text,text,text,text,text,boolean)'::regprocedure);
 anchor text:='  if v_route is null then raise exception ''DATOS:Ese servicio no existe.''; end if;';
 old_coach text:='select * into c from coaches where number = btrim(p_coach);';
 old_assign text:='  select * into old from trip_assignments where route_id = p_route and trip_date = p_date and trip_time = p_time and replaced_at is null for update;';
begin
 if position('pan_diagram_validate_slot' in def)>0 then return; end if;
 if (length(def)-length(replace(def,anchor,'')))<>length(anchor)
 or (length(def)-length(replace(def,old_coach,'')))<>length(old_coach)
 or (length(def)-length(replace(def,old_assign,'')))<>length(old_assign)
 then raise exception 'DIAGRAMA:La función vigente cambió; revisar migración.'; end if;
 def:=replace(def,anchor,
 '  perform pg_advisory_xact_lock(hashtextextended(''pan-diagram-writer-v1'',0));
  perform 1 from public.site_content where id=''main'' for share;
  v_route:=public.bol_route(p_route);
  if p_route is null or p_date is null or p_time is null then raise exception ''DATOS:Identificá la salida.''; end if;
  perform pg_advisory_xact_lock(public.pan_diagram_trip_key(p_route,p_date,p_time));
  '||ltrim(anchor));
 def:=replace(def,old_coach,replace(old_coach,';',' for share;'));
 def:=replace(def,old_assign,old_assign||E'\n  perform public.pan_diagram_validate_slot(p_route,p_date,p_time,p_coach,p_driver,p_guard);');
 execute def;
end
$migration$;
-- La nueva UI siempre transmite la versión que el operador editó. No permite forzar pérdida de plazas.
create or replace function public.trip_assign_checked(p_route text,p_date date,p_time text,p_coach text,p_driver text,p_guard text,p_message text,p_expected uuid)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare me uuid:=public.acc_require('servicios.diagrama'); a public.trip_assignments; c public.coaches; r jsonb; t text; day_part int; days text[]:=array['dom','lun','mar','mie','jue','vie','sab']; has_day boolean:=false;
begin
 if p_route is null or p_date is null or p_time is null then raise exception 'DATOS:Identificá la salida.'; end if;
 perform pg_advisory_xact_lock(hashtextextended('pan-diagram-writer-v1',0));
 perform 1 from public.site_content where id='main' for share;
 r:=public.bol_route(p_route);
 if r is null or not(coalesce(r->'times','[]'::jsonb)?p_time) or coalesce(r->'retired','[]'::jsonb)?p_time then raise exception 'DATOS:La salida ya no está en el horario vigente.'; end if;
 t:=public.pan_diagram_name(r->'days'->>p_time);day_part:=extract(dow from p_date)::int;
 if t like '%lunes a viernes%' then
   if day_part not between 1 and 5 then raise exception 'DATOS:El servicio no circula ese día.'; end if;
 elsif t like '%fines de semana%' or t like '%sabados y domingos%' then
   if day_part not in (0,6) then raise exception 'DATOS:El servicio no circula ese día.'; end if;
 else
   foreach t in array days loop if public.pan_diagram_name(r->'days'->>p_time)~('\m'||t) then has_day:=true;end if;end loop;
   if has_day and not(public.pan_diagram_name(r->'days'->>p_time)~('\m'||days[day_part+1])) then raise exception 'DATOS:El servicio no circula ese día.';end if;
 end if;
 select * into a from public.trip_assignments where route_id=p_route and trip_date=p_date and trip_time=p_time and replaced_at is null;
 select * into c from public.coaches where number=btrim(coalesce(p_coach,'')) for share;
 if c.id is null or not c.validated or not c.active then raise exception 'COCHE:Elegí un interno activo con mapa validado.'; end if;
 if a.id is distinct from p_expected then
   if a.id is not null and a.coach_id=c.id and a.driver_name=left(btrim(coalesce(p_driver,'')),80) and a.guard_name=left(btrim(coalesce(p_guard,'')),80) and a.message=left(coalesce(p_message,''),2000) and (jsonb_array_length(a.conflicts)=0 or a.conflicts_resolved_at is not null) then
     return jsonb_build_object('assignment',public.trip_assignment_json(a),'map',public.bol_seatmap(p_route,p_date,p_time),'capacity_before',c.capacity,'capacity_after',c.capacity,'already',true);
   end if;
   raise exception 'VERSION:La salida cambió en otra sesión. Actualizá el diagrama y revisá antes de guardar.';
 end if;
 if a.id is not null and jsonb_array_length(a.conflicts)>0 and a.conflicts_resolved_at is null then raise exception 'DIAGRAMA:Hay un conflicto abierto en esta salida. Resolvelo desde el detalle.'; end if;
 return public.trip_assign(p_route,p_date,p_time,p_coach,p_driver,p_guard,p_message,false);
end;
$$;
-- Bloqueo compartido por salida de altas/movimientos de plazas. Después de esperar al
-- diagramador, comprobar de nuevo el mapa ASIGNADO, sin interferir con el caso histórico
-- de contingencia del guarda sin mapa validado ni con el registro de un pago anterior.
create or replace function public.pan_diagram_reservation_guard()
returns trigger language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare m jsonb;
begin
 if new.status='cancelada' then return new; end if;
 if tg_op='UPDATE' then
   if old.status<>'cancelada' and (old.route_id,old.trip_date,old.trip_time,old.seat) is not distinct from (new.route_id,new.trip_date,new.trip_time,new.seat) then return new; end if;
 end if;
 perform pg_advisory_xact_lock_shared(public.pan_diagram_trip_key(new.route_id,new.trip_date,new.trip_time));
 m:=public.bol_seatmap(new.route_id,new.trip_date,new.trip_time);
 if m->>'status'='asignado' and not coalesce((m->'seats')?new.seat,false) then raise exception 'COCHE:El mapa de la salida cambió y ese asiento no existe. Volvé a consultar los asientos.'; end if;
 return new;
end;
$$;
drop trigger if exists pan_diagram_reservation_guard on public.reservations;
create trigger pan_diagram_reservation_guard before insert or update of route_id,trip_date,trip_time,seat,status on public.reservations for each row execute function public.pan_diagram_reservation_guard();
revoke all on function public.pan_diagram_trip_key(text,date,text),public.pan_diagram_name(text),public.pan_diagram_span(jsonb,date,text),public.pan_diagram_validate_slot(text,date,text,text,text,text),public.pan_diagram_reservation_guard() from public,anon,authenticated;
revoke all on function public.trip_assign_checked(text,date,text,text,text,text,text,uuid) from public,anon,authenticated;
grant execute on function public.trip_assign_checked(text,date,text,text,text,text,text,uuid) to authenticated;
