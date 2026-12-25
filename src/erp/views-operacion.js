import { cashCommissionPanel } from "./views-comisiones.js";
import { dailyDiagram } from "./daily-diagram.js";
import { discountQuote } from "../shared/discount-inbox.js";
// Gestión de la operación diaria de la boletería (actualizar-2026-12-14-boleteria-operacion.sql):
// ventanillas, cajas por turno, descuentos con autorización, catálogo de coches y diagramación, y venta sin internet.
// La base decide quién puede qué; estas pantallas solo muestran y piden.
import { h, icon, chip, kpi, table, input, drawer, put } from "./kit.js";
import { toast, confirmBox, plainErr } from "../admin/ui.js";
import { sb } from "./api.js";
import { money, todayJ, addDays, fmtDay } from "./model.js";
import { routeName } from "./trips.js";
import { pageHead } from "./views-ops.js";

const TZ = "America/Argentina/Jujuy";
const hm = (ts) => (ts ? new Intl.DateTimeFormat("es-AR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ts)) : "—");
const stamp = (ts) => (ts ? new Intl.DateTimeFormat("es-AR", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ts)) : "—");
const why = (e) => { const m = String(e?.message || e || ""); const x = /^([A-Z_]+):(.*)$/s.exec(m); return x ? x[2].trim() : /PGRST202|does not exist/i.test(m) ? "Falta correr supabase/actualizar-2026-12-14-boleteria-operacion.sql en la base." : plainErr(e); };
async function rpc(fn, args = {}) { const { data, error } = await sb.rpc(fn, args); if (error) throw new Error(error.message); return data; }
const loading = (out) => put(out, h("p", { class: "hint" }, "Cargando…"));
const failed = (out, e) => put(out, h("div", { class: "empty" }, h("strong", {}, why(e))));
const num = (v) => Number(String(v ?? "").replace(/\./g, "").replace(",", ".")) || 0;
const METHOD = { efectivo: "Efectivo", pos: "POS (débito/crédito/QR)", mercadopago: "Mercado Pago", transferencia: "Transferencia", tarjeta: "Tarjeta", otro: "Otro" };

const central = name => String(name||"").trim().toLowerCase()==="san salvador de jujuy";
/* =========================================================== VENTANILLAS */
export function ventanillas(ctx) {
  const out = h("div", { class: "vstack" });
  let wins = [], people = [];
  async function load() {
    loading(out);
    try {
      wins = await rpc("bol_windows_list");
      const [acc, st] = await Promise.all([rpc("acc_overview").catch(() => null), sb.from("staff").select("user_id,name,username,boleteria,role,active")]);
      const map = new Map();
      for (const s of st.data || []) if (s.role !== "guarda") map.set(s.user_id, { id: s.user_id, name: s.name, sub: `${s.username} · vende en ${s.boleteria}${s.active ? "" : " · sin acceso"}` });
      for (const u of acc?.users || []) if (!map.has(u.user_id)) map.set(u.user_id, { id: u.user_id, name: u.name, sub: u.login });
      people = [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
      fill();
    } catch (e) { failed(out, e); }
  }
  const fill = () => put(out,
    table({ label: "Ventanillas", empty: "Todavía no hay ventanillas. Tocá «Crear una ventanilla».", rows: wins, onRow: ctx.can("usuarios.administrar") ? (w) => form(w) : null, cols: [
      { h: "Ventanilla", c: (w) => h("span", {}, h("strong", {}, w.name), h("small", { class: "sub block" }, w.boleteria)) },
      { h: "Qué pasajes vende", c: (w) => (w.sells_all ? chip("Todas las localidades", "ok") : `Los que suben en ${w.boleteria}`) },
      { h: "Quiénes trabajan", c: (w) => (w.users.length ? w.users.map((u) => u.name).join(", ") : "—") },
      { h: "Cajas abiertas", num: true, c: (w) => String(w.open) },
      { h: "Estado", c: (w) => chip(w.active ? "Activa" : "Desactivada", w.active ? "ok" : "off") }] }),
    h("p", { class: "hint" }, "Cada persona trabaja en una ventanilla a la vez (la de su caja abierta) y solo ve lo de esa ventanilla. Quitar a alguien de una ventanilla le corta la operación al instante, aunque tenga la sesión abierta. Cada cambio queda en el registro de Usuarios y permisos."));
  function form(w) {
    const bols = [...new Set([...(ctx.data().content.boleterias || []).map((b) => b.name), ...(ctx.data().content.routes || []).flatMap((r) => [...(r.pre || []), r.from])])];
    const f = { name: input({ label: "Nombre", value: w?.name || "", placeholder: "Por ejemplo: Jujuy · Ventanilla 1", max: 60 }),
      bol: input({ label: "Boletería (donde se cobra)", options: bols.map((b) => [b, b]), value: w?.boleteria || bols[0] }),
      active: input({ label: "Estado", options: [["1", "Activa"], ["0", "Desactivada"]], value: w && !w.active ? "0" : "1" }) };
    const scopeLabel=h("p",{class:"hint"});const updateScope=()=>{scopeLabel.textContent=central(f.bol.get())?"San Salvador de Jujuy: vende desde todas las localidades. Todo se rinde en esta caja.":"Esta ventanilla solo vende desde su propia localidad.";};f.bol.input.addEventListener("change",updateScope);updateScope();
    const assigned = new Set((w?.users || []).map((u) => u.user_id));
    const checks = people.map((p) => h("label", { class: "check" }, h("input", { type: "checkbox", checked: assigned.has(p.id), "data-id": p.id }), h("span", {}, p.name, h("small", { class: "sub block" }, p.sub))));
    const save = h("button", { type: "submit", class: "btn btn--primary" }, "Guardar");
    const fm = h("form", { class: "payform payform--flat", onsubmit: async (e) => {
      e.preventDefault(); save.disabled = true;
      try {
        const saved = await rpc("bol_window_save", { p_id: w?.id || null, p_name: f.name.get(), p_boleteria: f.bol.get(), p_active: f.active.get() === "1", p_sells_all: central(f.bol.get()) });
        for (const c of fm.querySelectorAll("input[data-id]")) {
          const on = c.checked, was = assigned.has(c.dataset.id);
          if (on !== was) await rpc("bol_window_assign", { p_window: saved.id, p_user: c.dataset.id, p_on: on });
        }
        dr.close(); toast("Ventanilla guardada.", "ok"); load();
      } catch (x) { toast(why(x), "err", 8000); save.disabled = false; }
    } }, f.name.el, f.bol.el, f.active.el, scopeLabel,
      h("small", { class: "hint" }, "«Todas las localidades»: vende pasajes que suben en cualquier parada. La venta y el cobro quedan en esta ventanilla y su caja."),
      h("p", { class: "lbl" }, "Quiénes pueden trabajar acá"), ...(checks.length ? checks : [h("p", { class: "hint" }, "Primero creá los usuarios en Vendedores y guardas o en Usuarios y permisos.")]),
      h("div", { class: "payform__act" }, save));
    const dr = drawer({ title: w ? w.name : "Crear una ventanilla", sub: "Puesto de venta de una boletería", body: fm });
  }
  load();
  return h("div", { class: "page" }, pageHead("Ventanillas", "Puestos de venta de cada boletería y quiénes pueden trabajar en cada uno.",
    ctx.can("usuarios.administrar") && h("button", { type: "button", class: "btn btn--primary", onclick: () => form(null) }, icon("plus", 18), "Crear una ventanilla")), out);
}

/* =========================================================== CAJAS */
const CJ = { from: "", to: "", user: "", win: "" };
export function cajas(ctx) {
  const today = todayJ(); if (!CJ.from) { CJ.from = addDays(today, -7); CJ.to = today; }
  const out = h("div", { class: "vstack" });
  const f = { from: input({ label: "Desde", type: "date", value: CJ.from, maxv: today }), to: input({ label: "Hasta", type: "date", value: CJ.to, maxv: today }),
    user: input({ label: "Persona", options: [["", "Todas"]] }), win: input({ label: "Ventanilla", options: [["", "Todas"]] }) };
  const filters = h("form", { class: "filters", onsubmit: (e) => { e.preventDefault(); CJ.from = f.from.get(); CJ.to = f.to.get(); CJ.user = f.user.get(); CJ.win = f.win.get(); load(); } },
    f.from.el, f.to.el, f.user.el, f.win.el, h("button", { type: "submit", class: "btn" }, "Ver"));
  async function load() {
    loading(out);
    try {
      const [list, wins] = await Promise.all([rpc("bol_cash_list", { p_from: CJ.from, p_to: CJ.to, p_user: CJ.user || null, p_window: CJ.win || null }), rpc("bol_windows_list")]);
      if (f.win.input.options.length === 1) f.win.input.append(...wins.map((w) => h("option", { value: w.id, selected: CJ.win === w.id }, w.name)));
      if (f.user.input.options.length === 1) { const seen = new Map(); for (const c of list) seen.set(c.user_id, c.user); f.user.input.append(...[...seen].map(([id, n]) => h("option", { value: id, selected: CJ.user === id }, n))); }
      const open = list.filter((c) => c.open), diff = list.filter((c) => !c.open).reduce((a, c) => a + Number(c.difference || 0), 0);
      put(out, h("div", { class: "kpis kpis--sm" }, kpi({ label: "Cajas abiertas", value: String(open.length) }), kpi({ label: "Cajas en el período", value: String(list.length) }),
          kpi({ label: "Diferencias al cerrar", value: money(diff), tone: diff < 0 ? "bad" : "" })),
        table({ label: "Cajas", empty: "No hay cajas en ese período.", rows: list, onRow: (c) => detail(c.id), cols: [
          { h: "Persona", c: (c) => h("span", {}, h("strong", {}, c.user), h("small", { class: "sub block" }, c.window)) },
          { h: "Abrió", c: (c) => stamp(c.opened_at) }, { h: "Cerró", c: (c) => (c.open ? chip("Abierta", "ok") : stamp(c.closed_at)) },
          { h: "Boletos", num: true, c: (c) => String(c.totals?.tickets ?? 0) },
          { h: "Efectivo esperado", num: true, c: (c) => money(c.open ? c.totals?.expected_cash : c.expected_cash) },
          { h: "Contado", num: true, c: (c) => (c.open ? "—" : money(c.counted_cash)) },
          { h: "Diferencia", num: true, c: (c) => (c.open ? "—" : h("b", { class: Number(c.difference) < 0 ? "neg" : "" }, money(c.difference))) }] }));
    } catch (e) { failed(out, e); }
  }
  async function detail(id) {
    let c; try { c = await rpc("bol_cash_detail", { p_session: id }); } catch (e) { toast(why(e), "err"); return; }
    const t = c.totals || {};
    drawer({ title: `Caja de ${c.user}`, sub: `${c.window} · ${stamp(c.opened_at)}${c.open ? " · abierta" : " → " + stamp(c.closed_at)}`, body: h("div", { class: "vstack" },
      h("div", { class: "kpis kpis--sm" }, kpi({ label: "Fondo inicial", value: money(c.opening_float) }), kpi({ label: "Efectivo esperado", value: money(c.open ? t.expected_cash : c.expected_cash) }),
        kpi({ label: "Contado", value: c.open ? "—" : money(c.counted_cash), sub: c.open ? "" : "diferencia " + money(c.difference) }), kpi({ label: "Descuentos", value: money(t.discounts?.amount || 0), sub: `${t.discounts?.count || 0} venta(s)` })),
      c.close_note ? h("p", { class: "hint" }, "Nota del cierre: " + c.close_note) : null,
      table({ label: "Por medio de pago", rows: Object.entries(t.by_method || {}), cols: [{ h: "Medio", c: ([m]) => METHOD[m] || m }, { h: "Cobros", num: true, c: ([, v]) => money(v.cobros) }, { h: "Devoluciones", num: true, c: ([, v]) => money(v.devoluciones) }, { h: "Neto", num: true, c: ([, v]) => h("b", {}, money(v.neto)) }] }),
      cashCommissionPanel(c.commission),
      h("p", { class: "lbl" }, "Movimientos"),
      table({ label: "Movimientos", empty: "Sin movimientos.", rows: c.payments, cols: [{ h: "Hora", c: (p) => hm(p.at) }, { h: "Venta", c: (p) => p.code }, { h: "Tipo", c: (p) => chip(p.kind === "cobro" ? "Cobro" : "Devolución", p.kind === "cobro" ? "ok" : "bad") }, { h: "Medio", c: (p) => METHOD[p.method] || p.method }, { h: "Importe", num: true, c: (p) => money(p.amount) }, { h: "Detalle", c: (p) => p.note }] }),
      h("p", { class: "lbl" }, "Boletos"),
      table({ label: "Boletos", empty: "Sin boletos.", rows: c.tickets, cols: [{ h: "Hora", c: (x) => hm(x.issued_at) }, { h: "Boleto", c: (x) => h("span", { class: "mono" }, x.code) }, { h: "Servicio", c: (x) => `${x.time} · ${x.from} → ${x.to}` }, { h: "Asiento", num: true, c: (x) => x.seat }, { h: "Precio", num: true, c: (x) => money(x.price) }, { h: "Estado", c: (x) => (x.voided ? chip("Anulado", "bad") : x.printed ? chip("Impreso", "ok") : chip("Sin confirmar impresión", "warn")) }] })) });
  }
  load();
  return h("div", { class: "page" }, pageHead("Cajas", "Cada persona abre y cierra su propia caja por turno. Acá se consultan todas, con su historial."), filters, out);
}

/* =========================================================== DESCUENTOS */
const ST = { pendiente: ["Pendiente", "warn"], aprobada: ["Aprobada", "ok"], rechazada: ["Rechazada", "off"], usada: ["Usada", "ok"], vencida: ["Vencida", "off"], revocada: ["Revocada", "bad"], cancelada: ["Cancelada", "off"] };
export function descuentos(ctx) {
  const out = h("div", { class: "vstack" });
  const can = ctx.can("boleteria.descuentos");
  async function load(quiet) {
    if (!quiet) loading(out);
    try {
      const list = await rpc("bol_discount_list", { p_from: addDays(todayJ(), -30), p_to: todayJ() });
      const pend = list.filter((d) => d.status === "pendiente");
      put(out, h("div", { class: "kpis kpis--sm" }, kpi({ label: "Esperando autorización", value: String(pend.length), tone: pend.length ? "warn" : "" }),
          kpi({ label: "Descontado (30 días)", value: money(list.filter((d) => d.applied && !d.applied.reverted_at).reduce((a, d) => a + Number(d.applied.discount_amount), 0)) })),
        table({ label: "Descuentos", empty: "No hay pedidos de descuento.", rows: list, onRow: (d) => detail(d), cols: [
          { h: "Pedido", c: (d) => h("span", {}, h("strong", { class: "mono" }, d.ref), h("small", { class: "sub block" }, stamp(d.created_at))) },
          { h: "Ventanilla", c: (d) => h("span", {}, d.window, h("small", { class: "sub block" }, d.requested_by)) },
          { h: "Venta", c: (d) => h("span", {}, `${d.pax} ${d.pax === 1 ? "pasaje" : "pasajes"} · ${d.from} → ${d.to}${d.requested_price != null ? ` · pide ${discountQuote(d)?.pct.toLocaleString("es-AR")??"—"}% · ${money(d.requested_price)} c/u` : ""}`, h("small", { class: "sub block" }, `${fmtDay(String(d.date).slice(0, 10))} ${d.time} · ${d.reason}`)) },
          { h: "Total", num: true, c: (d) => money(d.original_total) }, { h: "Descuento", num: true, c: (d) => (d.discount_amount != null ? "−" + money(d.discount_amount) : "—") },
          { h: "Estado", c: (d) => chip(...ST[d.status]) }] }),
        h("p", { class: "hint" }, "Al aprobar, a la ventanilla le llega el aviso en su pantalla y cobra: no hay códigos para pasar. La autorización sirve una sola vez, en esa caja y para esos asientos, y vence. Si la revocás, deja de servir."));
    } catch (e) { failed(out, e); }
  }
  function detail(d) {
    // por defecto se aprueba el precio por pasaje que pidió la ventanilla; el administrador lo puede cambiar
    const kind = input({ label: "Tipo", value: "precio", options: [["precio", "Precio por pasaje"], ["porcentaje", "Porcentaje"], ["monto", "Monto fijo (total de la venta)"]] });
    const val = input({ label: "Valor", inputmode: "decimal", value: d.requested_price != null ? String(Number(d.requested_price)).replace(".", ",") : "", placeholder: "Ej.: 18000 ($ por pasaje), 10 (%) o 5000 ($)" });
    const mins = input({ label: "Vigencia de la autorización (minutos)", type: "number", value: "60", min: "5", step: "5" });
    const note = input({ label: "Nota (opcional)", max: 300 });
    const act = async (fn, args, msg) => { try { const r = await rpc(fn, args); dr.close(); toast(msg, "ok", 8000); load(); } catch (e) { toast(why(e), "err", 8000); } };
    const body = h("div", { class: "vstack" },
      h("p", {}, h("strong", {}, `${d.pax} pasajes · ${d.from} → ${d.to}`), ` · ${fmtDay(String(d.date).slice(0, 10))} ${d.time} · asientos ${d.seats.join(", ")}`),
      h("p", {}, `Pidió ${d.requested_by} (${d.window}) · motivo: ${d.reason} · tarifa ${money(d.fare)} × ${d.pax} = ${money(d.original_total)}`),
      d.requested_price != null ? h("p", {}, h("strong", {}, `Pide ${discountQuote(d)?.pct.toLocaleString("es-AR")??"—"}% de descuento: cobrar ${money(d.requested_price)} por pasaje, ${money(d.requested_total)} en total (−${money(d.original_total - d.requested_total)})`)) : null,
      d.decided_by ? h("p", { class: "hint" }, `${ST[d.status][0]} por ${d.decided_by} ${stamp(d.decided_at)}${d.decision_note ? " · " + d.decision_note : ""}`) : null,
      d.applied ? h("p", {}, `Aplicado por ${d.applied.applied_by} en la venta ${d.sale}: ${money(d.applied.original_total)} − ${money(d.applied.discount_amount)} = ${money(d.applied.final_total)}${d.applied.reverted_at ? ` · revertido ${stamp(d.applied.reverted_at)} por ${d.applied.reverted_by}: ${d.applied.revert_reason}` : ""}`) : null,
      d.status === "pendiente" && can ? h("div", { class: "vstack" }, h("p", { class: "lbl" }, "Autorizar"), h("div", { class: "grid2" }, kind.el, val.el), h("div", { class: "grid2" }, mins.el, note.el)) : null,
      h("p", { class: "lbl" }, "Historial"),
      table({ label: "Historial", rows: d.events || [], cols: [{ h: "Cuándo", c: (e) => stamp(e.at) }, { h: "Qué", c: (e) => e.action.replace("_", " ") }, { h: "Quién", c: (e) => e.by || "—" }, { h: "Detalle", c: (e) => [e.detail?.requested_price != null && e.action === "solicitud" ? `pide ${money(e.detail.requested_price)} c/u` : "", e.action === "aprobacion" && e.detail?.final_total != null ? `cobra ${money(e.detail.final_total)}` : "", e.detail?.reason || e.detail?.note || (e.detail?.sale ? "venta " + e.detail.sale : "")].filter(Boolean).join(" · ") }] }));
    const foot = [];
    if (can && d.status === "pendiente") foot.push(h("button", { type: "button", class: "btn btn--ghost", onclick: () => act("bol_discount_decide", { p_id: d.id, p_approve: false, p_note: note.get() }, "Pedido rechazado.") }, "Rechazar"),
      h("button", { type: "button", class: "btn btn--primary", onclick: () => act("bol_discount_decide", { p_id: d.id, p_approve: true, p_kind: kind.get(), p_value: num(val.get()), p_note: note.get(), p_minutes: Math.round(+mins.get()) || 60 }, `Descuento aprobado: a ${d.window} le llega el aviso y ya puede cobrar.`) }, "Aprobar"));
    if (can && d.status === "aprobada") foot.push(h("button", { type: "button", class: "btn btn--ghost", onclick: () => act("bol_discount_revoke", { p_id: d.id, p_note: "revocado desde Gestión" }, "Autorización revocada.") }, "Revocar"));
    const dr = drawer({ title: `Descuento ${d.ref}`, sub: ST[d.status][0], body, foot });
  }
  load();
  const t = setInterval(() => { if (!document.querySelector(".drawer, .modal")) load(true); }, 20000);
  ctx.cleanup(() => clearInterval(t));
  return h("div", { class: "page" }, pageHead("Descuentos", "Las ventanillas piden descuentos para los pasajes que quieran (hasta un coche entero) y al precio que quieran; un administrador los aprueba acá y a la ventanilla le llega el aviso para cobrar."), out);
}

/* =========================================================== COCHES Y DIAGRAMACIÓN */
// Editor de mapa: por piso, una fila por línea; asientos separados por espacios y "_" para el pasillo o un hueco.
// La posición sale de la grilla (borde = ventanilla, junto al pasillo = pasillo) y se puede corregir con V o P pegada: "1V 2P _ 3P 4V".
export const gridToLayout = (floors) => ({ floors: floors.map(({ name, text }) => ({ name: name.trim(), rows: text.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
  const cells = line.split(/\s+/);
  return cells.map((c, i) => {
    if (c === "_" || c === "-") return null;
    const m = /^([A-Za-z0-9-]+?)([VP])?$/i.exec(c); const s = m ? m[1] : c;
    const pos = m?.[2] ? (m[2].toUpperCase() === "V" ? "ventanilla" : "pasillo") : i === 0 || i === cells.length - 1 ? "ventanilla" : "pasillo";
    return { s, pos };
  });
}) })) });
const layoutToGrid = (layout) => (layout?.floors || []).map((f) => ({ name: f.name || "", text: (f.rows || []).map((r) => r.map((x) => (x ? x.s + (x.pos === "ventanilla" ? "V" : "P") : "_")).join(" ")).join("\n") }));

