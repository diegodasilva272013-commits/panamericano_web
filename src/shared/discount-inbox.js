// Solicitudes reales; toda decisión se valida en bol_discount_decide.
// Los avisos del dispositivo funcionan mientras la aplicación puede consultar.
// No se presenta este mecanismo como Web Push con la aplicación cerrada.
import { h, toast } from "../admin/ui.js";
import { createDiscountPush } from "./discount-push.js";
export const moneyExact=n=> "$ "+Number(n).toLocaleString("es-AR",{maximumFractionDigits:2,minimumFractionDigits:Number(n)%1?2:0});
export function discountQuote(d) {
  const original=Number(d.original_total), price=Number(d.requested_price), pax=Number(d.pax);
  if(d.requested_price==null || !(original>0 && price>0 && pax>0)) return null;
  const total=Math.round(price*pax*100)/100, amount=Math.round((original-total)*100)/100;
  if(!(amount>0 && total>0))return null;
  return {price,total,amount,pct:Math.round(amount/original*10000)/100};
}
export const discountMessage=d=>{
  const q=discountQuote(d);
  return `${d.boleteria||d.window} · ${d.window||""} solicita descuento: ${d.pax} pasaje(s)${q? ` · ${q.pct.toLocaleString("es-AR")}% · ${moneyExact(q.price)} c/u`:""}.`;
};
export async function enableDiscountNotices() {
  if(!("Notification" in window) || !("serviceWorker" in navigator)) {toast("Este navegador no admite avisos del dispositivo. Los avisos internos siguen activos.","err",6000);return;}
  try {
    if(await Notification.requestPermission()!=="granted"){toast("Notificaciones no habilitadas. Los avisos internos siguen activos.","err",6000);return;}
    const scope=location.pathname.startsWith("/boleteria")?"/boleteria":"/erp";
    const sw=scope==="/boleteria"?"/sw-boleteria.js":"/sw-gestion-notificaciones.js";
    await navigator.serviceWorker.register(sw,{scope});
    toast("Avisos habilitados mientras el sistema esté abierto.","ok",5000);
  } catch {toast("No se pudieron habilitar los avisos del dispositivo. Revisá los permisos del navegador.","err",6000);}
}
export async function notifyDiscount(d) {
  if(!("Notification" in window) || Notification.permission!=="granted" || !("serviceWorker" in navigator))return;
  try {
    const scope=location.pathname.startsWith("/boleteria")?"/boleteria":"/erp";
    const reg=await navigator.serviceWorker.getRegistration(scope);
    if(reg?.active) await reg.showNotification("Panamericano · Descuento pendiente",{body:discountMessage(d),tag:"pan-discount-"+d.id,icon:"/img/logo-panamericano-vector.svg",data:{url:scope==="/erp"?"/erp#/descuentos":"/boleteria"}});
  } catch { /* El aviso interno sigue disponible. */ }
}
export function createDiscountInbox({rpc, errorText, openDetails, onDecision, onPending, backgroundPush=false}) {
  let stopped=false,inflight=false,known=null,list=[],failed=false,busy=false;
  const button=h("button",{type:"button",class:"disc-inbox-button",onclick:()=>open()},"Descuentos");
  const notices=h("button",{type:"button",class:"btn btn--ghost btn--sm",onclick:enableDiscountNotices},backgroundPush?"Avisos con el sistema abierto":"Activar avisos del dispositivo");
  let pushKind="working";
  const pushStatus=h("p",{role:"status",class:"hint"},"Comprobando avisos con la aplicación cerrada…");
  const pushOn=h("button",{type:"button",class:"btn btn--ghost btn--sm",disabled:true,onclick:()=>pushKind==="unavailable"?push?.refresh():push?.activate()},"Activar avisos con la app cerrada");
  const pushOff=h("button",{type:"button",class:"btn btn--ghost btn--sm",hidden:true,onclick:async()=>{if(await push?.revoke())toast("Avisos de este dispositivo desactivados.","ok");else toast("No pudimos desactivar los avisos. Volvé a intentar.","err");}},"Desactivar avisos de este dispositivo");
  const descriptions={ready:"Podés recibir avisos aunque cierres Gestión.",active:"Avisos con la app cerrada activados en este dispositivo.",working:"Configurando avisos…",disabled:"Los avisos con la app cerrada todavía no están habilitados.",unavailable:"No pudimos comprobar los avisos cerrados. Los internos siguen funcionando.",denied:"Permiso de notificaciones no habilitado. Revisá los ajustes del dispositivo.",install:"En iPhone/iPad, agregá Gestión a la pantalla de inicio y abrila desde el ícono.",unsupported:"Este dispositivo no admite avisos cerrados."};
  const push=backgroundPush?createDiscountPush({rpc,onState:({kind,active,busy})=>{pushKind=kind;pushStatus.textContent=descriptions[kind]||descriptions.unavailable;pushOn.textContent=kind==="unavailable"?"Comprobar avisos":"Activar avisos con la app cerrada";pushOn.disabled=busy||!["ready","unavailable"].includes(kind);pushOn.hidden=active;notices.hidden=active;pushOff.hidden=!active;pushOff.disabled=busy;}}):null;
  const pushControls=backgroundPush?h("div",{class:"disc-push-settings"},pushStatus,pushOn,pushOff):null;
  const body=h("div",{class:"disc-inbox-list"});
  const dialog=h("dialog",{class:"disc-inbox", "aria-label":"Solicitudes de descuentos"},h("header",{},h("h2",{},"Solicitudes de descuentos"),h("button",{type:"button",class:"btn btn--ghost btn--sm",onclick:()=>dialog.close()},"Cerrar")),h("p",{},"Solo Administración autoriza solicitudes de otras ventanillas. El descuento directo del administrador se hace desde su propia caja."),notices,pushControls,body);
  const showError=()=>{button.textContent=failed?"Descuentos · sin conexión":`Descuentos${list.length?" ("+list.length+")":""}`;button.classList.toggle("has-pending",list.length>0);};
  function draw(){
    showError();if(!dialog.open)return;
    body.replaceChildren(...[failed?h("p",{role:"alert"},"No se pudieron consultar las solicitudes. Volvé a intentar."):null,...list.map(d=>{
      const q=discountQuote(d),note=h("input",{placeholder:"Nota opcional",maxLength:300,"aria-label":"Nota de "+d.ref});
      const status=h("p",{role:"status"});
      const reject=h("button",{type:"button",class:"btn btn--ghost",onclick:()=>decide(false)},"Rechazar");
      const approve=h("button",{type:"button",class:"btn btn--primary",disabled:!q,onclick:()=>decide(true)},"Aprobar descuento");
      async function decide(yes){
        if(busy||stopped||failed||!list.some(x=>x.id===d.id)||yes&&!q)return;
        busy=true;approve.disabled=reject.disabled=true;status.textContent="Registrando decisión…";
        try {await rpc("bol_discount_decide",yes?{p_id:d.id,p_approve:true,p_kind:"precio",p_value:q.price,p_note:note.value,p_minutes:60}:{p_id:d.id,p_approve:false,p_note:note.value});toast(yes?"Descuento autorizado. La ventanilla recibirá el aviso.":"Solicitud rechazada.","ok",8000);list=list.filter(x=>x.id!==d.id); onDecision?.(); }
        catch(e){status.textContent=errorText(e);toast(errorText(e),"err",8000);}
        finally{busy=false;approve.disabled=!q;reject.disabled=false;await refresh(true);}
      }
      return h("article",{class:"disc-inbox-card"},h("h3",{},d.boleteria||d.window),h("p",{},`${d.window} · ${d.requested_by} · ${d.ref}`),h("p",{},`${d.pax} pasajes · ${d.from} → ${d.to} · ${d.date} ${d.time} · asientos ${(d.seats||[]).join(", ")}`),h("p",{},d.reason),q?h("p",{},`Tarifa total ${moneyExact(d.original_total)} · descuento ${q.pct.toLocaleString("es-AR")}% (${moneyExact(q.amount)}) · a cobrar ${moneyExact(q.total)} (${moneyExact(q.price)} c/u)`):h("p",{},"Sin precio solicitado: revisalo en Gestión."),note,h("div",{class:"disc-inbox-actions"},reject,approve),status);
    }),!list.length&&!failed?h("p",{},"No hay solicitudes pendientes."):null,h("button",{type:"button",class:"btn btn--ghost btn--sm",onclick:()=>refresh(true)},"Actualizar"),openDetails?h("button",{type:"button",class:"btn btn--ghost btn--sm",onclick:()=>{dialog.close();openDetails();}},"Ver historial en Gestión"):null].filter(Boolean));
  }
  async function refresh(force=false){
    if(stopped||inflight||busy)return;
    inflight=true;
    try{
      const rows=await rpc("bol_discount_list",{p_status:"pendiente"});
      if(stopped)return;
      if(!Array.isArray(rows))throw Error("Respuesta incompleta");
      const next=rows.filter(x=>x.status==="pendiente");
      const change=failed||JSON.stringify(next)!==JSON.stringify(list);
      if(known){for(const d of next)if(!known.has(d.id)){toast(discountMessage(d),"ok",15000,{label:"Ver solicitud",run:open});if(!push?.isActive())notifyDiscount(d);}}
      else if(next.length)toast(`${next.length} solicitudes de descuentos pendientes.`,"ok",15000,{label:"Ver solicitudes",run:open});
      known=new Set(next.map(d=>d.id));list=next;failed=false;onPending?.(next);showError();if(change||force)draw();
    }catch(e){if(stopped)return;failed=true;list=[];onPending?.([]);showError();draw();}
    finally{inflight=false;}
  }
  function open(){if(stopped)return;if(!dialog.isConnected)document.body.append(dialog);if(!dialog.open)dialog.showModal();push?.refresh();draw();refresh(true);}
  const interval=setInterval(()=>refresh(),5000);
  const visible=()=>{if(!document.hidden)refresh();};addEventListener("online",visible);document.addEventListener("visibilitychange",visible);
  refresh();
  return {button,open,revokeDeviceNotices:()=>push?.revoke(),stop(){stopped=true;push?.stop();clearInterval(interval);removeEventListener("online",visible);document.removeEventListener("visibilitychange",visible);dialog.remove();}};
}
