// Informe de auditoría de una caja: se arma exclusivamente con bol_cash_detail.
// No inventa movimientos, ni vuelve a cerrar o cobrar una caja.
import { short } from "./model.js";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
const cash = n => n == null ? "—" : esc("$ "+Number(n).toLocaleString("es-AR",{maximumFractionDigits:2,minimumFractionDigits:Number(n)%1?2:0}));
const fmt = ts => ts ? esc(new Intl.DateTimeFormat("es-AR",{timeZone:"America/Argentina/Jujuy",day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).format(new Date(ts))) : "—";
const METHOD = {efectivo:"Efectivo",mercadopago:"Mercado Pago",transferencia:"Transferencia",tarjeta:"Tarjeta",otro:"Otro"};
const PRINT = {sin_pedido:"Sin imprimir",pedido:"Impresión sin confirmar",salio:"Impreso",no_salio:"No salió"};
const reportRow = (title, body) => `<div class="cash-print__row"><b>${title}</b><div>${body}</div></div>`;
const empty = '<p>Sin registros.</p>';
const table = (headers, widths, rows) => rows.length ? `<table class="cash-print__table"><colgroup>${widths.map(w=>`<col style="width:${w}%">`).join("")}</colgroup><thead><tr>${headers.map(h=>`<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows.map(cells=>`<tr>${cells.map(cell=>`<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table>` : empty;
const sub = s => s ? `<span class="cash-print__sub">${s}</span>` : "";
// La anulación registra el código de boleto en la nota del movimiento.
// Solo atribuir una devolución individual si coincide el código exacto y la venta.
const refundFor = (c,r) => c.payments.filter(p=>p.kind==="devolucion" && p.code===r.sale && String(p.note||"").startsWith("Anulación del boleto "+r.code+" (asiento ")).reduce((sum,p)=>sum+Number(p.amount||0),0);
const compactTickets = c => table(
  ["Fecha y hora de emisión","Boleto / venta / asiento","Origen / destino / viaje","Pasajero","Precio / importe / pago","Estado / anulación","Impresión"],
  [15,17,19,15,14,12,8],
  c.tickets.map((r,i)=>[
    `${fmt(r.issued_at)}${sub(esc(r.seller||""))}`,
    `${i+1}. <b>${esc(r.code)}</b>${sub(esc(r.sale)+" · As. "+esc(r.seat))}`,
    `${esc(r.from)} → ${esc(r.to)}${sub(esc(r.date)+" "+esc(r.time)+" h")}`,
    r.name && r.name!=="Pasajero" ? esc(r.name) : "Nombre no registrado",
    `<b>${cash(r.price)}</b> · ${esc(METHOD[r.method]||r.method)}${refundFor(c,r)>0?sub("Dev. "+cash(refundFor(c,r))+" · Neto "+cash(Number(r.price)-refundFor(c,r))):""}${Number(r.discount)>0?sub("Desc. "+cash(r.discount)+" ("+esc(r.discount_ref||"")+")"):""}${r.manual?sub("Precio manual"):""}`,
    r.voided ? `<b>ANULADO</b>${sub(fmt(r.voided_at))}${sub(esc(r.voided_by||""))}${sub(esc(r.void_reason||""))}` : "Vigente",
    `${esc(PRINT[r.print_state]||r.print_state||"Sin constancia")} · ${esc(r.prints??"—")} ped.${r.local_ref?sub("Offline: "+esc(r.local_ref)):""}`
  ]));
const compactPayments = c => table(
  ["Fecha y hora","Venta asociada","Movimiento","Medio de pago","Importe","Referencia / nota"],
  [17,19,13,15,14,22],
  c.payments.map(p=>[fmt(p.at),esc(p.code),esc(p.kind==="cobro"?"Cobro":p.kind==="devolucion"?"Devolución":p.kind),esc(METHOD[p.method]||p.method),`<b>${cash(p.amount)}</b>`,esc(p.ref||"") + sub(esc(p.note||""))]));
const compactDiscounts = c => table(
  ["Referencia / estado","Venta / asientos","Original","Descuento","Final","Autorización / motivo"],
  [17,20,11,11,11,30],
  c.discounts.map(d=>[`${esc(d.ref)}${sub(esc(d.status))}`,`${esc(d.sale||"—")}${sub("Asientos: "+esc((d.seats||[]).join(", ")))}`,cash(d.original_total),cash(d.discount_amount),cash(d.final_total),`${esc(d.decided_by||"—")}${sub(fmt(d.decided_at))}${sub(esc(d.reason||""))}${d.applied?.reverted_at?sub("Revertido: "+fmt(d.applied.reverted_at)+" · "+esc(d.applied.revert_reason||"")):""}`]));
const a4 = kind => kind==="a4" || kind==="a4-horizontal";
export function cashReportHtml(c, kind="80") {
  const wide=a4(kind), row=(title,body)=>reportRow(title,wide ? body.replaceAll("<br>"," · ") : body);
  if (!c?.id || !c.totals || !Array.isArray(c.tickets) || !Array.isArray(c.payments) || !Array.isArray(c.discounts)) throw new Error("Falta el detalle de la caja. Volvé a consultar antes de imprimir.");
  const t=c.totals, closed=!c.open, name = r => r.name && r.name !== "Pasajero" ? esc(r.name) : "Nombre no registrado";
  return `<article class="cash-print${wide?" cash-print--wide cash-print--table":""}">
  <header><img src="/img/logo-panamericano-vector.svg" alt=""><div><h1>${closed?"Planilla de recaudación · Cierre de caja":"Planilla de recaudación · Caja abierta"}</h1><b>Panamericano de Jujuy S.A.</b></div></header>
  <p class="cash-print__meta">${esc(c.boleteria)} · ${esc(c.window)}${wide?" · ":"<br>"}Boletero: ${esc(c.user)}${wide?" · ":"<br>"}Caja: ${esc(c.id)}<br>Abrió: ${fmt(c.opened_at)}${closed?` · Cerró: ${fmt(c.closed_at)} · ${esc(c.closed_by)}`:""}${wide?" · ":"<br>"}Emitida: ${fmt(new Date())}</p>
  <h2>Resumen ${closed?"guardado al cierre":"actual"}</h2>
  ${row("Boletos y ventas",`Vigentes: ${esc(t.tickets ?? "—")} · anulados: ${esc(t.voided ?? "—")} · ventas: ${esc(t.sales ?? "—")}<br>Descuentos: ${cash(t.discounts?.amount)}`)}
  ${Object.entries(t.by_method || {}).map(([m,v])=>row(esc(METHOD[m]||m),`Cobros: ${cash(v.cobros)} · devoluciones: ${cash(v.devoluciones)}<br>Neto: ${cash(v.neto)}`)).join("")||empty}
  ${row("Efectivo",`Fondo: ${cash(c.opening_float)} · esperado: ${cash(c.expected_cash ?? t.expected_cash)}${closed?`<br>Contado: ${cash(c.counted_cash)} · diferencia: ${cash(c.difference)}`:""}`)}
  ${c.close_note?row("Nota del cierre",esc(c.close_note)):""}
  <h2>Todos los boletos (${c.tickets.length})</h2>
  ${wide?compactTickets(c):c.tickets.map((r,i)=>row(`${i+1}. ${esc(r.code)} · asiento ${esc(r.seat)}`,`Venta: ${esc(r.sale)}<br>${fmt(r.issued_at)} · ${esc(r.seller||"") }<br>${esc(short(r.from))} → ${esc(short(r.to))} · ${esc(r.date)} ${esc(r.time)} h<br>Pasajero: ${name(r)}<br>${cash(r.price)} · ${esc(METHOD[r.method]||r.method)}${Number(r.discount)>0?` · descuento ${cash(r.discount)} (${esc(r.discount_ref||"")})`:""}${r.manual?" · precio manual":""}<br>${r.voided?`ANULADO · ${fmt(r.voided_at)} · ${esc(r.voided_by||"")} · ${esc(r.void_reason||"")}`:"Vigente"}<br>${esc(PRINT[r.print_state]||r.print_state||"Sin constancia")} · pedidos de impresión: ${esc(r.prints??"—")}${r.local_ref?` · offline: ${esc(r.local_ref)}`:""}`)).join("")||empty}
  ${wide?'<p>Devoluciones de esta caja: identificadas por boleto cuando consta el código. Todos los cobros y devoluciones figuran abajo.</p>':""}
  <h2>Movimientos de caja (${c.payments.length})</h2>
  ${wide?compactPayments(c):c.payments.map((p,i)=>row(`${i+1}. ${esc(p.kind==="cobro"?"Cobro":p.kind==="devolucion"?"Devolución":p.kind)} · ${cash(p.amount)}`,`${fmt(p.at)} · ${esc(METHOD[p.method]||p.method)}<br>Venta: ${esc(p.code)}${p.ref?` · ref. ${esc(p.ref)}`:""}${p.note?`<br>${esc(p.note)}`:""}`)).join("")||empty}
  <h2>Descuentos aplicados (${c.discounts.length})</h2>
  ${wide?compactDiscounts(c):c.discounts.map((d,i)=>row(`${i+1}. ${esc(d.ref)} · ${esc(d.status)}`,`Venta: ${esc(d.sale||"—")} · asientos: ${esc((d.seats||[]).join(", "))}<br>Original: ${cash(d.original_total)} · descuento: ${cash(d.discount_amount)} · final: ${cash(d.final_total)}<br>Autorizó: ${esc(d.decided_by||"—")} · ${fmt(d.decided_at)}${d.reason?`<br>${esc(d.reason)}`:""}${d.applied?.reverted_at?`<br>Revertido: ${fmt(d.applied.reverted_at)} · ${esc(d.applied.revert_reason||"")}`:""}`)).join("")||empty}
  <footer>Fin del informe · ${c.tickets.length} boletos · ${c.payments.length} movimientos · ${c.discounts.length} descuentos.${closed?" Los estados del detalle son los consultados al imprimir; los totales son los guardados al cierre.":""}</footer>
  </article>`;
}
export async function printCashReport(c, kind="80") {
  const html=cashReportHtml(c,kind);
  let area=document.getElementById("print-area"); if(!area){area=document.createElement("div");area.id="print-area";document.body.append(area);}
  let st=document.getElementById("cash-paper-style"); if(!st){st=document.createElement("style");st.id="cash-paper-style";document.head.append(st);}
  const paper=kind==="58"?"58mm 250mm":kind==="a4-horizontal"?"A4 landscape":kind==="a4"?"A4 portrait":"80mm 250mm";
  const width=kind==="58"?"52mm":a4(kind)?"auto":"72mm";
  st.textContent=`@page cashreport{size:${paper};margin:${a4(kind)?"8mm":"3mm 2mm"}} .cash-print{width:${width}}`;
  area.innerHTML=html;
  await Promise.all([...area.querySelectorAll("img")].map(i=>i.complete?Promise.resolve():new Promise(r=>{i.addEventListener("load",r,{once:true});i.addEventListener("error",r,{once:true});})));
  if(document.fonts?.ready) await document.fonts.ready;
  document.body.classList.add("is-printing");
  await new Promise((resolve,reject)=>{let timer;const done=()=>{clearTimeout(timer);window.removeEventListener("afterprint",done);document.body.classList.remove("is-printing");resolve();};
    window.addEventListener("afterprint",done,{once:true});timer=setTimeout(done,120000);
    try{window.print();}catch(e){clearTimeout(timer);window.removeEventListener("afterprint",done);document.body.classList.remove("is-printing");reject(e);}
  });
}
