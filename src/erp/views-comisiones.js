import { h, table, input, drawer, put, chip, kpi } from "./kit.js";
import { toast, plainErr, confirmBox } from "../admin/ui.js";
import { sb } from "./api.js";
import { todayJ, addDays } from "./model.js";
import { pageHead } from "./views-ops.js";
import { commissionMoney, commissionRuleLabel, commissionStateLabel, commissionTicketLabel, parseCommissionRule, commissionDetail } from "../shared/commission-model.js";

const stamp = ts => ts ? new Intl.DateTimeFormat("es-AR",{ timeZone:"America/Argentina/Jujuy", dateStyle:"short", timeStyle:"short" }).format(new Date(ts)) : "—";
const why = e => { const m=String(e?.message||e||""); return /^[A-Z_]+:/.test(m)?m.replace(/^[A-Z_]+:/,""):plainErr(e); };
async function rpc(fn,args={}) { const {data,error}=await sb.rpc(fn,args); if(error)throw new Error(error.message); return data; }
const missing = v => Number(v.unknown_issued||0)+Number(v.unknown_reversed||0);

export function cashCommissionPanel(raw) {
  const c=commissionDetail(raw);
  if (!c) return h("p",{class:"hint"},"Comisiones no disponibles para este informe.");
  return h("section",{class:"vstack"},
    h("p",{class:"lbl"},"Comisiones por pasaje · registro separado del efectivo"),
    h("div",{class:"kpis kpis--sm"},
      kpi({label:"Devengadas registradas",value:commissionMoney(c.earned)}),
      kpi({label:"Reversiones registradas",value:commissionMoney(c.reversed)}),
      kpi({label:"Saldo de comisiones registradas",value:commissionMoney(c.net_accrued),sub:missing(c)?"Parcial: faltan comisiones por revisar":"No se descuenta del arqueo"}),
      kpi({label:"Sin cálculo / revisar",value:String(missing(c)),tone:missing(c)?"warn":""})),
    table({label:"Comisiones emitidas",empty:"Sin boletos para calcular.",rows:c.issued,cols:[
      {h:"Boleto",c:x=>h("span",{},h("strong",{},x.code),h("small",{class:"sub block"},"Asiento "+x.seat))},
      {h:"Regla de emisión",c:x=>x.kind?commissionRuleLabel(x):commissionStateLabel(x.state)},
      {h:"Base / precio",c:x=>commissionMoney(x.basis_amount??x.net_fare??x.price)},
      {h:"Comisión",num:true,c:x=>commissionTicketLabel(x)}]}),
    table({label:"Reversiones",empty:"Sin reversiones de comisión.",rows:c.reversals,cols:[
      {h:"Boleto",c:x=>x.code},{h:"Boletería original",c:x=>x.boleteria},{h:"Anulado",c:x=>stamp(x.reversed_at)},
      {h:"Comisión revertida",num:true,c:x=>commissionTicketLabel(x)}]}));
}

