const {replica,SQL}=await import(process.env.PAN_PG_SOCKET?'./native-replica.mjs':'./replica.mjs');
import {rpc} from './helpers.mjs';
import assert from 'node:assert/strict';
const db=await replica();
for(const f of ['actualizar-2026-12-13-usuarios-y-permisos.sql','actualizar-2026-12-13b-auditoria.sql','actualizar-2026-12-14-boleteria-operacion.sql','actualizar-2026-12-15-coches-reales.sql','actualizar-2026-12-15-descuentos-libres.sql','actualizar-2026-12-15b-descuentos-sin-codigo.sql','actualizar-2026-12-15c-boleterias-venden-todo.sql','actualizar-2026-12-24-descuento-admin-directo.sql','actualizar-2026-12-24-medios-ventanilla.sql','actualizar-2026-12-24-comisiones-boleteria.sql','actualizar-2026-12-25-diagrama-concurrencia.sql','actualizar-2026-12-25-diagrama-concurrencia.sql','actualizar-2026-12-25-diagrama-calendario.sql','actualizar-2026-12-25-diagrama-calendario.sql']){try{await db.exec(SQL(f));}catch(e){console.error(f,e.message);throw e;}}
const U=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0'),A=U(1),D=U(2),B=U(3);
await db.query("insert into auth.users(id,email) values($1,'admin@x'),($2,'diagramador@x'),($3,'otro@x')",[A,D,B]);
await db.query("insert into admins(user_id,email) values($1,'admin@x')",[A]);
await db.query("insert into acc_users(user_id,login,name) values($1,'diagramador@x','Diagramador QA'),($2,'otro@x','Otro QA')",[D,B]);
const call=(u,fn,p={})=>rpc(db,'authenticated',u)(fn,p);
await call(A,'acc_user_save',{p_user:D,p_name:'Diagramador QA',p_roles:'{}',p_allow:'{servicios.diagrama}',p_deny:'{}',p_note:''});
const day='2027-01-14',next='2027-01-15';
const routes=[
{id:'a',from:'Origen',to:'Destino',stops:['Destino'],times:['22:00','23:00'],minutes:{Destino:240}},
{id:'b',from:'Origen B',to:'Destino B',stops:['Destino B'],times:['00:15','02:00','04:00'],minutes:{'Destino B':120},pre:['Previa'],passes:{'00:15':{'Previa':'23:15'}}},
{id:'x',from:'Otro',to:'Otro destino',stops:['Otro destino'],times:['07:00'],days:{'07:00':'lunes a viernes'},minutes:{'Otro destino':180}},
{id:'unknown',from:'X',to:'Y',stops:['Y'],times:['19:00']},
{id:'ret',from:'X',to:'Y',stops:['Y'],times:['08:00'],retired:['08:00'],minutes:{Y:60}}
];
await db.query("insert into site_content(id,data) values('main',$1) on conflict(id) do update set data=excluded.data",[JSON.stringify({routes,booking:{enabled:true}})]);
const layout=n=>({floors:[{name:'Piso único',rows:Array.from({length:n},(_,i)=>[{s:String(i+1),pos:'ventanilla'}])}]});
for(const [n,c] of [['QA44',44],['QA36',36],['QA48',48],['QA50',50]]){await call(A,'coach_save',{p_number:n,p_floors:1,p_layout:layout(c),p_source:'Prueba aislada',p_note:'',p_active:true});await call(A,'coach_validate',{p_number:n,p_on:true});}
const p=(route,date,time,coach,driver='',guard='',expected=null,msg='')=>({p_route:route,p_date:date,p_time:time,p_coach:coach,p_driver:driver,p_guard:guard,p_message:msg,p_expected:expected});
const set=(...args)=>call(D,'trip_assign_checked',p(...args));
await assert.rejects(rpc(db,'anon')('trip_assign_checked',p('a',day,'22:00','QA44')),/permission denied/i);
await assert.rejects(call(B,'trip_assign_checked',p('a',day,'22:00','QA44')),/PERMISO/);
await assert.rejects(set('a',day,'22:00','NOT-EXIST'),/COCHE/);
await assert.rejects(set('ret',day,'08:00','QA44'),/horario vigente/);
await assert.rejects(set('x','2027-01-16','07:00','QA44'),/no circula/);
await assert.rejects(set('a',day,'22:00','QA44','Persona A','persona a'),/misma persona/);
const one=await set('a',day,'22:00','QA44','Persona A','Guarda A');
assert.equal(one.capacity_after,44);assert(one.assignment.coach_ok);
await assert.rejects(set('b',next,'00:15','QA44','Otro','Otro guarda'),/DIAGRAMA/);
await assert.rejects(set('b',next,'00:15','QA36','gUARDA A','Otro guarda'),/DIAGRAMA/);
await assert.rejects(set('a',day,'23:00','QA44'),/DIAGRAMA/);
await assert.rejects(set('unknown',day,'19:00','QA44'),/falta llegada/);
const two=await set('b',next,'02:00','QA44','Persona A','Guarda A');assert.equal(two.capacity_after,44); // exact arrival boundary
const retry=await set('a',day,'22:00','QA44','Persona A','Guarda A');assert.equal(retry.assignment.id,one.assignment.id);assert(retry.already);
await assert.rejects(set('a',day,'22:00','QA48'),/VERSION/);
const update=await set('a',day,'22:00','QA48','Persona A','Guarda A',one.assignment.id);assert.equal(update.capacity_after,48);assert.notEqual(update.assignment.id,one.assignment.id);
await assert.rejects(set('a',day,'22:00','QA36','','',one.assignment.id),/VERSION/);
const reserve=seat=>db.query("insert into reservations(code,route_id,trip_date,trip_time,from_idx,to_idx,from_name,to_name,seat,passenger_name,status,source) values ('QA-'||$1,'a',$2,'22:00',0,1,'Origen','Destino',$1,'Persona QA','confirmada','boleteria')",[seat,day]);
await reserve('48');await assert.rejects(reserve('49'),/COCHE/);
await assert.rejects(set('a',day,'22:00','QA36','Persona A','Guarda A',update.assignment.id),/CONFLICTO/);
assert.equal((await db.query("select count(*)::int n from reservations")).rows[0].n,1);
assert.equal((await call(D,'trip_assignments_list',{p_from:day,p_to:day,p_all:false}))[0].id,update.assignment.id);
assert.equal((await call(D,'trip_assignments_list',{p_from:day,p_to:day,p_all:true})).length,2);
await assert.rejects(call(A,'trip_assign',{p_route:'b',p_date:next,p_time:'00:15',p_coach:'QA48',p_driver:'',p_guard:'',p_message:'',p_force:true}),/DIAGRAMA/);
const span=(await db.query("select public.pan_diagram_span(public.bol_route('b'),$1::date,'00:15')::text as span",[next])).rows[0].span;
assert.match(span,/2027-01-14 23:15:00/);
// Ruta general incluye una parada final que no todos los servicios realizan.
// La llegada real conocida al punto anterior se usa, sin inventar viaje a la última parada.
const skipped={from:'La Quiaca',to:'S. S. de Jujuy',stops:['San Salvador de Jujuy','Perico'],times:['03:00'],passes:{'03:00':{'San Salvador de Jujuy':'07:00',Perico:'no'}}};
const endServed=(await db.query("select upper(public.pan_diagram_span($1::jsonb,$2::date,'03:00'))::text as hasta",[JSON.stringify(skipped),next])).rows[0].hasta;
assert.equal(endServed,'2027-01-15 07:00:00');
const unknown=JSON.parse(JSON.stringify(skipped));delete unknown.passes['03:00'].Perico;
assert.equal((await db.query("select public.pan_diagram_span($1::jsonb,$2::date,'03:00') as span",[JSON.stringify(unknown),next])).rows[0].span,null);

