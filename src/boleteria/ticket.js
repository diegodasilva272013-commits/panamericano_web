// Boleto impreso (térmica de 80 mm; también sale bien en hoja A4). Uno por asiento, cada uno en su propio corte.
// El código y el QR llevan a /verificar: el chofer o el inspector comprueban ahí que el boleto es auténtico y vigente.
import qrcode from "qrcode-generator";
import { short, money, docPretty } from "./model.js";

const TZ = "America/Argentina/Jujuy";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const qrSvg = (text, cell = 3) => { const q = qrcode(0, "M"); q.addData(text); q.make(); return q.createSvgTag({ cellSize: cell, margin: cell * 4, scalable: true }); };
export const verifyUrl = (code) => `${location.origin}/verificar?c=${encodeURIComponent(code)}`;
const fDate = (iso) => new Intl.DateTimeFormat("es-AR", { timeZone: "UTC", weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(String(iso).slice(0, 10) + "T12:00:00Z"));
const fStamp = (ts) => new Intl.DateTimeFormat("es-AR", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ts));

export function ticketHtml(t, { routeName = "", seller = "", reprint = false, timesOf = null, batchIndex = 0, batchCount = 0 } = {}) {
  const who = t.name && t.name !== "Pasajero" ? esc(t.name) : "Nombre no registrado";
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
    ${batchCount > 1 ? `<p class="tk__batch">Venta de ${batchCount} asientos · boleto ${batchIndex} de ${batchCount}</p>` : ""}
    <p class="tk__pax"><small>Pasajero</small><br>${who}${t.doc ? "<br>DNI " + esc(docPretty(t.doc)) : ""}</p>
    <p class="tk__price">${t.price != null ? money(t.price) : ""} · ${esc(({efectivo:"Efectivo",pos:"POS",transferencia:"Transferencia",mercadopago:"Mercado Pago",tarjeta:"Tarjeta",otro:"Otro"})[t.method]||t.method)}${Number(t.discount) > 0 ? `<br><small>Tarifa ${money(t.original)} · descuento autorizado ${esc(t.discount_ref || "")} −${money(t.discount)}</small>` : ""}</p>
    ${t.offline
      ? `<div class="tk__code tk__code--off"><div><span>Boleto emitido sin conexión</span><b>${esc(t.local_ref)}</b><small>Se registra y se valida cuando vuelve internet.</small></div></div>`
      : `<div class="tk__code"><div class="tk__qr">${qrSvg(verifyUrl(t.code))}</div><div><span>Código</span><b>${esc(t.code)}</b><small>Verificalo escaneando el QR${t.local_ref ? " · emitido sin conexión como " + esc(t.local_ref) : ""}</small></div></div>`}
    <footer class="tk__foot">Emitido ${esc(fStamp(t.issued_at))} · ${esc(t.window || t.boleteria)}${seller ? " · " + esc(seller) : ""}<br>${t.sale ? "Venta " + esc(t.sale) + " · " : ""}No válido como factura</footer>
  </article>`;
}

// Ancho del papel de la impresora de este equipo (se elige en la pestaña Equipo): 80 mm, 58 mm u hoja A4.
const PAPER = {
  "80": { paper: 80, margin: "2mm 3mm", width: 72, verticalMargin: 4 },
  "58": { paper: 58, margin: "2mm 2mm", width: 52, verticalMargin: 4 },
  a4: { paper: null, margin: "12mm", width: 72, verticalMargin: 24 }
};
let paperKind = "80";
function paperStyle(height = 160) {
  const p = PAPER[paperKind];
  let st = document.getElementById("paper-style");
  if (!st) { st = document.createElement("style"); st.id = "paper-style"; document.head.append(st); }
  // CSS size no admite "80mm auto". Una página real por boleto, con alto medido antes de imprimir.
  const page = p.paper ? `${p.paper}mm ${height}mm` : "A4";
  st.textContent = `@page ticket{size:${page};margin:${p.margin}} .tk{width:${p.width}mm}`;
}
export function setPaper(kind) {
  paperKind = Object.hasOwn(PAPER, kind) ? kind : "80";
  paperStyle();
}

// Medir TODOS los boletos con el ancho real antes de abrir el diálogo; no se recorta el QR ni se comparte página.
// La impresión no repite la venta ni modifica el código que valida el guarda.
export async function printTickets(tickets, opts = {}) {
  if (!Array.isArray(tickets) || !tickets.length) throw new Error("No hay boletos para imprimir.");
  let area = document.getElementById("print-area");
  if (!area) { area = document.createElement("div"); area.id = "print-area"; document.body.append(area); }
  area.innerHTML = tickets.map((t, i) => ticketHtml(t, { ...opts, batchIndex: i + 1, batchCount: tickets.length })).join("");
  paperStyle();
  area.classList.add("tk-measure");
  try {
    await Promise.all([...area.querySelectorAll("img")].map((i) => i.complete ? Promise.resolve() : new Promise((r) => {
      i.addEventListener("load", r, { once: true }); i.addEventListener("error", r, { once: true });
    })));
    if (document.fonts?.ready) await document.fonts.ready;
    const p = PAPER[paperKind];
    if (p.paper) {
      const maxPx = Math.max(...[...area.querySelectorAll(".tk")].map((t) => t.getBoundingClientRect().height));
      paperStyle(Math.max(80, Math.ceil(maxPx * 25.4 / 96 + p.verticalMargin + 5)));
    }
  } finally { area.classList.remove("tk-measure"); }
  document.body.classList.add("is-printing");
  // No quitar el área con un timeout de 400 ms: hay navegadores cuyo diálogo no bloquea.
  await new Promise((resolve, reject) => {
    let timer;
    const done = () => { clearTimeout(timer); window.removeEventListener("afterprint", done); document.body.classList.remove("is-printing"); resolve(); };
    window.addEventListener("afterprint", done, { once: true });
    timer = setTimeout(done, 120000);
    try { window.print(); }
    catch (e) { clearTimeout(timer); window.removeEventListener("afterprint", done); document.body.classList.remove("is-printing"); reject(e); }
  });
}