export function comisiones(ctx) {
  const listOut=h("div",{class:"vstack"}), reportOut=h("div",{class:"vstack"});
  const from=input({label:"Desde",type:"date",value:addDays(todayJ(),-7)}),to=input({label:"Hasta",type:"date",value:todayJ()});
  const filter=input({label:"Boletería",options:[["","Todas"]]});
  let alive=true,loadSeq=0,reportSeq=0, rows=[];
  ctx.cleanup(()=>{alive=false;loadSeq++;reportSeq++;});
  ctx.viewUpdate=()=>{}; // no descartar formularios por el refresco general
  function edit(row) {
    if (!ctx.can("boleteria.comisiones")) return;
    const old=row.current;
    const kind=input({label:"Tipo de comisión",options:[["","Elegí el tipo"],["fixed","Importe fijo por boleto"],["percent","Porcentaje"],["disabled","Desactivar comisión"]],value:old?.kind||""});
    const basis=input({label:"Base del porcentaje",options:[["","Elegí la base"],["net","Precio final cobrado"],["list","Tarifa de lista"]],value:old?.basis||""});
    const rate=input({label:"Valor por boleto",inputmode:"decimal",value:old?.rate==null?"":String(old.rate).replace(".",",")});
    const reason=input({label:"Motivo del cambio",long:true,required:true,max:300,placeholder:"Ej.: nuevo acuerdo de comisión"});
    const err=h("p",{class:"ferr",role:"alert"});
    const refresh=()=>{const k=kind.get();basis.el.hidden=k!=="percent";basis.el.style.display=basis.el.hidden?"none":"";rate.el.hidden=!["fixed","percent"].includes(k);rate.el.style.display=rate.el.hidden?"none":"";rate.el.querySelector("label").textContent=k==="percent"?"Porcentaje (%)":"Importe fijo por boleto ($)";};
    kind.input.onchange=()=>{rate.set("");basis.set("");err.textContent="";refresh();};for(const field of [basis,rate,reason])field.input.addEventListener("input",()=>{err.textContent="";});refresh();
    const save=h("button",{class:"btn btn--primary",type:"button",onclick:async()=>{
      if(save.disabled)return;
      const result=parseCommissionRule({kind:kind.get(),basis:basis.get(),rate:rate.get(),reason:reason.get()});
      if(result.error){err.textContent=result.error;return;}
      if(!await confirmBox("Guardar "+commissionRuleLabel(result)+" para "+row.boleteria+". Se aplica únicamente a boletos nuevos; no cambia la plata de caja ni los boletos anteriores.","Guardar regla","Volver"))return;
      save.disabled=true;err.textContent="";
      try{
        await rpc("bol_commission_save",{p_boleteria:row.boleteria,p_kind:result.kind,p_basis:result.basis,p_rate:result.rate,p_reason:result.reason,p_expected:old?.id||null});
        if(!alive)return;dr.close();toast("Regla guardada. Se aplica al emitir los próximos boletos.","ok");await load();await report();
      }catch(e){if(alive&&dr.el.isConnected)err.textContent=why(e);}
      finally{save.disabled=false;}
    }},"Guardar regla");
    const dr=drawer({title:"Comisión de "+row.boleteria,sub:"Vigencia inmediata · sin cambios retroactivos",body:h("div",{class:"vstack"},
      h("p",{class:"hint"},"Regla anterior: "+commissionRuleLabel(old)),kind.el,basis.el,rate.el,reason.el,err,
      h("p",{class:"hint"},"Precio final = después del descuento; tarifa de lista = antes del descuento. Se registra la regla de cada boleto, sin debitarla de caja."),
      h("p",{class:"lbl"},"Historial reciente"),
      table({label:"Historial de reglas",rows:row.history||[],empty:"Todavía no hay modificaciones.",cols:[
        {h:"Vigencia",c:x=>stamp(x.effective_at)},{h:"Regla",c:commissionRuleLabel},
        {h:"Responsable",c:x=>x.actor||"—"},{h:"Motivo",c:x=>x.reason}]})),foot:[save]});
  }
  async function load() {
    const seq=++loadSeq;put(listOut,h("p",{class:"hint"},"Cargando reglas…"));
    try {
      const r=await rpc("bol_commission_rules_list");if(!alive||seq!==loadSeq)return;
      if(!Array.isArray(r))throw new Error("No se pudo leer la configuración de comisiones.");
      rows=r;const chosen=filter.get();filter.input.replaceChildren(h("option",{value:""},"Todas"),...rows.map(x=>h("option",{value:x.boleteria},x.boleteria)));filter.set(rows.some(x=>x.boleteria===chosen)?chosen:"");
      put(listOut,table({label:"Reglas vigentes por boletería",rows,empty:"No hay ventanillas registradas.",onRow:edit,cols:[
        {h:"Boletería",c:x=>h("strong",{},x.boleteria)},{h:"Comisión vigente",c:x=>x.current?h("span",{style:"display:inline-block;white-space:normal;overflow-wrap:anywhere;max-width:100%"},commissionRuleLabel(x.current)):chip("Sin configurar","warn")},
        {h:"Vigente desde",c:x=>stamp(x.current?.effective_at)},
        {h:"Acción",c:()=>h("span",{class:"link"},"Ver / cambiar regla")}]}));
    }catch(e){if(alive&&seq===loadSeq)put(listOut,h("p",{class:"empty",role:"alert"},why(e)));}
  }
  async function report() {
    const seq=++reportSeq, f=from.get(), t=to.get(), branch=filter.get();
    if(!f||!t||t<f){put(reportOut,h("p",{role:"alert",class:"hint"},"Elegí un rango de fechas válido."));return;}
    put(reportOut,h("p",{class:"hint"},"Consultando comisiones registradas…"));
    try{
      const r=await rpc("bol_commission_report",{p_from:f,p_to:t,p_boleteria:branch||null});
      if(!alive||seq!==reportSeq)return;if(!Array.isArray(r))throw Error("No se pudo leer la rendición.");
      put(reportOut,table({label:"Rendición por boletería",rows:r,empty:"No hay emisiones o anulaciones en este período.",cols:[
        {h:"Boletería",c:x=>h("strong",{},x.boleteria)},
        {h:"Boletos",num:true,c:x=>String(x.issued)},
        {h:"Devengadas",num:true,c:x=>commissionMoney(x.earned)},
        {h:"Reversiones",num:true,c:x=>commissionMoney(x.reversed)},
        {h:"Saldo registrado",num:true,c:x=>h("strong",{},commissionMoney(x.net_accrued))},
        {h:"Sin calcular / revisar",c:x=>missing(x)?chip(String(missing(x)),"warn"):"0"},
        {h:"Anulaciones sin caja",c:x=>String(x.without_cash)}]}),
        h("p",{class:"hint"},"Un saldo con casos sin calcular es parcial. Las reversiones pertenecen a la boletería que emitió el boleto, aunque se registren en otra caja."));
    }catch(e){if(alive&&seq===reportSeq)put(reportOut,h("p",{class:"empty",role:"alert"},why(e)));}
  }
  const filters=h("form",{class:"filters",onsubmit:e=>{e.preventDefault();report();}},from.el,to.el,filter.el,h("button",{class:"btn",type:"submit"},"Ver rendición"));
  void load();void report();
  return h("div",{class:"page"},pageHead("Comisiones de boletería","Configurá una comisión por pasaje físico. Se conserva la regla de cada boleto; los importes históricos sin regla quedan identificados, sin inventar tasas."),
    listOut,h("p",{class:"lbl"},"Rendición por período"),filters,reportOut);
}