export function coches(ctx) {
  const out = h("div", { class: "vstack" }), asg = h("div", { class: "vstack" });
  const canC = ctx.can("servicios.coches"), canD = ctx.can("servicios.diagrama");
  let list = [], day = addDays(todayJ(), 1), daily = null, loadSeq=0;
  // No redibujar y perder lo que el diagramador está completando en la grilla.
  ctx.viewUpdate=()=>{};
  async function load() {
    loading(out);
    try { list = await rpc("coach_list"); fill(); } catch (e) { failed(out, e); }
    loadAsg();
  }
  const fill = () => put(out, table({ label: "Coches", empty: "Todavía no hay coches cargados. Cargalos con la planilla de coches de la empresa.", rows: list, onRow: canC ? (c) => form(c) : null, cols: [
    { h: "Coche", c: (c) => h("strong", {}, c.number) }, { h: "Pisos", num: true, c: (c) => String(c.floors) }, { h: "Asientos", num: true, c: (c) => String(c.capacity) },
    { h: "Mapa", c: (c) => (c.validated ? chip(c.validated_by ? `Validado por ${c.validated_by}` : "Validado con la planilla", "ok") : chip("Sin validar: no se vende con este coche", "warn")) },
    { h: "Estado", c: (c) => chip(c.active?"En servicio":"Fuera de servicio",c.active?"ok":"bad") }, { h: "Fuente", c: (c) => c.source }, { h: "Salidas próximas", num: true, c: (c) => String(c.future) }] }));
  function form(c) {
    const grids = c ? layoutToGrid(c.layout) : [{ name: "", text: "" }];
    const initialGrid=JSON.stringify(grids);
    const f = { number: input({ label: "Número de coche", value: c?.number || "", max: 20 }), floors: input({ label: "Pisos", options: [["1", "Un piso"], ["2", "Dos pisos"]], value: String(c?.floors || 1) }),
      active: input({label:"Estado operativo",options:[["1","En servicio"],["0","Fuera de servicio"]],value:c&&!c.active?"0":"1"}),
      source: input({ label: "De dónde sale el mapa", value: c?.source || "", placeholder: "Planilla de coches de la empresa, fecha", max: 200 }), note: input({ label: "Nota o motivo del estado", value: c?.note || "", max: 300 }) };
    if(c)f.number.input.disabled=true;
    const preview=h("div",{class:"coach-preview"});
    function drawPreview(){const layout=gridToLayout(grids),seats=layout.floors.flatMap(f=>f.rows.flat().filter(Boolean));const dup=seats.length-new Set(seats.map(x=>x.s)).size;put(preview,h("h3",{},"Vista previa del plano · "+seats.length+" plazas"),dup?h("p",{class:"warn"},"Hay "+dup+" números de asiento repetidos. Corregilos antes de validar."):null,...layout.floors.map((fl,i)=>h("div",{class:"coach-floor"},h("strong",{},fl.name||"Piso "+(i+1)),...fl.rows.map(row=>h("div",{class:"coach-preview-row"},...row.map(x=>x?h("span",{class:"coach-preview-seat",title:x.pos},x.s,h("small",{},x.pos==="ventanilla"?"V":"P")):h("span",{class:"coach-preview-gap"})))))));}
    const floorEls = h("div", { class: "vstack" });
    const fillFloors = () => {
      const n = +f.floors.get(); while (grids.length < n) grids.push({ name: "", text: "" }); grids.length = n;
      floorEls.replaceChildren(...grids.map((g, i) => {
        const nm = input({ label: n > 1 ? `Nombre del piso ${i + 1}` : "Nombre del piso (opcional)", value: g.name, placeholder: n > 1 ? (i ? "Planta alta" : "Planta baja") : "" });
        const tx = h("textarea", { rows: 8, class: "mono", placeholder: "1 2 _ 3 4\n5 6 _ 7 8", spellcheck: "false" }, g.text);
        nm.input.addEventListener("input", () => { g.name = nm.get();drawPreview(); }); tx.addEventListener("input", () => { g.text = tx.value;drawPreview(); });
        return h("div", {}, nm.el, h("label", { class: "field" }, h("span", {}, "Filas (de adelante hacia atrás). «_» = pasillo. V o P pegada corrige la posición."), tx));
      }));drawPreview();
    };
    f.floors.input.addEventListener("change", fillFloors); fillFloors();
    const save = h("button", { type: "submit", class: "btn btn--primary" }, "Guardar coche");
    const fm = h("form", { class: "payform payform--flat", onsubmit: async (e) => {
      e.preventDefault(); if(save.disabled)return;
      const active=f.active.get()==="1";
      if(!active&&f.note.get().trim().length<3){f.note.error("Indicá el motivo de baja o mantenimiento.");return;}
      if(c?.active&&!active&&Number(c.future)>0&&!(await confirmBox(`El coche ${c.number} tiene ${c.future} salidas próximas. Quedará fuera de servicio y deben reasignarse; no se borrarán las ventas ni se liberarán asientos.`,"Marcar fuera de servicio","Volver",{focusCancel:true})))return;
      save.disabled = true;
      try { await rpc("coach_save", { p_number: f.number.get(), p_floors: +f.floors.get(), p_layout: c&&JSON.stringify(grids)===initialGrid?c.layout:gridToLayout(grids), p_source: f.source.get(), p_note: f.note.get(), p_active: active }); dr.close(); toast(active?"Coche guardado. Si cambió el plano, validalo antes de usarlo.":"Coche marcado fuera de servicio. Revisá las próximas asignaciones.", "ok", 6000); load(); }
      catch (x) { toast(why(x), "err", 8000); save.disabled = false; }
    } }, h("div", { class: "grid2" }, f.number.el, f.floors.el), f.active.el, floorEls, preview, f.source.el, f.note.el, h("div", { class: "payform__act" }, save));
    const foot = c ? [h("button", { type: "button", class: "btn btn--ghost", onclick: async () => {
      try { await rpc("coach_validate", { p_number: c.number, p_on: !c.validated }); dr.close(); toast(c.validated ? "Se quitó la validación." : "Mapa validado. Puede asignarse cuando esté en servicio.", "ok"); load(); } catch (x) { toast(why(x), "err", 8000); }
    } }, c.validated ? "Quitar validación" : "Validar el mapa (lo revisé contra la planilla)")] : null;
    const dr = drawer({ title: c ? `Coche ${c.number}` : "Cargar un coche", sub: "Mapa real de asientos", body: fm, foot });
  }
  async function loadAsg() {
    const request=++loadSeq, d = ctx.data(), targetDay=day;
    const dateIn = input({ label: "Fecha de las salidas", type: "date", value: day });
    const changeDay=async next=>{
      if(daily?.isWorking()){dateIn.set(day);toast("Esperá que termine la publicación.","err");return;} if(!next){dateIn.set(day);return;}
      if(daily?.hasDraft() && !(await confirmBox("Hay cambios del diagrama sin publicar. ¿Descartarlos y cambiar fecha?","Cambiar fecha","Volver",{focusCancel:true}))){dateIn.set(day);return;}
      day=next;daily=null;loadAsg();
    };
    dateIn.input.addEventListener("change",()=>changeDay(dateIn.get()));
    const dateControls=h("div",{class:"diagram-toolbar"},dateIn.el,h("button",{type:"button",class:"btn btn--ghost btn--sm",onclick:()=>changeDay(todayJ())},"Hoy"),h("button",{type:"button",class:"btn btn--ghost btn--sm",onclick:()=>changeDay(addDays(todayJ(),1))},"Mañana"));
    put(asg, dateControls, h("p", { class: "hint" }, "Cargando…"));
    let cur = [];
    try { cur = await rpc("trip_assignments_list", { p_from: targetDay, p_to: targetDay, p_all: false }); } catch (e) { if(request===loadSeq)put(asg, dateControls, h("p", { class: "hint" }, why(e))); return; }
    if(request!==loadSeq||targetDay!==day)return;
    daily=dailyDiagram({routes:d.content.routes||[],day:targetDay,coaches:list,current:cur,rpc,can:canD,why,directOnly:!!d.content.booking?.directOnly,onSaved:all=>{if(all)loadAsg();}});
    const rows = (d.content.routes || []).flatMap((r) => (r.times || []).filter((t) => !(r.retired || []).includes(t)).map((t) => ({ r, t, a: cur.find((x) => x.route === r.id && x.time === t) })));
    put(asg, dateControls,daily.el, h("details",{},h("summary",{},"Detalle de asignaciones y conflictos"), table({ label: "Diagramación", rows, onRow: canD ? (x) => assign(x) : null, cols: [
      { h: "Salida", c: (x) => h("span", {}, h("strong", {}, x.t), h("small", { class: "sub block" }, routeName(d.content, x.r.id))) },
      { h: "Coche", c: (x) => (x.a ? (x.a.coach_ok ? chip(`Coche ${x.a.coach}`, "ok") : chip(x.a.coach ? `Coche ${x.a.coach}: mapa sin validar` : "Falta el coche", "warn")) : chip("Sin asignar", "off")) },
      { h: "Chofer · guarda", c: (x) => (x.a ? [x.a.driver, x.a.guard].filter(Boolean).join(" · ") || "—" : "—") },
      { h: "Conflictos", c: (x) => (x.a?.conflicts_open ? chip(`${x.a.conflicts.length} para resolver`, "bad") : "—") }] })));
  }
  function assign(x) {
    if(daily?.hasDraft()||daily?.isWorking()){toast("Hay cambios pendientes en el diagrama diario. Terminá o descartá ese borrador antes de editar el detalle.","err",8000);return;}
    const editDay = day;
    const coach = input({ label: "Número de coche", value: x.a?.coach || "", list: "coach-list", hint: "Elegí un interno activo con mapa validado. No se quitarán plazas ocupadas." });
    const dl = h("datalist", { id: "coach-list" }, ...list.map((c) => h("option", { value: c.number }, `${c.capacity} asientos${c.validated ? "" : " (sin validar)"}`)));
    const driver = input({ label: "Chofer (nombre y apellido)", value: x.a?.driver || "", max: 80 }), guard = input({ label: "Guarda (nombre y apellido)", value: x.a?.guard || "", max: 80 });
    const msg = input({ label: "Mensaje del diagramador (pegalo tal cual)", long: true, rows: 3, value: x.a?.message || "", max: 2000 });
    const conflicts = x.a?.conflicts_open ? h("div", { class: "warn" }, `Conflictos abiertos: asientos ${x.a.conflicts.map((c) => c.seat).join(", ")}. Reubicá a esos pasajeros o bloqueos y anotá cómo se resolvió.`) : null;
    const res = input({ label: "Cómo se resolvió", max: 300 });
    let saving=false,stale=false;
    const refresh=h("button",{type:"button",class:"btn btn--ghost",hidden:true,onclick:async()=>{
      if(saving)return;
      if(await confirmBox("¿Descartar sólo esta edición y ver la asignación vigente?","Actualizar versión","Volver",{focusCancel:true})){dr.close();loadAsg();}
    }},"Actualizar versión");
    const saveButton=h("button",{type:"button",class:"btn btn--primary",onclick:()=>send()},"Guardar la asignación");
    const send = async () => {
      if(saving||stale)return;
      saving=true;saveButton.disabled=true;
      try {
        const r = await rpc("trip_assign_checked", { p_route: x.r.id, p_date: editDay, p_time: x.t, p_coach: coach.get(), p_driver: driver.get(), p_guard: guard.get(), p_message: msg.get(), p_expected:x.a?.id||null });
        if(!r?.assignment?.coach_ok||r.assignment.conflicts_open)throw Error("No se pudo confirmar la asignación.");
        dr.close(); toast("Asignación guardada.", "ok", 6000); loadAsg();
      } catch (e) {
        if(/^VERSION:/.test(String(e?.message||e))){stale=true;refresh.hidden=false;}
        toast(why(e), "err", 8000);
      }
      finally { saving=false;saveButton.disabled=stale; }
    };
    const body = h("div", { class: "vstack" }, h("p", {}, h("strong", {}, `${routeName(ctx.data().content, x.r.id)} · ${fmtDay(day)} · ${x.t}`)), conflicts, coach.el, dl, h("div", { class: "grid2" }, driver.el, guard.el), msg.el,
      x.a?.conflicts_open ? res.el : null, x.a ? h("p", { class: "hint" }, `Última carga: ${x.a.loaded_by}, ${stamp(x.a.loaded_at)}.`) : null);
    const foot = [x.a?.conflicts_open ? h("button", { type: "button", class: "btn btn--ghost", onclick: async () => { try { await rpc("trip_assign_resolve", { p_id: x.a.id, p_note: res.get() }); dr.close(); toast("Conflicto resuelto.", "ok"); loadAsg(); } catch (e) { toast(why(e), "err"); } } }, "Marcar resuelto") : null,
      refresh,saveButton];
    const dr = drawer({ title: "Asignar coche a la salida", sub: "Lo que informó el diagramador", body, foot });
  }
  load();
  return h("div", { class: "page" }, pageHead("Coches y diagramación", "Catálogo de coches con su mapa real y qué coche hace cada salida. Sin coche validado no se inventan asientos.",
    canC && h("button", { type: "button", class: "btn btn--primary", onclick: () => form(null) }, icon("plus", 18), "Cargar un coche")), asg, h("h2", { class: "h2" }, "Catálogo de coches"), out);
}

