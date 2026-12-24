import test from 'node:test';import assert from 'node:assert/strict';
import {parseCommissionRule,commissionRuleLabel,commissionDetail,commissionTicketLabel} from '../src/shared/commission-model.js';
import {cashReportHtml} from '../src/boleteria/cash-report.js';
test('Validación explícita de tasas y regla por boleto',()=>{
 assert.equal(parseCommissionRule({kind:'percent',rate:'12,50',basis:'net',reason:'Acuerdo QA'}).rate,12.5);
 assert.equal(parseCommissionRule({kind:'fixed',rate:'0',reason:'Acuerdo QA'}).rate,0);
 assert.deepEqual(parseCommissionRule({kind:'disabled',rate:'100',reason:'Regla anulada'}),{kind:'disabled',basis:null,rate:null,reason:'Regla anulada'});
 for(const v of ['','-1','1.000','1e2','100.01','12,345'])assert(parseCommissionRule({kind:'percent',rate:v,basis:'list',reason:'Motivo QA'}).error);
 assert(parseCommissionRule({kind:'percent',rate:'12',basis:'',reason:'Motivo QA'}).error);
 assert(parseCommissionRule({kind:'fixed',rate:'12',reason:'x'}).error);
 assert.equal(commissionRuleLabel(null),'Sin regla configurada');assert.match(commissionRuleLabel({kind:'percent',basis:'net',rate:10}),/10%.*precio final/);
 assert.equal(commissionTicketLabel({amount:null,state:'historic_unrecorded'}),'Histórico sin registro');
 assert.equal(commissionDetail({earned:0}),null);
});
const now='2026-12-24T12:30:00-03:00';
const c={id:'qa-cash',open:false,window:'QA caja',boleteria:'Tilcara',user:'QA',opened_at:now,closed_at:now,opening_float:1000,counted_cash:21000,expected_cash:21000,difference:0,totals:{tickets:2,voided:0,sales:1,tickets_amount:20000,discounts:{count:0,amount:0},by_method:{efectivo:{cobros:20000,devoluciones:0,neto:20000}}},tickets:[{code:'QA1',sale:'QA-SALE',seat:'1',from:'Tilcara',to:'La Quiaca',date:'2026-12-25',time:'09:30',issued_at:now,price:10000,method:'efectivo',name:'Persona QA'},{code:'QA2',sale:'QA-SALE',seat:'2',from:'Tilcara',to:'La Quiaca',date:'2026-12-25',time:'09:30',issued_at:now,price:10000,method:'efectivo',name:'Persona QA 2'}],payments:[{kind:'cobro',code:'QA-SALE',at:now,method:'efectivo',amount:20000}],discounts:[],commission:{affects_cash:false,issued:[{code:'QA1',amount:1000,state:'configured'},{code:'QA2',amount:null,state:'historic_unrecorded'}],reversals:[{code:'QA-VOID',boleteria:'<QA & compañía>',amount:200,state:'configured',reversed_at:now}],earned:1000,reversed:200,net_accrued:800,unknown_issued:1,unknown_reversed:0}};
test('Informe de caja conserva efectivo, emite cada comisión y reversión una vez y distingue histórico',()=>{
 for(const kind of ['58','80','a4','a4-horizontal']){
  const html=cashReportHtml(c,kind);
  assert.match(html,/Com(?:isión:|\.) \$ 1\.000/);
  assert.match(html,/Com(?:isión:|\.) Histórico sin registro/);
  assert.equal((html.match(/QA-VOID/g)||[]).length,1);
  assert.match(html,/&lt;QA &amp; compañía&gt;/);
  assert.match(html,/Saldo de comisiones registrado/);
  assert.match(html,/Parcial · 1 sin calcular\/revisar/);
  assert.match(html,/EFECTIVO QUE DEBE HABER EN CAJA<\/span><strong>\$ 21\.000<\/strong>/);
  assert.match(html,/no reducen el efectivo esperado/);
 }
 assert.match(cashReportHtml({...c,commission:undefined}),/Comisiones: información no disponible/);
});
