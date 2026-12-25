import assert from "node:assert/strict";import {diagramRows,diagramService,parseDelimited,importDiagram,templateDiagram,diagramOverlap} from "../src/erp/diagram-model.js";
const day="2026-12-24",routes=[{id:"r1",from:"Jujuy",to:"La Quiaca",stops:["La Quiaca"],times:["13:15","15:00","17:00"],direct:["13:15","15:00"],retired:["17:00"],minutes:{"La Quiaca":240}},{id:"r2",from:"Jujuy",to:"Iruya",stops:["Iruya"],times:["13:15"],direct:[],days:{"13:15":"jue"},minutes:{"Iruya":180}}],rows=diagramRows(routes,day),coaches=[{number:"128",validated:true,active:true,capacity:60},{number:"124",validated:true,active:true,capacity:60},{number:"119",validated:false,active:true,capacity:42}];
assert.equal(rows.length,3);assert.equal(diagramRows(routes,"2026-12-25").length,2);assert.equal(parseDelimited(templateDiagram(day,rows)).length,4);
const data='fecha;servicio;hora;interno;chofer;guarda;observacion\n2026-12-24;r1;13:15;128;QA chofer;QA guarda;"motivo; nota"\n2026-12-24;Jujuy → La Quiaca;15.00;124;;;\n2026-12-25;r2;13:15;128;;;\n2026-12-24;r2;13:15;119;;;\n2026-12-24;r1;17:00;128;;;';
const r=importDiagram(parseDelimited(data),day,rows,coaches);assert.equal(r.found.length,2);assert.equal(r.issues.length,3);assert.equal(r.found[0].message,"motivo; nota");assert.equal(diagramOverlap(rows,day,r.found).length,0);assert.equal(diagramOverlap(rows,day,r.found.map(x=>({...x,coach:"128"}))).length,1);assert.equal(importDiagram(parseDelimited(data+'\n2026-12-24;r1;13:15;124;;;'),day,rows,coaches).found.length,1);
console.log("PASS: fecha, día semana, retiradas, ruta exacta, horas, CSV, validación interno, duplicados y conflicto de intervalos.");

// Una parada omitida no borra el intervalo de una salida que termina en la anterior.
const shortRoutes=[{id:"end",from:"La Quiaca",to:"Jujuy",stops:["Jujuy","Perico"],times:["03:00"],direct:["03:00"],passes:{"03:00":{Jujuy:"07:00",Perico:"no"}}},{id:"next",from:"Jujuy",to:"Otro",stops:["Otro"],times:["06:30","07:00"],direct:["06:30","07:00"],minutes:{Otro:60}}];
const shortRows=diagramRows(shortRoutes,day);
assert.equal(diagramOverlap(shortRows,day,[{key:"end|03:00",coach:"128"},{key:"next|06:30",coach:"128"}]).length,1);
assert.equal(diagramOverlap(shortRows,day,[{key:"end|03:00",coach:"128"},{key:"next|07:00",coach:"128"}]).length,0);
console.log("PASS: último punto servido y frontera exacta, sin inventar parada omitida.");