/* =========================================================== SIN INTERNET */
export function contingencia(ctx) {
  const out = h("div", { class: "vstack" });
  const can = ctx.can("boleteria.contingencia");
  async function load() {
    loading(out);
    let o; try { o = await rpc("bol_offline_overview"); } catch (e) { failed(out, e); return; }
    put(out,
      o.enabled ? null : h("p", { class: "warn" }, "La venta sin internet está APAGADA (booking.offlineEnabled). Se prende recién cuando se apruebe la prueba con una PC real: corte, reinicio, sincronización y que no duplique."),
      h("p", { class: "lbl" }, "Equipos registrados"),
      table({ label: "Equipos", empty: "Ningún equipo se registró todavía (se registran desde la boletería → Equipo).", rows: o.devices, cols: [
        { h: "Equipo", c: (d) => h("strong", {}, d.name) }, { h: "Ventanilla", c: (d) => d.window }, { h: "Registró", c: (d) => d.registered_by_name }, { h: "Visto", c: (d) => stamp(d.last_seen_at) }] }),
      h("p", { class: "lbl" }, "Cupos apartados"),
      table({ label: "Cupos", empty: "No hay cupos para venta sin internet.", rows: o.quotas, onRow: can ? (q) => quota(q, o) : null, cols: [
        { h: "Salida", c: (q) => h("span", {}, h("strong", {}, `${fmtDay(String(q.trip_date).slice(0, 10))} · ${q.trip_time}`), h("small", { class: "sub block" }, routeName(ctx.data().content, q.route_id))) },
        { h: "Equipo", c: (q) => o.devices.find((d) => d.id === q.device_id)?.name || "—" },
        { h: "Asientos", c: (q) => q.seats.join(", ") }, { h: "Vendidos", num: true, c: (q) => String(q.sold) }, { h: "En revisión", num: true, c: (q) => String(q.review) },
        { h: "Estado", c: (q) => chip(q.status === "activo" ? "Apartado" : q.status === "conciliado" ? "Conciliado" : "Resuelto", q.status === "activo" ? "warn" : "ok") }] }),
      o.review.length ? h("div", { class: "vstack" }, h("p", { class: "lbl" }, "Ventas para revisar"), table({ label: "Revisión", rows: o.review, cols: [
        { h: "Boleto local", c: (s) => h("span", { class: "mono" }, s.local_ref) }, { h: "Asiento", c: (s) => s.seat }, { h: "Vendió", c: (s) => s.seller_name }, { h: "Cobró", num: true, c: (s) => money(s.price) }, { h: "Por qué", c: (s) => s.reason },
        { h: "", c: (s) => can && h("button", { type: "button", class: "btn btn--ghost btn--sm", onclick: async () => { const inp = h("input", { "aria-label": "Cómo se resolvió" }); if (!(await confirmBox(h("div", {}, h("h3", {}, `Resolver ${s.local_ref}`), h("label", { class: "field" }, h("span", {}, "Cómo se resolvió"), inp)), "Guardar", "Volver"))) return; const note = inp.value; try { await rpc("bol_offline_review_close", { p_sale: s.id, p_note: note }); load(); } catch (e) { toast(why(e), "err"); } } }, "Resolver") }] })) : null);
  }
  function quota(q, o) {
    if (q.status !== "activo") return;
    const note = input({ label: "Qué pasó con el equipo", long: true, max: 300 });
    const dr = drawer({ title: "Cupo sin conciliar", sub: `${q.trip_time} · ${o.devices.find((d) => d.id === q.device_id)?.name || ""}`, body: h("div", { class: "vstack" },
      h("p", {}, `Asientos ${q.seats.join(", ")} · libres ${q.free.join(", ") || "ninguno"} · vendidos ${q.sold} · en revisión ${q.review}.`),
      h("p", { class: "hint" }, "Lo normal es que el equipo vuelva, suba sus ventas y concilie el cupo. Si el equipo no vuelve, un responsable lo resuelve acá: los asientos que siguen apartados vuelven a la venta."), note.el),
      foot: [h("button", { type: "button", class: "btn btn--primary", onclick: async () => { try { await rpc("bol_offline_resolve", { p_quota: q.id, p_note: note.get() }); dr.close(); toast("Cupo resuelto.", "ok"); load(); } catch (e) { toast(why(e), "err", 8000); } } }, "Resolver y liberar")] });
  }
  function assign() {
    const d = ctx.data();
    rpc("bol_offline_overview").then((o) => {
      const f = { dev: input({ label: "Equipo", options: o.devices.filter((x) => x.active).map((x) => [x.id, `${x.name} · ${x.window}`]) }),
        route: input({ label: "Servicio", options: d.content.routes.map((r) => [r.id, routeName(d.content, r.id)]) }),
        date: input({ label: "Fecha", type: "date", value: todayJ() }), time: input({ label: "Horario", options: [] }),
        n: input({ label: "Cantidad de asientos", type: "number", value: "4", min: "1", step: "1" }), seats: input({ label: "Asientos puntuales (opcional)", placeholder: "Ej.: 41, 42" }) };
      const times = () => { const r = d.content.routes.find((x) => x.id === f.route.get()); f.time.input.replaceChildren(...(r?.times || []).map((t) => h("option", { value: t }, t))); };
      f.route.input.addEventListener("change", times); times();
      const save = h("button", { type: "button", class: "btn btn--primary", onclick: async () => {
        const list = f.seats.get().split(/[\s,;]+/).filter(Boolean);
        try { const q = await rpc("bol_offline_assign", { p_device: f.dev.get(), p_route: f.route.get(), p_date: f.date.get(), p_time: f.time.get(), p_seats: list.length ? list : null, p_count: list.length || Math.round(+f.n.get()), p_note: "" }); dr.close(); toast(`Apartados ${q.seats.join(", ")}. El equipo tiene que tocar «Preparar para cortes de internet».`, "ok", 8000); load(); }
        catch (e) { toast(why(e), "err", 8000); }
      } }, "Apartar para ese equipo");
      const dr = drawer({ title: "Apartar asientos para un corte", sub: "Exclusivos de un equipo; no vencen solos", body: h("div", { class: "vstack" }, f.dev.el, f.route.el, h("div", { class: "grid2" }, f.date.el, f.time.el), h("div", { class: "grid2" }, f.n.el, f.seats.el)), foot: [save] });
    }).catch((e) => toast(why(e), "err"));
  }
  load();
  return h("div", { class: "page" }, pageHead("Venta sin internet", "Equipos de las ventanillas, asientos apartados para un corte de internet y lo que hay que conciliar.",
    can && h("button", { type: "button", class: "btn btn--primary", onclick: assign }, icon("plus", 18), "Apartar asientos")), out);
}