console.log('PASS: rol, calendario, mapas activos, personal, medianoche, previa, frontera, vigencia CAS, reintento, asiento vendido conservado, trigger relectura, calle legado bloqueada, historial.');
const currentSite=async()=> (await db.query("select data from site_content where id='main'")).rows[0].data;
const changedSite=async change=>{const site=await currentSite();change(site);return JSON.stringify(site);};
const editSite=async change=>db.query("update site_content set data=$1 where id='main'",[await changedSite(change)]);
await editSite(site=>{site.routes[0].fares={Destino:20000};});
await assert.rejects(editSite(site=>{site.routes[0].minutes.Destino=300;}),/superpone/);
assert.equal((await currentSite()).routes[0].minutes.Destino,240);
await assert.rejects(editSite(site=>{site.routes[0].retired=['22:00'];}),/recursos asignados/);
await assert.rejects(editSite(site=>{delete site.routes[0].minutes.Destino;}),/sin llegada/);
const unassign=(route,date,time,id,reason='QA: cambio horario')=>call(D,'trip_unassign_checked',{p_route:route,p_date:date,p_time:time,p_expected:id,p_reason:reason});
await assert.rejects(call(B,'trip_unassign_checked',{p_route:'b',p_date:next,p_time:'02:00',p_expected:two.assignment.id,p_reason:'QA'}),/PERMISO/);
await assert.rejects(unassign('a',day,'22:00',update.assignment.id),/asientos ocupados/);
await assert.rejects(unassign('b',next,'02:00',one.assignment.id),/VERSION/);
const paused=await unassign('b',next,'02:00',two.assignment.id);
assert.equal(paused.map.status,'pendiente');assert.deepEqual(paused.map.seats,[]);assert.equal(paused.assignment.coach_ok,false);
assert((await unassign('b',next,'02:00',two.assignment.id)).already);
await editSite(site=>{site.routes[0].minutes.Destino=300;site.routes[1].retired=['02:00'];});
assert.equal((await currentSite()).routes[0].minutes.Destino,300);
assert.equal((await db.query("select count(*)::int n from reservations")).rows[0].n,1);
console.log('PASS: calendario compartido permite cambio no conflictivo, rechaza superposición, retirada o llegada faltante, pausa autorizada sin venta ni pérdida de reservas, CAS/reintento.');
// Inicio real anterior al horario de origen, calculado sólo con reloj de la réplica.
const clock=(await db.query("select to_char(jujuy_now()+interval '40 minutes','YYYY-MM-DD') d,to_char(jujuy_now()+interval '40 minutes','HH24:MI') t,to_char(jujuy_now()-interval '10 minutes','HH24:MI') pre")).rows[0];
// Si la parada previa cae en la medianoche del día anterior, bol_offset la ubica por el servicio de origen.
await editSite(site=>site.routes.push({id:'started',from:'Origen',to:'Destino',stops:['Destino'],pre:['Previa'],times:[clock.t],passes:{[clock.t]:{Previa:clock.pre}},minutes:{Destino:120}}));
const started=await set('started',clock.d,clock.t,'QA36','Personal previamente en viaje QA');
await assert.rejects(unassign('started',clock.d,clock.t,started.assignment.id),/paradas previas/);
console.log('PASS: no se desasigna un coche ya en marcha desde una parada previa.');


