import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBlockStats, filterBlockStats, blockTotals } from "../src/erp/block-stats-model.js";
const sample=[{reason:"ABONO DOCENTE",blocked:3,released:1},{reason:"BEGUP",blocked:1,released:0},{reason:"DISCAPACIDAD",blocked:1,released:0},{reason:"Equipo técnico",blocked:2,released:1},{reason:null,blocked:1,released:0}];
test("estadísticas suman todos los registros reales devueltos, no ventas",()=>{
  const rows=parseBlockStats(sample);
  assert.deepEqual(blockTotals(rows),{blocked:8,released:2});
  assert.deepEqual(blockTotals(filterBlockStats(rows,"ABONO  docente")),{blocked:3,released:1});
  assert.equal(filterBlockStats(rows,"EQUIPO TECNICO")[0].reason,"Equipo técnico");
  assert.equal(filterBlockStats(rows,"sin motivo").length,1);
  assert.deepEqual(filterBlockStats(rows,"no existe"),[]);
});
test("vacío legítimo y errores de contrato se distinguen",()=>{
  assert.deepEqual(blockTotals(parseBlockStats([])),{blocked:0,released:0});
  for (const v of [null,{},[null],[{reason:"x",blocked:2,released:3}],[{reason:"x",blocked:NaN,released:0}],[{reason:22,blocked:2,released:1}],[{reason:"x",blocked:-1,released:0}],[{reason:"x",blocked:1,released:null}]])assert.throws(()=>parseBlockStats(v));
});
