
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyScheduleImport, createImportPreview, gridFromPositioned } from '../src/admin/horarios-import-core.js';
const route = () => ({ id: 'jujuy-lq', from: 'S.S. de Jujuy', to: 'La Quiaca', stops: ['Tilcara','La Quiaca'], pre: ['Perico'], times: ['00:15', '10:45'], retired: ['10:45'], passes: { '00:15': { Tilcara: '01:42', 'La Quiaca': '04:20' } } });
const label = ['Origen','Destino','Hora de salida','Parada','Hora de paso'];
const trip = (time, stop, pass) => ['Jujuy','La Quiaca',time,stop,pass];
test('selección única: no altera lo existente ni habilita una salida nueva por defecto', () => {
 const r = route();
 const p = createImportPreview([{label:'Prueba', rows:[label, trip('00:15','Tilcara','01:55'),trip('05:22','Tilcara','06:34'),trip('05:22','La Quiaca','09:33'),trip('10:45','Tilcara','12:15')]}], [r]);
 const row = p.candidates.find(e=>e.time==='05:22');
 assert.equal(r.times.includes('05:22'), false);
 applyScheduleImport([r], p.candidates, new Set([row.key]));
 assert.deepEqual(r.retired, ['05:22','10:45']);
 assert.ok(r.hide.includes('05:22'));
 assert.equal(r.passes['00:15'].Tilcara, '01:42');
 assert.equal(r.passes['05:22'].Tilcara, '06:34');
});
test('un archivo con recorridos ambiguos no elige uno por su cuenta', () => {
 const r = route();
 const p = createImportPreview([{label:'Prueba', rows:[label,trip('05:22','Tilcara','06:34')]}], [r,{...r,id:'otro'}]);
 assert.equal(p.candidates.length, 0);
 assert.ok(p.warnings.length);
});
test('matriz conserva una columna vacía en escalas intermedias', () => {
 const rows = gridFromPositioned([
  {text:'Jujuy',x:0,y:5},{text:'00:15',x:100,y:5},{text:'02:15',x:155,y:5},
  {text:'Tilcara',x:0,y:20},{text:'03:44',x:155,y:20},
  {text:'La Quiaca',x:0,y:35},{text:'04:20',x:100,y:35},{text:'06:20',x:155,y:35},
 ]);
 assert.ok(!rows[1][1]);
 assert.equal(rows[1][2],'03:44');
});