if(process.env.PAN_PG_SOCKET){
  const {Client}=await import('pg');
  const connect=async()=>{const c=new Client({host:process.env.PAN_PG_SOCKET,port:55439,user:'agent',database:'postgres'});await c.connect();return c;};
  const c1=await connect(),c2=await connect();
  const role=async(c)=>{await c.query("begin");await c.query("set local role authenticated");await c.query("select set_config('request.jwt.sub',$1,true)",[D]);};
  const assign=async(c,args)=>c.query("select public.trip_assign_checked($1,$2,$3,$4,$5,$6,$7,$8) r",Object.values(args));
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const testDate='2027-01-21',testNext='2027-01-22';
  await role(c1);await role(c2);
  const qa=await assign(c1,p('a',testDate,'22:00','QA50','Concurrente',''));
  let finished=false;
  const wait=assign(c2,p('b',testNext,'00:15','QA50','Otro','')).then(()=>({ok:true}),e=>({ok:false,msg:e.message})).finally(()=>finished=true);
  await sleep(350);assert.equal(finished,false);await c1.query("commit");const q2=await wait;assert.equal(q2.ok,false);assert.match(q2.msg,/DIAGRAMA/);await c2.query("rollback");
  // CAS entre dos operadores en la misma salida.
  await role(c1);await role(c2);
  const first=await assign(c1,p('a',testDate,'22:00','QA48','Concurrente','',qa.rows[0].r.assignment.id));
  finished=false;
  const stale=assign(c2,p('a',testDate,'22:00','QA36','Otro','',qa.rows[0].r.assignment.id)).then(()=>({ok:true}),e=>({ok:false,msg:e.message})).finally(()=>finished=true);
  await sleep(350);assert(!finished);await c1.query('commit');const st=await stale;assert(!st.ok);assert.match(st.msg,/VERSION/);await c2.query('rollback');
  // Una reserva gana el lock antes de que el diagramador cambie a coche menor.
  await c1.query('begin');await role(c2);
  await c1.query("insert into reservations(code,route_id,trip_date,trip_time,from_idx,to_idx,from_name,to_name,seat,passenger_name,status,source) values ('RACE-1','a',$1,'22:00',0,1,'Origen','Destino','48','QA','confirmada','boleteria')",[testDate]);
  finished=false;
  const smaller=assign(c2,p('a',testDate,'22:00','QA36','Concurrente','',first.rows[0].r.assignment.id)).then(()=>({ok:true}),e=>({ok:false,msg:e.message})).finally(()=>finished=true);
  await sleep(350);assert(!finished);await c1.query('commit');const sm=await smaller;assert(!sm.ok);assert.match(sm.msg,/CONFLICTO/);await c2.query('rollback');
  // Inverso: si gana la asignación pequeña, una reserva que leyó el mapa antes no puede insertar el asiento sobrante.
  await role(c1);await c2.query('begin');
  const three=await assign(c1,p('b',testNext,'04:00','QA36','Concurrente2',''));
  finished=false;
  const sale=c2.query("insert into reservations(code,route_id,trip_date,trip_time,from_idx,to_idx,from_name,to_name,seat,passenger_name,status,source) values ('RACE-2','b',$1,'04:00',0,1,'Origen B','Destino B','44','QA','confirmada','boleteria')",[testNext]).then(()=>({ok:true}),e=>({ok:false,msg:e.message})).finally(()=>finished=true);
  await sleep(350);assert(!finished);await c1.query('commit');const sr=await sale;assert(!sr.ok);assert.match(sr.msg,/COCHE/);await c2.query('rollback');
  // El calendario y el escritor de asignaciones comparten el lock de site_content.
  const calendarDay='2027-01-28',calendarNext='2027-01-29';
  await set('b',calendarNext,'04:00','QA50','Guardia calendario QA');
  const edited=await changedSite(site=>{site.routes[0].minutes.Destino=420;});
  await role(c1);await c2.query("begin");
  const ca=await assign(c1,p('a',calendarDay,'22:00','QA50','Guardia calendario QA',''));
  finished=false;
  const ce=c2.query("update site_content set data=$1 where id='main'",[edited]).then(()=>({ok:true}),e=>({ok:false,msg:e.message})).finally(()=>finished=true);
  await sleep(350);assert(!finished);await c1.query('commit');const ceResult=await ce;assert(!ceResult.ok);assert.match(ceResult.msg,/superpone/);await c2.query('rollback');
  assert.equal((await currentSite()).routes[0].minutes.Destino,300);
  await unassign('a',calendarDay,'22:00',ca.rows[0].r.assignment.id);
  await set('b','2027-02-03','04:00','QA36','Calendario primero QA');
  await c1.query('begin');await role(c2);
  await c1.query("update site_content set data=$1 where id='main'",[edited]);
  finished=false;
  const ca2=assign(c2,p('a','2027-02-02','22:00','QA36','Calendario primero QA','')).then(()=>({ok:true}),e=>({ok:false,msg:e.message})).finally(()=>finished=true);
  await sleep(350);assert(!finished);await c1.query('commit');const caResult=await ca2;assert(!caResult.ok);assert.match(caResult.msg,/DIAGRAMA/);await c2.query('rollback');
  assert.equal((await currentSite()).routes[0].minutes.Destino,420);
  console.log('PASS native PG17: calendario espera asignación y rechaza superposición, asignación espera calendario y relee la duración nueva.');
  await c1.end();await c2.end();
  console.log('PASS native PG17: 4 carreras reales esperaron locks: coche, CAS, reserva primero, asignación primero; sin pérdida de reservas.');
}
await db.close();
