import { h, icon, input, kpi, put, table } from "./kit.js";
import { sb } from "./api.js";
import { addDays, todayJ, fmtDay } from "./model.js";
import { pageHead } from "./views-ops.js";
import { blockTotals, filterBlockStats, parseBlockStats } from "./block-stats-model.js";

export function bloqueos(ctx) {
  const hoy = todayJ();
  const desde = input({ label: "Desde", type: "date", value: addDays(hoy,-29), required:true });
  const hasta = input({ label: "Hasta", type: "date", value:hoy, required:true });
  const motivo = input({ label:"Buscar motivo", placeholder:"Todos los motivos" });
  const out = h("div",{ class:"vstack", "aria-live":"polite" });
  const result = h("div",{class:"vstack"});
  const rowsOut = h("div",{class:"vstack"});
  const submit = h("button",{type:"submit",class:"btn btn--primary"},icon("search",17),"Consultar");
  let busy=false, left=false, rows=null;
  ctx.cleanup(()=>{left=true;});
  // El refresco general de Gestión no debe borrar el período elegido ni la búsqueda.
  ctx.viewUpdate=()=>{};

  function drawRows() {
    if (rows===null || left) return;
    const visible = filterBlockStats(rows,motivo.get());
    const subtotal = blockTotals(visible);
    const filtered = motivo.get().trim() !== "";
    put(rowsOut,filtered && h("p",{class:"hint"},`Motivos que coinciden: ${visible.length} · ${subtotal.blocked} bloqueados · ${subtotal.released} liberados.`),
      table({label:"Bloqueos por motivo",empty:filtered?"Ningún motivo coincide con tu búsqueda.":"No hubo bloqueos en el período seleccionado.",rows:visible,cols:[
        {h:"Motivo",c:r=>r.reason},
        {h:"Bloqueados",num:true,c:r=>String(r.blocked)},
        {h:"Liberados",num:true,c:r=>String(r.released)},
        {h:"Sin liberar",num:true,c:r=>String(r.blocked-r.released)}
      ]}),
      h("p",{class:"hint"},"Se cuenta cada asiento y tramo que fue bloqueado. Los liberados siguen en el historial; no son ventas. «Sin liberar» no implica que el servicio todavía esté disponible."));
  }
  motivo.input.addEventListener("input",drawRows);
  async function load() {
    if (busy || left) return;
    const p_from=desde.get(),p_to=hasta.get();
    if(!p_from || !p_to || p_to<p_from) {
      hasta.error("Elegí un período válido.");rows=null;
      put(out,h("p",{class:"warn",role:"alert"},"Corregí las fechas para consultar."));
      return;
    }
    hasta.error(""); rows=null;
    busy=submit.disabled=desde.input.disabled=hasta.input.disabled=motivo.input.disabled=true;
    put(out,h("p",{class:"hint"},"Consultando bloqueos…"));
    try {
      const {data,error}=await sb.rpc("bol_block_stats",{p_from,p_to});
      if(error)throw error;
      if(left)return;
      rows=parseBlockStats(data);
      motivo.set("");
      const totals=blockTotals(rows);
      put(result,h("div",{class:"kpis kpis--sm"},
        kpi({label:"Asientos bloqueados en el período",value:String(totals.blocked)}),
        kpi({label:"Liberados de esos bloqueos",value:String(totals.released)}),
        kpi({label:"Sin liberar en el registro",value:String(totals.blocked-totals.released)})),
        motivo.el,rowsOut);
      put(out,h("p",{class:"hint"},`Período consultado: ${fmtDay(p_from)} al ${fmtDay(p_to)} · Todas las boleterías.`),result);
      drawRows();
    } catch(e) {
      if(left)return;
      const denied=/^(PERMISO:|SESION:)/.test(String(e?.message??"")) || e?.code==="42501";
      put(out,h("p",{class:"warn",role:"alert"},denied?"No tenés autorización para consultar este informe.":"No se pudieron consultar los bloqueos. Volvé a intentar."));
    } finally {
      if(!left)busy=submit.disabled=desde.input.disabled=hasta.input.disabled=motivo.input.disabled=false;
    }
  }
  const filtros=h("form",{class:"filters",onsubmit:e=>{e.preventDefault();void load();}},desde.el,hasta.el,submit);
  void load();
  return h("div",{class:"page"},pageHead("Estadísticas de bloqueos","Por fecha de bloqueo en Jujuy. Incluye todas las boleterías; no incluye ventas, reservas ni cupos externos."),filtros,out);
}
