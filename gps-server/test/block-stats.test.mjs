// SQL real de Panamericano, réplica local descartable. No usa credenciales ni ventas productivas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { replica, SQL } from "./replica.mjs";
import { rpc } from "./helpers.mjs";

test("informe real de bloqueos por fecha de Jujuy, permiso y no ventas", async () => {
  const db=await replica();
  try {
    for(const f of ["actualizar-2026-12-13-usuarios-y-permisos.sql","actualizar-2026-12-13b-auditoria.sql","actualizar-2026-12-14-boleteria-operacion.sql","actualizar-2026-12-15-descuentos-libres.sql","actualizar-2026-12-15b-descuentos-sin-codigo.sql","actualizar-2026-12-15c-boleterias-venden-todo.sql","actualizar-2026-12-24-solo-jujuy-venta-todas.sql","actualizar-2026-12-18-estadisticas-bloqueos.sql"]) await db.exec(SQL(f));
    await db.exec(SQL("actualizar-2026-12-18-estadisticas-bloqueos.sql"));
    const A="00000000-0000-4000-8000-000000000001", B="00000000-0000-4000-8000-000000000002", SS="San Salvador de Jujuy";
    const call=(u,f,p={})=>rpc(db,"authenticated",u)(f,p);
    await db.query("insert into auth.users(id,email) values($1,'admin@x'),($2,'boletero@x')",[A,B]);
    await db.query("insert into admins(user_id,email) values($1,'admin@x')",[A]);
    await db.query("insert into staff(user_id,username,name,boleteria,role) values($1,'boleteroqa','Boletero QA',$2,'boleteria')",[B,SS]);
    const content={booking:{enabled:true,maxSeats:6,daysAhead:60,cutoffMinutes:30,directOnly:true,discountMaxPct:50},routes:[{id:"jj-lq",from:SS,to:"La Quiaca",stops:["Tilcara","Humahuaca","La Quiaca"],times:["09:30"],direct:["09:30"],fares:{Tilcara:5000,Humahuaca:9000,"La Quiaca":15000},pairFares:{[SS]:{"La Quiaca":15000}}}]};
    await db.query("insert into site_content(id,data) values('main',$1)",[JSON.stringify(content)]);
    const w=await call(A,"bol_window_save",{p_id:null,p_name:"QA",p_boleteria:SS,p_active:true,p_sells_all:true});
    await call(A,"bol_window_assign",{p_window:w.id,p_user:B,p_on:true});
    await call(B,"bol_cash_open",{p_window:w.id,p_float:0});
    const day=new Date(Date.now()+3*86400000).toISOString().slice(0,10);
    const base={p_route:"jj-lq",p_date:day,p_time:"09:30",p_from:0,p_to:3};
    const block=(p_seats,p_reason)=>call(B,"bol_block",{...base,p_seats,p_reason});
    const a=await block('{"1","2"}',"ABONO DOCENTE");
    await block('{"3"}',"abono  docente");
    await block('{"4"}',"BEGUP");
    await block('{"5"}',"DISCAPACIDAD");
    await block('{"6"}',"Equipo técnico");
    await block('{"7"}',"equipo   técnico");
    await block('{"8"}',"");
    await block('{"9"}',"Fuera del rango");
    await call(B,"bol_unblock",{p_blocks:"{"+a.blocks[0].id+"}"});
    await db.query("update bol_seat_blocks set blocked_at=case when seat='9' then timestamptz '2026-12-18 03:00:00+00' else timestamptz '2026-12-18 02:59:59+00' end");
    const dates={p_from:"2026-12-17",p_to:"2026-12-17"};
    const before=(await db.query("select (select count(*)::int from tickets) tickets,(select count(*)::int from payments) payments,(select count(*)::int from bol_seat_blocks) blocks")).rows[0];
    const rows=await call(A,"bol_block_stats",dates);
    assert.deepEqual(new Map(rows.map(r=>[r.reason?.toUpperCase()??null,[r.blocked,r.released]])), new Map([["ABONO DOCENTE",[3,1]],["BEGUP",[1,0]],["DISCAPACIDAD",[1,0]],["EQUIPO TÉCNICO",[2,0]],[null,[1,0]]]));
    assert.deepEqual(await call(A,"bol_block_stats",{p_from:"2026-12-18",p_to:"2026-12-18"}),[{reason:"Fuera del rango",blocked:1,released:0}]);
    assert.deepEqual(await call(A,"bol_block_stats",{p_from:"2026-12-15",p_to:"2026-12-15"}),[]);
    await assert.rejects(call(A,"bol_block_stats",{...dates,p_to:"2026-12-16"}),/DATOS:/);
    await assert.rejects(call(B,"bol_block_stats",dates),/PERMISO:/);
    await assert.rejects(rpc(db,"anon")("bol_block_stats",dates),/permission denied/);
    assert.deepEqual(before,{tickets:0,payments:0,blocks:9});
    assert.deepEqual((await db.query("select (select count(*)::int from tickets) tickets,(select count(*)::int from payments) payments,(select count(*)::int from bol_seat_blocks) blocks")).rows[0],before);
  } finally { await db.close(); }
});
