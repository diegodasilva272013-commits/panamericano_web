// Boleto impreso (térmica de 80 mm; también sale bien en hoja A4). Uno por asiento, cada uno en su propio corte.
// El código y el QR llevan a /verificar: el chofer o el inspector comprueban ahí que el boleto es auténtico y vigente.
import qrcode from "qrcode-generator";
import { short, money, docPretty } from "./model.js";

const TZ = "America/Argentina/Jujuy";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const qrSvg = (text, cell = 3) => { const q = qrcode(0, "M"); q.addData(text); q.make(); return q.createSvgTag({ cellSize: cell, margin: 0, scalable: true }); };
export const verifyUrl = (code) => `${location.origin}/verificar?c=${encodeURIComponent(code)}`;
const fDate = (iso) => new Intl.DateTimeFormat("es-AR", { timeZone: "UTC", weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(String(iso).slice(0, 10) + "T12:00:00Z"));
const fStamp = (ts) => new Intl.DateTimeFormat("es-AR", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ts));

export function ticketHtml(t, { routeName = "", seller = "", reprint = false, timesOf = null } = {}) {
  const who = t.name && t.name !== "Pasajero" ? esc(t.name) : "";
  // horas publicadas en el panel: cuándo pasa por donde sube y cuándo llega. Si no están cargadas, se imprime la salida del origen.
  const tm = timesOf ? timesOf(t) : {}, day = tm.board?.date || t.date;
  return `<article class="tk">
    <header class="tk__head"><img src="/img/logo-panamericano-vector.svg" alt="" class="tk__logo"><div><b>Panamericano de Jujuy S.A.</b><span>Boleto de pasaje</span></div></header>
    ${reprint ? `<p class="tk__copy">REIMPRESIÓN</p>` : ""}
    <p class="tk__route">${esc(routeName || `${short(t.from)} → ${short(t.to)}`)}</p>
    <dl class="tk__grid">
      <div><dt>Sube en</dt><dd>${esc(short(t.from))}</dd></div><div><dt>Baja en</dt><dd>${esc(short(t.to))}</dd></div>
      <div><dt>Fecha</dt><dd>${esc(fDate(day))}</dd></div><div><dt>${tm.origin ? "Sale" : tm.board ? "Pasa" : "Sale del origen"}</dt><dd>${esc(tm.board ? tm.board.time : t.time)} h</dd></div>
      ${tm.arrive ? `<div><dt>Llega</dt><dd>${esc(tm.arrive.time)} h${tm.arrive.date !== day ? " (día sig.)" : ""}</dd></div>` : ""}
    </dl>
    <div class="tk__seat"><span>Asiento</span><b>${esc(t.seat)}</b></div>
    ${who || t.doc ? `<p class="tk__pax">${who}${who && t.doc ? "<br>" : ""}${t.doc ? "DNI " + esc(docPretty(t.doc)) : ""}</p>` : ""}
    <p class="tk__price">${t.price != null ? money(t.price) : ""} · ${t.method === "efectivo" ? "Efectivo" : "Mercado Pago"}${Number(t.discount) > 0 ? `<br><small>Tarifa ${money(t.original)} · descuento autorizado ${esc(t.discount_ref || "")} −${money(t.discount)}</small>` : ""}</p>
    ${t.offline
      ? `<div class="tk__code tk__code--off"><div><span>Boleto emitido sin conexión</span><b>${esc(t.local_ref)}</b><small>Se registra y se valida cuando vuelve internet.</small></div></div>`
      : `<div class="tk__code"><div class="tk__qr">${qrSvg(verifyUrl(t.code))}</div><div><span>Código</span><b>${esc(t.code)}</b><small>Verificalo escaneando el QR${t.local_ref ? " · emitido sin conexión como " + esc(t.local_ref) : ""}</small></div></div>`}
    <footer class="tk__foot">Emitido ${esc(fStamp(t.issued_at))} · ${esc(t.window || t.boleteria)}${seller ? " · " + esc(seller) : ""}<br>${t.sale ? "Venta " + esc(t.sale) + " · " : ""}No válido como factura</footer>
  </article>`;
}

// Ancho del papel de la impresora de este equipo (se elige en la pestaña Equipo): 80 mm, 58 mm u hoja A4.
const PAPER = { "80": { page: "80mm auto", margin: "2mm 3mm", width: "72mm" }, "58": { page: "58mm auto", margin: "1mm 2mm", width: "52mm" }, a4: { page: "A4", margin: "12mm", width: "72mm" } };
export function setPaper(kind) {
  const p = PAPER[kind] || PAPER["80"];
  let st = document.getElementById("paper-style");
  if (!st) { st = document.createElement("style"); st.id = "paper-style"; document.head.append(st); }
  st.textContent = `@page ticket{size:${p.page};margin:${p.margin}} .tk{width:${p.width}}`;
}

// Abre el diálogo de impresión del sistema (ahí se elige la impresora). Resuelve cuando el diálogo se cierra; si el
// navegador no puede imprimir, rechaza. La venta YA está guardada: imprimir nunca la deshace ni la repite.
// Ojo: que el diálogo se haya abierto NO prueba que el papel salió; eso lo confirma el operador.
export function printTickets(tickets, opts = {}) {
  let area = document.getElementById("print-area");
  if (!area) { area = document.createElement("div"); area.id = "print-area"; document.body.append(area); }
  area.innerHTML = tickets.map((t) => ticketHtml(t, opts)).join("");
  const imgs = [...area.querySelectorAll("img")];
  return Promise.all(imgs.map((i) => (i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; })))).then(() => {
    document.body.classList.add("is-printing");
    try { window.print(); }
    finally { setTimeout(() => document.body.classList.remove("is-printing"), 400); }
  });
}
