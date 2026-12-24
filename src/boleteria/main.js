import { defaultDepartureFilters, boardTime, destinationFor, departureFree, filterDepartures } from "./departure-filter.js";
// Boletería: venta en el mostrador, por ventanilla y con caja por turno.
// Salidas del día a la izquierda; a la derecha el coche (mapa real si la salida tiene coche asignado), el pasajero y el cobro.
// Todo lo que valida plata, asientos, permisos y descuentos lo hace la base; acá solo se arma el pedido.
// La venta se guarda y se cobra ANTES de imprimir: imprimir es otro paso, que se puede repetir desde el historial.
import { createClient } from "@supabase/supabase-js";
import { SUPABASE } from "../scripts/config.js";
import { mergeContent } from "../scripts/data.js";
import { DEFAULT_CONTENT } from "../content/defaults.js";
import { h, icon, toast, confirmBox } from "../admin/ui.js";
import { departures, boardingPlaces, samePlace, saleTimeClosed, freeIn, fareOf, ticketTimes, money, short, docPretty, placeOf, mapSeats, mapFloors, seatPos, seatState, freeInMap } from "./model.js";
import { printTickets, qrSvg, setPaper } from "./ticket.js";
import { printCashReport } from "./cash-report.js";
import { commissionMoney, commissionRuleLabel, commissionTicketLabel, commissionDetail } from "../shared/commission-model.js";
import { createDiscountInbox, discountQuote, moneyExact } from "../shared/discount-inbox.js";
import * as off from "./offline.js";
import { blockReasonField } from "./block-reason.js";

const STAFF_DOMAIN = "boleteria.panamericano.app";
const TZ = "America/Argentina/Jujuy";
const POLL_MS = 15000;
const app = document.getElementById("app");
const sb = SUPABASE.url && SUPABASE.anonKey ? createClient(SUPABASE.url, SUPABASE.anonKey, { auth: { persistSession: true, autoRefreshToken: true, storageKey: "pm-boleteria-auth" } }) : null;

const todayJ = () => new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(new Date());
const nowMin = () => { const [hh, mm] = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date()).split(":").map(Number); return hh * 60 + mm; };
const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dayLabel = (iso) => (iso === todayJ() ? "Hoy" : iso === addDays(todayJ(), 1) ? "Mañana" : iso === addDays(todayJ(), -1) ? "Ayer" : new Intl.DateTimeFormat("es-AR", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(iso + "T12:00:00Z")));
const dm = (iso) => new Intl.DateTimeFormat("es-AR", { timeZone: "UTC", day: "2-digit", month: "2-digit" }).format(new Date(String(iso).slice(0, 10) + "T12:00:00Z"));
const hm = (ts) => new Intl.DateTimeFormat("es-AR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ts));
const setText = (n, t) => { if (n.textContent !== t) n.textContent = t; };
const num = (v) => Number(String(v ?? "").replace(/\./g, "").replace(",", ".")) || 0;

// errores de la base: "CODIGO:mensaje para la persona"
function why(e) {
  const m = String(e?.message || e || "");
  const x = /^([A-Z_]+):(.*)$/s.exec(m);
  if (x) return x[1] === "SEAT_TAKEN" ? `El asiento ${x[2]} se acaba de vender, reservar o bloquear en otro lado. Elegí otro.` : x[2].trim();
  if (isNet(e)) return "No hay conexión. Revisá internet y probá de nuevo.";
  if (/permission denied|PGRST202|does not exist/i.test(m)) return "Falta activar esta parte en la base (supabase/actualizar-2026-12-14-boleteria-operacion.sql).";
  return "No se pudo completar. Probá de nuevo.";
}
const isNet = (e) => /fetch|network|Failed|abort|Load failed|NetworkError/i.test(String(e?.message || e || ""));
async function rpc(fn, args = {}) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}
async function api(path, init = {}) {
  try { const r = await fetch(path, init); let json = null; try { json = await r.json(); } catch { /* sin cuerpo */ } return { ok: r.ok, status: r.status, json }; }
  catch { return { ok: false, status: 0, json: null }; }
}

// ---------------------------------------------------------------- equipo (configuración de esta PC)
const LS = { get: (k, d = null) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } } };
const EQ = Object.assign({ paper: "80", cashPaper: "a4-horizontal", autoPrint: true, name: "" }, LS.get("pm-bol-equipo", {}));
const saveEq = () => { LS.set("pm-bol-equipo", EQ); setPaper(EQ.paper); };
const DEVICE = (() => { let id = LS.get("pm-bol-device"); if (!id) { id = crypto.randomUUID(); LS.set("pm-bol-device", id); } return id; })();
const DEV_SHORT = DEVICE.replace(/-/g, "").slice(0, 4).toUpperCase();
setPaper(EQ.paper);

// ---------------------------------------------------------------- estado
const S = { me: null, content: null, contentStamp: null, cfg: {}, date: todayJ(), deps: [], info: new Map(), sel: null, tab: "vender", mp: false, directDiscount: false, counterPayments: false, loading: false, caja: null, discounts: [], offline: false, pkg: null, board: "", filters: defaultDepartureFilters() };
let draft = null;
let pendingWindow = null, pollTimer = null, adminInbox = null;
function adminDiscountControl(){adminInbox?.stop();adminInbox=null;if(!S.me?.admin)return null;adminInbox=createDiscountInbox({rpc,errorText:why,onDecision:()=>loadDiscounts()});return adminInbox.button;}
function resetWindowDraft() {
  ++depRequest; clearTimeout(discTimer); clearInterval(pollTimer);
  S.board = ""; S.filters=defaultDepartureFilters(); S.sel = null; draft = null; S.deps = []; S.info = new Map(); S.discounts = []; S.tab = "vender"; S.loading = false;
}
const newDraft = (dep) => ({ key: dep.key, to: dep.dests.at(-1).idx, n: 0, seats: [], manual: true, people: [], price: "", method: "efectivo", received: "", ref: "", payConfirmedFor: null, mode: "vender", blockSel: [], releaseSel: [], reason: "", discount: null, discInput: {kind:"porcentaje",value:"",reason:"",open:false,sending:false} });

// ---------------------------------------------------------------- entrar
function loginScreen(msg = "") {
  const user = h("input", { id: "u", autocomplete: "username", required: true, autocapitalize: "none", spellcheck: "false" });
  const pass = h("input", { id: "p", type: "password", autocomplete: "current-password", required: true });
  const err = h("p", { class: "login__err", role: "alert" }, msg);
  const btn = h("button", { class: "btn btn--primary", type: "submit" }, "Entrar");
  const form = h("form", { class: "login", onsubmit: async (e) => {
    e.preventDefault(); btn.disabled = true; setText(err, "");
    const u = user.value.trim().toLowerCase(), email = u.includes("@") ? u : `${u}@${STAFF_DOMAIN}`;
    const { error } = await sb.auth.signInWithPassword({ email, password: pass.value });
    btn.disabled = false;
    if (error) { setText(err, /invalid/i.test(error.message) ? "Usuario o contraseña incorrectos." : "No se pudo entrar. Revisá la conexión."); pass.select(); return; }
    boot();
  } },
    h("label", { for: "u" }, "Usuario"), user, h("label", { for: "p" }, "Contraseña"), pass, err, btn);
  app.replaceChildren(h("main", { class: "bol-entry" },
    h("section", { class: "bol-entry__art" }, h("img", { src: "/img/logo-panamericano-vector.svg", alt: "Panamericano de Jujuy S.A." }), h("h1", {}, "Boletería"), h("p", {}, "Venta de pasajes en el mostrador, con los mismos asientos que la web.")),
    h("section", { class: "bol-entry__form" }, h("h2", {}, "Entrá con tu usuario"), form)));
  user.focus();
}

async function boot() {
  adminInbox?.stop();adminInbox=null;S.directDiscount=false;S.counterPayments=false;
  if (!sb) { app.replaceChildren(h("main", { class: "bol-entry" }, h("section", { class: "bol-entry__form" }, h("h2", {}, "Falta conectar la base de datos."), h("p", {}, "Configurá Supabase en Vercel.")))); return; }
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("/sw-boleteria.js", { scope: "/boleteria" }).catch(() => {});
  let session = null;
  try { session = (await sb.auth.getSession()).data.session; } catch { /* sin conexión */ }
  try {
    if (!session) { if (!navigator.onLine && await offlineReady()) return offlineMode(); return loginScreen(); }
    S.me = await rpc("bol_me");
  } catch (e) {
    if (isNet(e) && await offlineReady()) return offlineMode();
    if (isNet(e)) { app.replaceChildren(h("main", { class: "bol-entry" }, h("section", { class: "bol-entry__form" }, h("h2", {}, "No hay conexión."), h("p", {}, "Este equipo no está preparado para vender sin internet. Revisá la conexión y volvé a abrir la boletería.")))); return; }
    await sb.auth.signOut(); return loginScreen(why(e));
  }
  if (S.me.role === "guarda") { location.href = "/guarda"; return; }
  const { data: row } = await sb.from("site_content").select("data,updated_at").eq("id", "main").maybeSingle();
  S.contentStamp=row?.updated_at||null;
  S.content = mergeContent(structuredClone(DEFAULT_CONTENT), row?.data || {});
  S.cfg = S.content.booking || {};
  S.caja = await rpc("bol_cash_current").catch(() => null);
  if (!S.caja) return openCajaScreen();
  S.me = await rpc("bol_me");
  const [directReady,counterReady]=await Promise.all([S.me.admin?rpc("bol_discount_direct_ready").catch(()=>false):false,rpc("bol_counter_payments_ready").catch(()=>false)]);
  S.directDiscount=directReady===true;S.counterPayments=counterReady===true;S.commission=undefined;S.commissionRead=false;
  api("/api/pay/config").then((r) => { S.mp = !!r.json?.mp; render(); });
  shell();
  void refreshCommission();
  loadDiscounts();
  loadDeps();
  syncOffline(true);
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => { if (S.caja && !document.hidden && !document.querySelector(".modal") && !S.offline) { void refreshCommission(); await refreshCounterContent(); if(S.caja&&!busy&&!draft?.discInput?.sending){loadDeps(true);loadDiscounts();} } }, POLL_MS);
  window.removeEventListener("online", onWindowOnline);
  window.addEventListener("online", onWindowOnline);
}

// ---------------------------------------------------------------- abrir caja
const onWindowOnline = () => { if (S.caja) syncOffline(false); };
async function openCajaScreen(msg = "", target = null) {
  let wins = [], previous = [];
  try { wins = (await rpc("bol_windows_list")).filter((w) => w.active); } catch (e) { msg = why(e); }
  try { previous = (await rpc("bol_cash_list", { p_user: S.me.user_id })).filter(x => !x.open); } catch { /* Abrir una caja no depende del historial. */ }
  const mine = S.me.admin ? wins : wins.filter((w) => w.users.some((u) => u.user_id === S.me.user_id));
  const preferred = mine.find(w => w.id === target?.id);
  const sel = h("select", { id: "win", required: true }, h("option", { value: "", disabled: true, selected: !preferred && (S.me.admin || mine.length !== 1) }, "Elegí una ventanilla"), ...mine.map((w) => h("option", { value: w.id, selected: preferred ? w.id === preferred.id : !S.me.admin && mine.length === 1 }, `${w.name} · ${w.boleteria}`)));
  const float = h("input", { id: "float", inputmode: "numeric", placeholder: "$ 0", value: "" });
  const err = h("p", { class: "login__err", role: "alert" }, msg);
  const btn = h("button", { class: "btn btn--primary", type: "submit", disabled: !sel.value }, "Abrir mi caja");
  sel.addEventListener("change", () => { btn.disabled = !sel.value; });
  const form = h("form", { class: "login", onsubmit: async (e) => {
    e.preventDefault(); if (!sel.value || !mine.some(w => w.id === sel.value)) { setText(err, "Elegí una ventanilla."); return; } btn.disabled = true; setText(err, "");
    try { S.caja = await rpc("bol_cash_open", { p_window: sel.value, p_float: num(float.value) }); resetWindowDraft(); pendingWindow = null; toast("Caja abierta.", "ok"); boot(); }
    catch (x) { setText(err, why(x)); btn.disabled = false; }
  } },
    h("label", { for: "win" }, "Ventanilla"), mine.length ? sel : h("p", {}, "No tenés ventanillas asignadas. Pedile a la administración que te asigne una (Gestión → Ventanillas)."),
    h("label", { for: "float" }, "Fondo inicial en efectivo"), float, h("small", { class: "hint" }, "El cambio con el que empezás el turno. Al cerrar se compara con lo que contás."),
    err, btn, h("button", { type: "button", class: "link", onclick: async () => { await sb.auth.signOut(); location.reload(); } }, "Salir"));
  app.replaceChildren(h("main", { class: "bol-entry" },
    h("section", { class: "bol-entry__art" }, h("img", { src: "/img/logo-panamericano-vector.svg", alt: "Panamericano de Jujuy S.A." }), h("h1", {}, "Hola, " + (S.me.name || "")),
      h("p", {}, "Cada turno tiene su propia caja. Sin caja abierta no se puede vender, bloquear asientos ni pedir descuentos.")),
    h("section", { class: "bol-entry__form" }, h("h2", {}, "Abrí tu caja"), form,
      adminDiscountControl(), previous.length ? h("details", { class: "prev" }, h("summary", {}, "Reimprimir cierres anteriores"), cashFormatControl(), ...previous.map(x => h("div", { class: "prev__report" }, h("p", {}, `${x.window} · ${dm(x.opened_at)} ${hm(x.opened_at)} → ${dm(x.closed_at)} ${hm(x.closed_at)}`), h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: () => printCashSession(x.id) }, "Imprimir informe completo")))) : null)));
}

// ---------------------------------------------------------------- armado
let els = {};
const CASH_PAPERS = [["a4-horizontal","A4 horizontal"],["a4","A4 vertical"],["80","Térmica 80 mm"],["58","Térmica 58 mm"]];
function cashFormatControl() {
  const select = h("select", {"aria-label":"Formato de planilla", onchange:e=>{EQ.cashPaper=e.target.value; saveEq(); document.querySelectorAll(".cash-format select").forEach(el=>{el.value=EQ.cashPaper;});}}, ...CASH_PAPERS.map(([v,label])=>h("option",{value:v, selected:EQ.cashPaper===v},label)));
  return h("label",{class:"cash-format"},h("span",{},"Formato de planilla"),select);
}
function fullscreenControl(){
  const b=h("button",{type:"button",class:"top__full","aria-label":"Pantalla completa",onclick:async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else if(document.documentElement.requestFullscreen)await document.documentElement.requestFullscreen();else toast("Usá F11 para pantalla completa.","ok");}catch{toast("Usá F11 para pantalla completa.","ok");}}},"Pantalla completa");
  const update=()=>{if(!b.isConnected){document.removeEventListener("fullscreenchange",update);return;}b.textContent=document.fullscreenElement?"Salir de pantalla completa":"Pantalla completa";};
  document.addEventListener("fullscreenchange",update); return b;
}
function shell() {
  const day = h("div", { class: "days", role: "group", "aria-label": "Día" });
  const tab = (t, ic, label) => h("button", { type: "button", role: "tab", "data-t": t, onclick: () => { S.tab = t; render(); if (t === "caja") loadCaja(); if (t === "historial") loadHist(); if (t === "equipo") loadEquipo(); } }, icon(ic, 18), label);
  const tabs = h("div", { class: "tabs2", role: "tablist" }, tab("vender", "reservas", "Vender"), tab("caja", "coin", "Mi caja"), tab("historial", "historial", "Historial"), tab("equipo", "ajustes", "Equipo"));
  // ventanilla que vende pasajes de todas las localidades: elige dónde sube el pasajero (por defecto, su boletería)
  const pick = canSellAll() ? h("label", { class: "boardpick" }, h("span", {}, "Sube en"),
    h("select", { "aria-label": "Localidad donde sube el pasajero", onchange: (e) => { S.board = e.target.value; S.filters=defaultDepartureFilters(); S.sel = null; draft = null; renderBoardTitle(); loadDeps(); } },
      ...boardingPlaces(S.content.routes, S.me.boleteria).map((p) => h("option", { value: p, selected: samePlace(p, boardAt()) }, p)))) : null;
  els = { boardTitle: h("h1", {}), boardPick: pick, day, filters:h("div",{class:"depfilters"}), tabs, list: h("div", { class: "deps", role: "list" }), sale: h("section", { class: "sale", "aria-live": "polite" }),
    caja: h("section", { class: "caja", hidden: true }), hist: h("section", { class: "caja", hidden: true }), equipo: h("section", { class: "caja", hidden: true }),
    status: h("span", { class: "top__st" }), pend: h("button", { type: "button", class: "top__pend", hidden: true, onclick: () => { S.tab = "equipo"; render(); loadEquipo(); } }) };
  app.replaceChildren(h("div", { class: "erp bol" },
    h("header", { class: "top" },
      h("img", { class: "top__logo", src: "/img/logo-panamericano-vector.svg", alt: "Panamericano" }),
      h("div", { class: "top__who" }, h("span", {}, S.me.window || "Boletería"), h("strong", { class: "top__bol" }, S.me.boleteria), S.me.admin ? h("button", { type: "button", class: "top__switch", onclick: chooseWindow, title:"Cerrar la caja actual y abrir otra ventanilla" }, "Cambiar caja ▾") : null),
      tabs,
      h("div", { class: "top__me" }, adminDiscountControl(), fullscreenControl(), els.pend, els.status, h("span", {}, S.me.name, h("small", { class: "block sub" }, `Caja desde ${hm(S.caja.opened_at)}`)),
        h("button", { type: "button", class: "link", onclick: async () => { await sb.auth.signOut(); location.reload(); } }, icon("logout", 16), "Salir"))),
    h("main", { class: "bol__main" },
      h("div", { class: "board" }, h("div", { class: "board__head" }, els.boardTitle, els.boardPick, canSellAll() ? h("p",{class:"board-cash-note"},"Cambiar el lugar donde sube NO cambia esta caja.") : null, day, els.filters), els.list),
      els.sale, els.caja, els.hist, els.equipo)));
  renderBoardTitle();
  render();
}
function renderBoardTitle() { setText(els.boardTitle, boardOther() ? `Salidas desde ${short(boardAt())}` : "Salidas"); }

// Dónde sube el pasajero: la boletería de la ventanilla o, si la ventanilla vende pasajes de todas las localidades
// (lo prende la administración en Gestión → Ventanillas), la localidad elegida arriba de la lista de salidas.
const canSellAll = () => !!S.me?.sells_all && samePlace(S.me.boleteria,"San Salvador de Jujuy");
const boardAt = () => (canSellAll() && S.board ? S.board : S.me.boleteria);
const boardOther = () => !samePlace(boardAt(), S.me.boleteria);

let commissionRequest = 0;
const commissionText = () => S.commissionRead ? "Comisión de esta boletería: " + commissionRuleLabel(S.commission) : "Comisión: sin lectura disponible.";
async function refreshCommission() {
  const cajaId=S.caja?.id;if(!cajaId||S.offline)return;
  const req=++commissionRequest;
  try {
    const r=await rpc("bol_commission_current");
    if(req!==commissionRequest||S.caja?.id!==cajaId)return;
    S.commission=r;S.commissionRead=true;
  } catch {
    if(req!==commissionRequest||S.caja?.id!==cajaId)return;
    S.commission=undefined;S.commissionRead=false;
  }
  const node=els.sale?.querySelector("[data-commission-rule]");
  if(node)setText(node,commissionText());
}
let depRequest = 0, contentLoading=false;
async function refreshCounterContent(){
 if(contentLoading||!S.caja||busy||draft?.discInput?.sending)return;
 const cashId=S.caja.id;contentLoading=true;
 try{
  const {data:row,error}=await sb.from("site_content").select("data,updated_at").eq("id","main").maybeSingle();
  if(error||!row?.data||S.caja?.id!==cashId||busy||draft?.discInput?.sending||row.updated_at===S.contentStamp)return;
  const next=mergeContent(structuredClone(DEFAULT_CONTENT),row.data), currentDep=S.deps.find(d=>d.key===S.sel);
  const changed=currentDep&&(JSON.stringify(currentDep.route)!==JSON.stringify(next.routes.find(r=>r.id===currentDep.route.id))||JSON.stringify(S.cfg)!==JSON.stringify(next.booking||{}));
  S.content=next;S.cfg=next.booking||{};S.contentStamp=row.updated_at;
  if(changed){if(draft?.seats.length||draft?.blockSel.length||draft?.releaseSel.length)toast("Administración cambió este servicio. Revisá horario, destino y tarifa y volvé a elegir los asientos; no se cobró nada.","err",10000);S.sel=null;draft=null;}
  const pick=els.boardPick?.querySelector("select");if(pick){
    const places=boardingPlaces(next.routes,S.me.boleteria);
    if(S.board&&!places.some(p=>samePlace(p,S.board))){S.board="";S.sel=null;draft=null;S.filters=defaultDepartureFilters();}
    pick.replaceChildren(...places.map(p=>h("option",{value:p,selected:samePlace(p,boardAt())},p)));renderBoardTitle();
  }
 }catch{/* Conserva los datos anteriores si no hay conexión; la base valida la venta. */}
 finally{contentLoading=false;}
}

const notForSaleNow = (dep) => saleTimeClosed(dep, todayJ(), nowMin());
async function loadDeps(quiet = false) {
  const request = ++depRequest;
  const deps = departures(S.content.routes, boardAt(), S.date, S.cfg);
  S.deps = deps;
  if (!quiet) { S.loading = true; render(); }
  const results = await Promise.all(deps.filter((dep) => !notForSaleNow(dep)).map((d) => rpc("bol_trip_state", { p_route: d.routeId, p_date: d.date, p_time: d.time }).then((r) => [d.key, r], () => [d.key, null])));
  if (request !== depRequest) return;
  S.info = new Map(results.filter(([, v]) => v));
  S.loading = false;
  setText(els.status, `Actualizado ${hm(new Date())}`);
  if (S.sel && !S.deps.some((d) => d.key === S.sel)) { S.sel = null; draft = null; }
  if(!S.sel) selectFirstVisible();
  // Si un asiento se ocupa, se desmarca solamente ese asiento; nunca elegir otro sin el boletero.
  if (draft) {
    const dep = S.deps.find((d) => d.key === draft.key), taken = S.info.get(draft.key)?.taken || [];
    const lost = dep ? draft.seats.filter((s) => !freeIn(taken, s, dep.idx, draft.to)) : [];
    if (lost.length) { toast(`El asiento ${lost.join(", ")} se ocupó en otro lado. Elegí otro manualmente.`, "err", 5000); draft.seats = draft.seats.filter(s => !lost.includes(s)); draft.n = draft.seats.length; draft.discount = null; }
  }
  if(quiet && els.sale?.contains(document.activeElement) && ["INPUT","SELECT","TEXTAREA"].includes(document.activeElement.tagName)){renderList();return;}
  render();
}
// Pedidos de descuento de esta ventanilla. Cuando la administración aprueba o rechaza, avisa acá mismo (sin códigos que copiar).
let discTimer = null;
async function loadDiscounts() {
  try {
    const sessionId = S.caja?.id; if (!sessionId) return;
    const prev = new Map(S.discounts.map((x) => [x.id, x.status]));
    const next = await rpc("bol_discount_mine"); if (S.caja?.id !== sessionId) return; S.discounts = next.filter(x=>x.caja===sessionId);
    for (const x of S.discounts) {
      if (prev.get(x.id) !== "pendiente" || x.status === "pendiente") continue;
      if (x.status === "aprobada") toast(`Descuento ${x.ref} aprobado por ${x.decided_by}: ${x.pax} ${x.pax === 1 ? "pasaje" : "pasajes"} a ${moneyExact(perPax(x))}. Ya podés cobrar esa venta (vence ${hm(x.expires_at)}).`, "ok", 15000);
      else if (x.status === "rechazada") toast(`Descuento ${x.ref} rechazado${x.decision_note ? ": " + x.decision_note : "."}`, "err", 15000);
    }
    if (S.tab === "vender" && !els.sale?.contains(document.activeElement)) renderSale();
  } catch { /* sigue con lo que había */ }
  // mientras haya un pedido esperando, se mira cada 5 segundos para que el aviso llegue enseguida
  clearTimeout(discTimer);
  if (S.discounts.some((x) => x.status === "pendiente")) discTimer = setTimeout(() => { if (!document.hidden && !S.offline) loadDiscounts(); }, 5000);
}

function selectDep(key, doRender = true) {
  S.sel = key;
  const dep = S.deps.find((d) => d.key === key);
  draft = dep ? newDraft(dep) : null;
  if(draft){const target=destinationFor(dep,S.filters);if(target)draft.to=target.idx;}
  if (doRender) render();
}

// ---------------------------------------------------------------- pintar
function render() {
  if (!els.list) return;
  els.tabs.querySelectorAll("button").forEach((b) => { const on = b.dataset.t === S.tab; b.classList.toggle("is-on", on); b.setAttribute("aria-selected", String(on)); });
  els.sale.hidden = S.tab !== "vender"; els.caja.hidden = S.tab !== "caja"; els.hist.hidden = S.tab !== "historial"; els.equipo.hidden = S.tab !== "equipo";
  document.querySelector(".board").hidden = S.tab !== "vender";
  renderDays(); renderFilters(); renderList();
  if (S.tab === "vender") renderSale();
}

function renderDays() {
  const t = todayJ(), opts = [t, addDays(t, 1), addDays(t, 2)];
  const input = h("input", { type: "date", value: S.date, min: addDays(t, -1), "aria-label": "Otra fecha", onchange: (e) => { if (e.target.value) { S.date = e.target.value; S.sel = null; draft = null; loadDeps(); } } });
  els.day.replaceChildren(...opts.map((d) => h("button", { type: "button", class: d === S.date ? "is-on" : "", "aria-pressed": String(d === S.date), onclick: () => { S.date = d; S.sel = null; draft = null; loadDeps(); } }, dayLabel(d))), input);
}

const visibleDeps=()=>filterDepartures(S.deps,S.info,S.filters,notForSaleNow);
const freeCount=dep=>departureFree(dep,S.info.get(dep.key),S.filters);
function selectFirstVisible(){
 const deps=visibleDeps(),first=deps.find(d=>!notForSaleNow(d))||deps[0];
 if(first)selectDep(first.key,false);else{S.sel=null;draft=null;}
}
async function applyFilter(key,value){
 const next={...S.filters,[key]:value};
 const oldDep=S.deps.find(d=>d.key===S.sel),visible=filterDepartures(S.deps,S.info,next,notForSaleNow);
 const chosen=oldDep&&destinationFor(oldDep,next);
 const reset=!!oldDep&&(!visible.some(d=>d.key===oldDep.key)||(key==="destination"&&value&&chosen?.idx!==draft?.to));
 if(reset&&draft&&(draft.seats.length||draft.blockSel.length||draft.releaseSel.length)){
   if(!(await confirmBox("Cambiar este filtro descartará los asientos seleccionados. No cambia tu caja.","Cambiar filtro","Volver",{focusCancel:true}))){renderFilters();return;}
 }
 S.filters=next;
 if(reset||!S.sel){S.sel=null;draft=null;selectFirstVisible();}
 render();
}
function renderFilters(){
 if(!els.filters)return;const f=S.filters||defaultDepartureFilters();
 const dests=[...new Set(S.deps.flatMap(d=>d.dests.map(x=>x.name)))].sort((a,b)=>a.localeCompare(b,"es"));
 const times=[...new Set(S.deps.map(boardTime))].sort();
 const select=(key,label,options)=>h("label",{},h("span",{},label),h("select",{"aria-label":label,onchange:e=>applyFilter(key,e.target.value)},...options.map(([v,l])=>h("option",{value:v,selected:f[key]===v},l))));
 const withSaved=(values,current)=>current&&!values.includes(current)?[current,...values]:values;
 els.filters.replaceChildren(select("destination","Destino",[["","Todos los destinos"],...withSaved(dests,f.destination).map(d=>[d,d])]),select("time","Hora",[["","Todas"],...withSaved(times,f.time).map(t=>[t,t])]),select("status","Estado",[["all","Todas"],["future","Próximas"],["available","Con lugares"],["past","Ya salieron"],["unavailable","Sin lugares / cerradas"]]),h("small",{class:"hint"},visibleDeps().length+" de "+S.deps.length+" salidas"));
}

function renderList() {
  if (S.loading && !S.deps.length) { els.list.replaceChildren(h("p", { class: "hint" }, "Cargando salidas…")); return; }
  if (!S.deps.length) {
    els.list.replaceChildren(h("div", { class: "empty" }, h("strong", {}, boardOther() ? (S.date === todayJ() ? `No hay salidas programadas hoy desde ${short(boardAt())}.` : `No hay salidas ese día desde ${short(boardAt())}.`)
        : (S.date === todayJ() ? "No hay salidas programadas hoy desde esta boletería." : "No hay salidas ese día desde esta boletería.")),
      h("p", { class: "hint" }, S.cfg.directOnly ? "Por ahora solo se venden servicios directos, de terminal a terminal." : "Elegí otro día arriba."))); return;
  }
  const deps=visibleDeps();
  if(!deps.length){els.list.replaceChildren(h("div",{class:"empty"},h("strong",{},"No hay salidas con estos filtros."),h("p",{class:"hint"},"Cambiá el destino, la hora o el estado.")));return;}
  els.list.replaceChildren(...deps.map((d) => {
    const passed = notForSaleNow(d);
    const info = S.info.get(d.key), free = passed ? null : freeCount(d), closed = passed || info?.closed, pend = info?.map?.status === "pendiente";
    const total = mapSeats(info?.map).length || 1;
    const pct = free == null ? 0 : Math.round(((total - free) / total) * 100);
    return h("button", { type: "button", role: "listitem", class: "dep" + (S.sel === d.key ? " is-sel" : "") + (closed || pend ? " is-closed" : "") + (free === 0 ? " is-full" : ""), onclick: () => selectDep(d.key) },
      h("span", { class: "dep__t" }, d.board ? d.board.time : d.time),
      h("span", { class: "dep__r" }, h("strong", {}, `Hacia ${short(S.filters?.destination||d.route.to)}`), h("small", {}, (S.filters?.destination&&!samePlace(S.filters.destination,d.route.to)?`Sigue a ${short(d.route.to)} · `:"")+depLine(d))),
      h("span", { class: "dep__f" }, passed ? h("b", {}, "Ya salió") : closed ? h("b", {}, "Cerrada") : pend ? h("b", {}, "Sin coche") : free == null ? "…" : h("span", {}, h("b", {}, String(free)), free === 1 ? " libre" : " libres"),
        h("i", { class: "dep__bar", "aria-hidden": "true" }, h("i", { style: `width:${pct}%` }))));
  }));
}

// "Viene de Jujuy 00:15 del 17/12" para Perico; "Sale de Jujuy 10:45 · llega a La Quiaca 16:05" con lo publicado en el panel.
function depLine(d) {
  const end = d.dests.at(-1), parts = [];
  if (d.idx < 0) parts.push(`Servicio de las ${d.time} desde ${short(d.route.from)}${d.date !== S.date ? " del " + dm(d.date) : ""}`);
  else if (d.idx > 0) parts.push(`Sale de ${short(d.route.from)} ${d.time}${d.date !== S.date ? " (día anterior)" : ""}`);
  else parts.push(`Sale de ${short(d.route.from)}`);
  if (d.direct) parts.push("directo");
  if (d.idx > 0 && !d.board) parts.push("sin horario de paso cargado");
  if (end?.arrive) parts.push(`llega a ${short(end.name)} ${end.arrive.time}`);
  return parts.join(" · ");
}

const POS = { ventanilla: "V", pasillo: "P" };
// sin autorización, una venta lleva hasta 20 asientos (la base controla lo mismo); con un descuento autorizado, los que se aprobaron
const MAX_SIN_AUT = 20;
const perPax = (d) => (d.kind === "precio" ? Number(d.value) : (Number(d.original_total) - Number(d.discount_amount)) / d.pax);

const STATE_LABEL = { libre: "libre", vendido: "vendido", reservado: "reservado", bloqueado: "bloqueado", contingencia: "apartado para venta sin internet" };
const paymentKey=(d,total)=>JSON.stringify([d.method,d.ref,d.to,[...d.seats].sort(),Math.round(total*100)]);
const paymentConfirmed=(d,total)=>d.payConfirmedFor===paymentKey(d,total);
const sameSeats = (a, b) => [...a].sort().join(",") === [...b].sort().join(",");
// la solicitud de descuento de esta venta en preparación (misma salida, tramo y asientos)
const draftDiscount = (dep) => S.discounts.find((x) => x.caja===S.caja?.id && x.route === dep.routeId && String(x.date).slice(0, 10) === dep.date && x.time === dep.time
  && x.from === placeOf(dep.route, dep.idx) && x.to === placeOf(dep.route, draft.to) && sameSeats(x.seats, draft.seats) && ["pendiente", "aprobada"].includes(x.status));

function replaceSale(...nodes) {
  const sels=[".sale__left",".sale__right-content",".pax"];
  const pos=sels.map(sel=>els.sale.querySelector(sel)?.scrollTop||0);
  els.sale.replaceChildren(...nodes);
  sels.forEach((sel,i)=>{const el=els.sale.querySelector(sel);if(el)el.scrollTop=pos[i];});
}
function renderSale() {
  const dep = S.deps.find((d) => d.key === S.sel);
  if (!dep || !draft) { replaceSale(h("div", { class: "empty" }, h("strong", {}, "Elegí una salida de la lista."))); return; }
  const info = S.info.get(dep.key) || { taken: [], closed: false, map: { status: "pendiente", seats: [], floors: [], reason: "Cargando…" } };
  const map = info.map, a = dep.idx, b = draft.to;
  // No se proponen asientos al abrir una salida. Se eligen únicamente tocando el plano.
  const fare = fareOf(dep.route, a, b);
  const unit = fare ?? num(draft.price);
  const free = freeInMap(map, info.taken, a, b).length;
  const arrive = dep.dests.find((x) => x.idx === b)?.arrive;
  const boardTxt = dep.board ? `${dep.board.date !== S.date ? dayLabel(dep.board.date) + " " : ""}${dep.board.time}` : dep.time;

  const head = h("header", { class: "sale__head" },
    h("div", {}, h("p", { class: "sale__k" }, `${dayLabel(dep.board?.date || S.date)} · ${dep.idx !== 0 ? "sube en " + short(placeOf(dep.route, a)) + " a las " : "sale de " + short(dep.route.from) + " a las "}`,
        h("b", {}, boardTxt), dep.idx > 0 && !dep.board ? " (sin horario de paso cargado: es la salida del origen)" : ""),
      h("h2", {}, `${short(placeOf(dep.route, a))} → ${short(placeOf(dep.route, b))}`),
      h("p", { class: "sale__route" }, `Servicio ${short(dep.route.from)} → ${short(dep.route.to)} de las ${dep.time} del ${dm(dep.date)}`,
        map.coach ? h("span", {}, " · coche ", h("b", {}, map.coach)) : "", arrive ? h("span", {}, ` · llega a ${short(placeOf(dep.route, b))} `, h("b", {}, arrive.time)) : ""),boardOther()?h("p",{class:"board-cash-note"},"Cobro y boleto en caja de "+S.me.boleteria+" · sube en "+placeOf(dep.route,a)):null),
    h("p", { class: "sale__free" }, h("b", {}, String(free)), ` libres hasta ${short(placeOf(dep.route, b))}`));
  if (notForSaleNow(dep)) {
    replaceSale(head, h("div", { class: "empty" }, h("strong", {}, "La salida de esta fecha ya pasó."), h("p", { class: "hint" }, "Elegí Mañana u Otra fecha para vender ese horario cuando esté programado.")));
    return;
  }
  if (info.closed) { replaceSale(head, h("div", { class: "empty" }, h("strong", {}, "Esta salida está cerrada."), h("p", { class: "hint" }, "La cerró la administración (coche fuera de servicio, feriado o cupo cerrado)."))); return; }
  if (map.status === "pendiente") { replaceSale(head, h("div", { class: "empty" }, h("strong", {}, "Asignación del coche pendiente."), h("p", { class: "hint" }, map.reason || "", " No se ofrecen asientos hasta que la diagramación cargue un coche con mapa validado."))); return; }

  // modo: vender o bloquear asientos
  const modes = h("div", { class: "pay modes", role: "radiogroup", "aria-label": "Qué hacés" },
    ...[["vender", "Vender"], ["bloquear", "Bloquear asientos"]].map(([k, l]) => h("button", { type: "button", role: "radio", "aria-checked": String(draft.mode === k), class: draft.mode === k ? "is-on" : "",
      onclick: () => { draft.mode = k; draft.blockSel = []; draft.releaseSel = []; renderSale(); } }, l)));

  // destino (con solo directos, el único es la terminal de destino)
  const dests = h("div", { class: "dests", role: "radiogroup", "aria-label": "Destino" }, ...dep.dests.map((d) => {
    const f = fareOf(dep.route, a, d.idx);
    return h("button", { type: "button", role: "radio", "aria-checked": String(d.idx === b), class: d.idx === b ? "is-on" : "", onclick: () => { if (draft.to !== d.idx) { draft.to = d.idx; draft.seats = []; draft.people = []; draft.n = 0; draft.discount = null; } renderSale(); } },
      h("strong", {}, short(d.name)), h("small", {}, [d.arrive ? `llega ${d.arrive.time}` : "", f != null ? money(f) : "sin tarifa publicada"].filter(Boolean).join(" · ")));
  }));

  const qty = h("div", { class: "qty" }, h("span", {}, "Asientos elegidos"), h("b", { "aria-live": "polite" }, String(draft.seats.length)), h("small", {}, "Tocá los asientos libres del plano."));

  // plano real del coche: pisos, ventanilla/pasillo y el estado de cada asiento en este tramo
  const seatBtn = (s) => {
    if (s == null || String(s).trim() === "") return h("span", { class: "plan__gap" });
    const st = String(s), state = seatState(info.taken, st, a, b), pos = seatPos(map, st);
    const tk = (info.taken || []).find((x) => String(x.seat) === st && x.from < b && a < x.to);
    const ownBlock = state === "bloqueado" && tk?.block && (tk.mine || S.me.admin);
    let on, disabled, click;
    if (draft.mode === "vender") {
      on = draft.seats.includes(st); disabled = state !== "libre";
      click = () => { draft.manual = true; draft.discount = null; draft.seats = on ? draft.seats.filter((x) => x !== st) : [...draft.seats, st]; draft.n = draft.seats.length; renderSale(); };
    } else if (state === "libre") {
      on = draft.blockSel.includes(st); disabled = false;
      click = () => { draft.blockSel = on ? draft.blockSel.filter((x) => x !== st) : [...draft.blockSel, st]; renderSale(); };
    } else {
      on = draft.releaseSel.includes(tk?.block); disabled = !ownBlock;
      click = () => { draft.releaseSel = on ? draft.releaseSel.filter((x) => x !== tk.block) : [...draft.releaseSel, tk.block]; renderSale(); };
    }
    return h("button", { type: "button", class: `seat is-${state}${on ? " is-on" : ""}${pos ? " seat--" + pos : ""}`, disabled, "aria-pressed": String(!!on),
      "aria-label": `Asiento ${st}${pos ? ", " + pos : ""}, ${STATE_LABEL[state] || state}`, title: `${pos ? pos + " · " : ""}${STATE_LABEL[state] || state}`, onclick: click },
      st, pos ? h("i", { class: "seat__pos", "aria-hidden": "true" }, POS[pos]) : null);
  };
  const floors = mapFloors(map);
  const plan = h("div", { class: "planwrap" },
    map.status === "provisorio" ? h("p", { class: "hint coach-warning" }, "Sin coche asignado · plano PROVISORIO. Confirmar interno en Gestión → Coches y diagramación.") : h("p", { class: "hint" }, `Coche ${map.coach} · ${map.capacity} asientos${floors.length > 1 ? " · dos pisos" : ""}`),
    ...floors.map((f) => h("div", { class: "plan", role: "group", "aria-label": f.name ? `Asientos · ${f.name}` : "Asientos" },
      h("span", { class: "plan__front" }, f.name ? `${f.name} · frente` : "Frente"),
      ...f.rows.map((row) => h("div", { class: "plan__row" }, ...row.map(seatBtn))))));
  const legend = h("p", { class: "legend" }, h("i", { class: "sw sw--free" }), "libre", h("i", { class: "sw sw--on" }), "elegido", h("i", { class: "sw sw--taken" }), "vendido o reservado",
    h("i", { class: "sw sw--block" }), "bloqueado", h("i", { class: "sw sw--cont" }), "apartado sin internet", h("span", { class: "legend__pos" }, "V ventanilla · P pasillo"));

  if (draft.mode === "bloquear") {
    const blockBtn = h("button", { type: "button", class: "btn btn--primary go", disabled: !draft.blockSel.length, onclick: () => doBlock(dep) },
      draft.blockSel.length ? `Bloquear ${draft.blockSel.length === 1 ? "el asiento " + draft.blockSel[0] : draft.blockSel.length + " asientos"}` : "Tocá los asientos libres a bloquear");
    const relBtn = h("button", { type: "button", class: "btn btn--ghost", disabled: !draft.releaseSel.length, onclick: () => doUnblock() }, draft.releaseSel.length ? `Liberar ${draft.releaseSel.length} bloqueado${draft.releaseSel.length === 1 ? "" : "s"}` : "Para liberar, tocá un asiento que bloqueaste vos");
    replaceSale(head, h("div", { class: "sale__cols" },
      h("div", { class: "sale__left" }, modes, h("p", { class: "lbl" }, "Tramo"), dests, plan, legend),
      h("div", { class: "sale__right" }, h("p", { class: "lbl" }, "Bloquear sin vender"),
        h("p", { class: "hint" }, "El asiento deja de ofrecerse en todas las boleterías y en la web para este tramo. No emite boleto, no cobra y no cambia tu caja. No vence solo ni se libera al cerrar la caja."),
        blockReasonField(draft), blockBtn, relBtn)));
    return;
  }

  // pasajeros (opcional)
  draft.people = draft.seats.map((s) => draft.people.find((p) => p.seat === s) || { seat: s, name: "", doc: "" });
  const pax = h("div", { class: "pax" }, h("p", { class: "pax__t" }, "Pasajeros ", h("small", {}, "nombre y DNI son opcionales, pero conviene pedirlos")),
    ...draft.seats.map((s, i) => h("div", { class: "pax__row" }, h("span", { class: "pax__seat" }, s),
      h("input", { placeholder: "Nombre y apellido", value: draft.people[i].name, "aria-label": `Nombre del pasajero del asiento ${s}`, oninput: (e) => { draft.people[i].name = e.target.value; } }),
      h("input", { placeholder: "DNI", inputmode: "numeric", value: draft.people[i].doc, "aria-label": `DNI del pasajero del asiento ${s}`, oninput: (e) => { draft.people[i].doc = e.target.value.replace(/[^\dA-Za-z.-]/g, ""); } }))));

  // descuento con autorización (cualquier cantidad de pasajes, al precio que pide la ventanilla; con tarifa publicada).
  // Si la administración ya aprobó el pedido de esta misma venta, se aplica solo (no hay código que escribir).
  if (draft.discount && !S.discounts.some((x) => x.id === draft.discount.id && x.status === "aprobada")) draft.discount = null;
  if (draft.mode === "vender" && fare != null && !draft.discount) {
    const ok = draftDiscount(dep);
    if (ok?.status === "aprobada" && draft.skipDisc !== ok.id) { draft.discount = ok; draft.manual = true; if (draft.method === "mp_qr") draft.method = "efectivo"; }
  }
  const disc = draft.discount;
  const original = unit * draft.seats.length, discAmt = disc ? Number(disc.discount_amount) : 0, total = original - discAmt;
  const discBox = discountBox(dep, fare);

  const price = fare != null
    ? h("p", { class: "price" + (disc ? " price--disc" : "") }, h("span", {}, `${money(fare)} × ${draft.seats.length}${disc ? ` − descuento ${disc.ref}` : ""}`), disc ? h("s", {}, money(original)) : null, h("b", {}, disc?moneyExact(total):money(total)))
    : h("div", { class: "price price--manual" },
        h("label", { class: "price__in" }, h("span", {}, "Este tramo no tiene tarifa publicada: precio por asiento"),
          h("input", { inputmode: "numeric", placeholder: "$", value: draft.price, "aria-label": "Precio por asiento", oninput: (e) => { draft.price = e.target.value.replace(/[^\d.,]/g, ""); e.target.value = draft.price; updTotal(); } })),
        h("small", {}, "Queda registrado como precio escrito a mano, con tu nombre y la hora."));

  const methods = S.counterPayments ? [["efectivo", "Efectivo"], ["pos", "POS · débito/crédito/QR"], ["transferencia", "Transferencia"]] : [["efectivo", "Efectivo"], ["mp_qr", "QR Mercado Pago"], ["mp_local", "Mercado Pago del local"]];
  const pay = h("div", { class: "pay", role: "radiogroup", "aria-label": "Cómo paga" }, ...methods.map(([k, l]) =>
    h("button", { type: "button", role: "radio", "aria-checked": String(draft.method === k), class: draft.method === k ? "is-on" : "", disabled: (k === "mp_qr" && (!S.mp || !!disc)),
      title: k === "mp_qr" && !S.mp ? "Mercado Pago todavía no está activado" : k === "mp_qr" && disc ? "Con descuento autorizado se cobra en efectivo o con el Mercado Pago del local" : "",
      onclick: () => { if(draft.method!==k){draft.ref="";draft.payConfirmedFor=null;}draft.method = k; renderSale(); } }, l)));
  const change = h("b", { class: "change" });
  const confirmedBox=h("input",{type:"checkbox",checked:paymentConfirmed(draft,total),"aria-label":"El pago ya fue confirmado",onchange:e=>{draft.payConfirmedFor=e.target.checked?paymentKey(draft,(fare??num(draft.price))*draft.seats.length-discAmt):null;updTotal();}});
  const confirmedLabel=h("label",{class:"check"},confirmedBox,"El pago ya se confirmó "+(draft.method==="pos"?"en el POS":"en el banco")+".");
  const extra = draft.method === "efectivo"
    ? h("label", { class: "recv" }, h("span", {}, "Recibe"), h("input", { inputmode: "numeric", placeholder: "$", value: draft.received, oninput: (e) => { draft.received = e.target.value.replace(/[^\d]/g, ""); e.target.value = draft.received; updTotal(); } }), h("span", {}, "Vuelto"), change)
    : ["pos","transferencia"].includes(draft.method)
      ? h("div",{class:"vstack"},h("label",{class:"recv"},h("span",{},"Referencia / comprobante"),h("input",{value:draft.ref,placeholder:draft.method==="pos"?"N° de operación de la terminal":"Referencia bancaria",maxlength:60,"aria-label":"Referencia del pago",oninput:e=>{draft.ref=e.target.value.trim();draft.payConfirmedFor=null;confirmedBox.checked=false;updTotal();}})),confirmedLabel)
      : draft.method === "mp_local"
      ? h("label", { class: "recv" }, h("span", {}, "N° de operación"), h("input", { value: draft.ref, inputmode: "numeric", placeholder: "Lo ves en el comprobante de Mercado Pago", oninput: (e) => { draft.ref = e.target.value.trim(); } }))
      : h("p", { class: "hint" }, "Se muestra un QR en pantalla: el pasajero paga con su celular y el boleto se emite cuando el pago entra.");
  const go = h("button", { type: "submit", class: "btn btn--primary go" });
  function updTotal() {
    const u = fare ?? num(draft.price), tot = u * draft.seats.length - discAmt;
    const waiting = draftDiscount(dep)?.status==="pendiente" || draft.discInput?.sending;
    const big = draft.seats.length > MAX_SIN_AUT && !disc;
    setText(go, !draft.seats.length ? "Elegí los asientos" : !(u > 0) ? "Escribí el precio del pasaje" : waiting ? "Esperando autorización de descuento" : big ? `Más de ${MAX_SIN_AUT} asientos: pedí autorización abajo` : `Cobrar ${disc?moneyExact(tot):money(tot)} y emitir`);
    const r = Number(draft.received) || 0;
    setText(change, r ? (r >= tot ? money(r - tot) : "falta " + money(tot - r)) : "—");
    change.classList.toggle("is-bad", r > 0 && r < tot);
    go.disabled = !draft.seats.length || !(tot > 0) || big || waiting || (["pos","transferencia"].includes(draft.method)&&(!draft.ref||!paymentConfirmed(draft,tot)));
    if(!paymentConfirmed(draft,tot)){confirmedBox.checked=false;draft.payConfirmedFor=null;}
  }
  updTotal();

  const form = h("form", { class: "sale__form", onsubmit: (e) => { e.preventDefault(); sell(dep); } },
    h("div", { class: "sale__cols" },
      h("div", { class: "sale__left" }, modes, h("p", { class: "lbl" }, "Hasta dónde viaja"), dests, qty, plan, legend),
      h("div", { class: "sale__right" }, pax, price, h("p",{class:"hint", "data-commission-rule":"1"},commissionText()), discBox, h("p", { class: "lbl" }, "Cómo paga"), pay, extra, go,
        h("p", { class: "hint kbd" }, "Primero se guarda y se cobra la venta; después se imprime el boleto (si no sale, se reimprime desde el comprobante o el historial)."))));
  replaceSale(head, form);
}

function discountBox(dep, fare) {
  const n = draft.seats.length, direct=!!(S.me?.admin&&S.directDiscount);
  if (fare == null) return h("p", { class: "hint" }, "Sin tarifa publicada no se pide descuento.");
  if (!n) return h("div",{class:"disc"},h("strong",{},direct?"Descuento directo de Administración":"Solicitar descuento"),h("small",{},direct?"Elegí los asientos para aplicar un descuento.":"Elegí uno o más asientos para pedir autorización."));
  if (draft.discount) return h("div", { class: "disc disc--ok" }, h("strong", {}, `Descuento autorizado ${draft.discount.ref}: ${moneyExact(perPax(draft.discount))} por pasaje (−${moneyExact(draft.discount.discount_amount)})`),
    h("small", {}, `Aprobado por ${draft.discount.decided_by}. Vence ${hm(draft.discount.expires_at)}. Se aplica al cobrar esta venta.`),
    h("button", { type: "button", class: "link", onclick: () => { draft.skipDisc = draft.discount.id; draft.discount = null; renderSale(); } }, "Vender sin el descuento"));
  const req = draftDiscount(dep);
  if (!req) {
    const state=draft.discInput ||= {kind:"porcentaje",value:"",reason:"",open:false,sending:false};
    const tot=h("small",{class:"sub",role:"status"});
    const kind=h("select",{"aria-label":"Tipo de descuento"},h("option",{value:"porcentaje",selected:state.kind==="porcentaje"},"Porcentaje (%)"),h("option",{value:"precio",selected:state.kind==="precio"},"Precio final por pasaje ($)"));
    const val=h("input",{inputmode:"decimal",value:state.value,"aria-label":"Valor del descuento"});
    const reason=h("input",{placeholder:"Motivo (grupo, contingente, etc.)",value:state.reason,"aria-label":"Motivo del descuento"});
    const getPrice=()=>{const x=num(state.value);return state.kind==="porcentaje"?(x>0&&x<100?Math.round(fare*(1-x/100)*100)/100:0):Math.round(x*100)/100;};
    const refresh=()=>{val.placeholder=state.kind==="porcentaje"?"Ej.: 30":"Ej.: 18900";const p=getPrice();const q=discountQuote({requested_price:p,pax:n,original_total:fare*n});setText(tot,q?`${n} pasajes · ${q.pct.toLocaleString("es-AR")}% de descuento · ${moneyExact(p)} c/u · total ${moneyExact(q.total)} (ahorro ${moneyExact(q.amount)})`:"Ingresá un descuento válido, menor al 100%.");send.disabled=state.sending||!q||state.reason.trim().length<3;};
    const send=h("button",{type:"button",class:"btn btn--primary",onclick:async()=>{
      const p=getPrice(),before=draft,sessionId=S.caja?.id;if(state.sending||!sessionId||!(p>0&&p<fare)||state.reason.trim().length<3)return;
      state.sending=true;send.disabled=true;
      try{const r=await rpc(direct?"bol_discount_direct":"bol_discount_request",{p_route:dep.routeId,p_date:dep.date,p_time:dep.time,p_from:dep.idx,p_to:before.to,p_seats:[...before.seats],p_reason:state.reason,p_price:p});if(S.caja?.id!==sessionId)return;if(!r?.id||r.caja!==sessionId||(direct&&r.status!=="aprobada"))throw Error("Descuento sin confirmación de esta caja.");S.discounts=[r,...S.discounts.filter(d=>d.id!==r.id)];toast(direct?"Descuento aplicado por Administración. Ya podés cobrar.":"Solicitud enviada. Esperando autorización de Administración.","ok");await loadDiscounts();}
      catch(e){toast(why(e),"err",6000);}
      finally{state.sending=false;refresh();if(draft===before&&S.caja?.id===sessionId)renderSale();}
    }},direct?"Aplicar descuento directamente":"Solicitar descuento a Administración");
    kind.addEventListener("change",()=>{state.kind=kind.value;state.value="";val.value="";refresh();});
    val.addEventListener("input",()=>{state.value=val.value.replace(/[^\d.,]/g,"");val.value=state.value;refresh();});
    reason.addEventListener("input",()=>{state.reason=reason.value;refresh();});refresh();
    const box=h("details",{class:"disc",open:state.open||n>MAX_SIN_AUT||undefined,ontoggle:e=>{state.open=e.currentTarget.open;}},h("summary",{},`${direct?"Descuento directo":"Solicitar descuento"} · ${n} pasaje(s)`),h("p",{class:"hint"},direct?"Elegí porcentaje o precio final y motivo. Se registra en tu caja con tu usuario de administrador.":"Elegí porcentaje o precio final. Administración debe autorizar antes de cobrar con descuento."),kind,val,tot,reason,send);
    return box;
  }
  if (req.status === "pendiente") return h("div", { class: "disc" }, h("strong", {}, `Descuento ${req.ref}: esperando autorización`),
    h("small", {}, `${req.requested_price != null ? `Pediste ${money(req.requested_price)} por pasaje. ` : ""}${direct?"Podés aplicarlo ahora en tu propia caja.":"Cuando lo aprueben te llega el aviso acá."} Los asientos tienen que ser estos mismos.`),
    direct&&req.requested_price!=null?h("button",{type:"button",class:"btn btn--primary",disabled:draft.discInput.sending,onclick:async(e)=>{
      const before=draft,sessionId=S.caja?.id;if(before.discInput.sending||!sessionId)return;
      before.discInput.sending=true;e.target.disabled=true;
      try{const r=await rpc("bol_discount_direct",{p_route:dep.routeId,p_date:dep.date,p_time:dep.time,p_from:dep.idx,p_to:before.to,p_seats:[...before.seats],p_reason:req.reason,p_price:Number(req.requested_price)});
      if(S.caja?.id!==sessionId)return;if(!r?.id||r.caja!==sessionId||r.status!=="aprobada")throw Error("Descuento sin confirmación de esta caja.");
      S.discounts=[r,...S.discounts.filter(d=>d.id!==r.id)];toast("Descuento aplicado por Administración. Ya podés cobrar.","ok");await loadDiscounts();}
      catch(e){toast(why(e),"err",6000);}finally{before.discInput.sending=false;if(draft===before&&S.caja?.id===sessionId)renderSale();}
    }},"Aplicar descuento directamente"):null,
    h("button", { type: "button", class: "link", onclick: async () => { try { await rpc("bol_discount_cancel", { p_id: req.id }); await loadDiscounts(); } catch (x) { toast(why(x), "err"); } } }, "Cancelar el pedido"));
  // aprobado y el vendedor eligió vender sin el descuento: puede volver a aplicarlo
  return h("div", { class: "disc" }, h("strong", {}, `Descuento ${req.ref} aprobado: ${moneyExact(perPax(req))} por pasaje (−${moneyExact(req.discount_amount)})`),
    h("small", {}, `Vence ${hm(req.expires_at)}.`), h("button", { type: "button", class: "btn btn--ghost", onclick: () => { draft.skipDisc = null; renderSale(); } }, "Aplicar el descuento"));
}

// ---------------------------------------------------------------- bloquear
async function doBlock(dep) {
  try {
    await rpc("bol_block", { p_route: dep.routeId, p_date: dep.date, p_time: dep.time, p_from: dep.idx, p_to: draft.to, p_seats: draft.blockSel, p_reason: draft.reason });
    toast(`Bloqueado: ${draft.blockSel.join(", ")}.`, "ok"); draft.blockSel = []; draft.reason = "";
  } catch (e) { toast(why(e), "err", 6000); }
  await loadDeps(true);
}
async function doUnblock() {
  try { const r = await rpc("bol_unblock", { p_blocks: draft.releaseSel, p_note: "" }); toast(`Liberado${r.released === 1 ? "" : "s"}: ${r.released}.`, "ok"); draft.releaseSel = []; }
  catch (e) { toast(why(e), "err", 6000); }
  await loadDeps(true);
}

// ---------------------------------------------------------------- vender
let busy = false;
async function sell(dep) {
  if (busy || !draft?.seats.length) return;
  if(draft.discInput?.sending || draftDiscount(dep)?.status==="pendiente"){toast("Esperá la autorización o cancelá la solicitud antes de cobrar.","err");return;}
  if (notForSaleNow(dep)) { renderSale(); return; }
  const fare = fareOf(dep.route, dep.idx, draft.to);
  if (["pos","transferencia"].includes(draft.method)&&(!draft.ref||!paymentConfirmed(draft,(fare??num(draft.price))*draft.seats.length-Number(draft.discount?.discount_amount||0)))){toast("Confirmá el pago en el POS o banco e ingresá su referencia antes de emitir.","err");return;}
  if (draft.method === "mp_local" && !draft.ref) { toast("Escribí el número de operación de Mercado Pago.", "err"); return; }
  const typed = num(draft.price);
  if (fare == null && !(typed > 0)) { toast("Escribí el precio del pasaje.", "err"); return; }
  const expectedSeats = [...draft.seats];
  busy = true;
  const go = els.sale.querySelector(".go"); go.disabled = true; setText(go, "Guardando la venta…");
  let r;
  try {
    r = await rpc("bol_sell", {
      p_route: dep.routeId, p_date: dep.date, p_time: dep.time, p_from: dep.idx, p_to: draft.to, p_seats: draft.seats,
      p_people: draft.people.map((p) => ({ name: p.name.trim(), doc: p.doc.trim() })),
      p_price: fare == null ? typed : null, p_method: draft.method, p_ref: draft.ref || "", p_boleteria: null, p_discount: draft.discount?.id || null,
    });
  } catch (e) {
    busy = false; toast(why(e), "err", 6000); await loadDeps(true); renderSale(); return;
  }
  // desde acá la venta YA está guardada y cobrada: nada de lo que pase con la impresión la deshace ni la repite
  busy = false;
  draft = newDraft(dep);
  loadDeps(true); loadDiscounts();
  if (r.pending) await qrFlow(dep, { ...r, expectedSeats });
  else await receipt(dep, r.tickets, { total: r.total, discount: r.discount, expectedSeats });
}

// Comprobante de la venta: desde acá se imprime (y se reimprime) el MISMO boleto. El operador confirma si el papel salió.
async function receipt(dep, tickets, { total, discount, expectedSeats } = {}) {
  if (!Array.isArray(tickets) || !tickets.length || (expectedSeats && (tickets.length !== expectedSeats.length || new Set(tickets.map(t => String(t.seat))).size !== expectedSeats.length || expectedSeats.some(s => !tickets.some(t => String(t.seat) === String(s)))))) {
    toast("La venta quedó guardada. Hay una diferencia con los boletos recibidos: revisá el Historial. No vuelvas a cobrar.", "err", 15000);
    return;
  }
  const count = tickets.length, all = count > 1 ? `los ${count} boletos` : "el boleto";
  const opts = { routeName: `Servicio ${short(dep.route.from)} → ${short(dep.route.to)}`, seller: S.me.name, timesOf };
  const st = h("p", { class: "sold__st", role: "status" }, `Venta guardada y cobrada. Falta imprimir ${all}.`);
  const ask = h("div", { class: "sold__ask", hidden: true }, h("span", {}, `¿Salieron completos ${all}, con nombre y QR?`),
    h("button", { type: "button", class: "btn btn--sm", onclick: () => mark("salio") }, "Sí, todos completos"),
    h("button", { type: "button", class: "btn btn--ghost btn--sm", onclick: () => mark("no_salio") }, "Faltan o están cortados"));
  let prints = 0;
  const pr = h("button", { type: "button", class: "btn btn--primary", onclick: () => doPrint() }, icon("descargar", 16), `Imprimir ${all}`);
  async function doPrint() {
    pr.disabled = true;
    try {
      await rpc("bol_print_log", { p_tickets: tickets.map((t) => t.code), p_kind: "pedido", p_reprint: prints > 0, p_device: EQ.name || DEV_SHORT }).catch(() => {});
      await printTickets(tickets, { ...opts, reprint: prints > 0 });
      prints++; setText(st, "Se abrió el cuadro de impresión. Eso no confirma que el papel haya salido."); ask.hidden = false;
    } catch { setText(st, "No se pudo abrir la impresión en este equipo. La venta está guardada: reimprimí desde el Historial o desde otra PC."); }
    pr.disabled = false; setText(pr, "Imprimir de nuevo");
  }
  async function mark(kind) {
    try { await rpc("bol_print_log", { p_tickets: tickets.map((t) => t.code), p_kind: kind, p_reprint: prints > 1, p_device: EQ.name || DEV_SHORT }); } catch (e) { toast(why(e), "err"); }
    ask.hidden = true; setText(st, kind === "salio" ? `${count} boleto${count === 1 ? "" : "s"}: impresión confirmada.` : "Quedó anotado que no salió. Revisá la impresora y tocá «Imprimir de nuevo».");
  }
  const close = h("button", { type: "button", class: "btn btn--ghost", onclick: () => { ov.remove(); resolve(); } }, "Listo, nueva venta");
  let resolve; const p = new Promise((r) => { resolve = r; });
  const ov = h("div", { class: "modal" }, h("div", { class: "modal__box sold", role: "dialog", "aria-modal": "true", "aria-label": "Venta realizada" },
    h("h3", {}, "Venta realizada"),
    h("p", { class: "sold__t" }, money(total ?? tickets.reduce((a, t) => a + (Number(t.price) || 0), 0)), h("small", {}, ` · ${METHOD[tickets[0].method] || tickets[0].method}${Number(discount) > 0 ? ` · con descuento de ${money(discount)}` : ""}`)),
    h("ul", {}, ...tickets.map((t) => h("li", {}, h("b", {}, `Asiento ${t.seat}`), h("span", {}, `${short(t.from)} → ${short(t.to)}`, h("small", {}, ` · ${t.name && t.name !== "Pasajero" ? t.name : "Nombre no registrado"}`)), h("code", {}, t.code)))),
    tickets.some((t) => t.manual) ? h("p", { class: "hint" }, "Precio escrito a mano: queda marcado así en la caja y en el registro de ventas.") : null,
    st, ask, h("div", { class: "modal__act" }, close, pr)));
  document.body.append(ov);
  if (EQ.autoPrint) doPrint(); else pr.focus();
  return p;
}

// horas de un boleto (sube / llega) según lo publicado en el panel
const timesOf = (t) => ticketTimes((S.content.routes || []).find((r) => r.id === t.route), String(t.date).slice(0, 10), t.time, t.from, t.to);

// QR de Mercado Pago de esta venta: se muestra, se espera el pago (lo confirma el aviso de Mercado Pago) y se emite.
async function qrFlow(dep, sale) {
  const r = await api("/api/pay/create", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: sale.code, method: "mp" }) });
  if (!r.ok || !r.json?.url) {
    await rpc("bol_cancel_pending", { p_code: sale.code }).catch(() => {});
    toast(r.json?.message || "No se pudo generar el QR de Mercado Pago. Cobrá en efectivo o con el Mercado Pago del local.", "err", 7000);
    return;
  }
  const status = h("p", { class: "qr__st", role: "status" }, "Esperando el pago…");
  const left = h("b", { class: "qr__left" });
  let stop = false;
  const close = async (cancel) => {
    stop = true; ov.remove();
    if (cancel) { await rpc("bol_cancel_pending", { p_code: sale.code }).catch(() => {}); toast("Venta cancelada: el asiento volvió a quedar libre.", "ok"); await loadDeps(true); }
  };
  const ov = h("div", { class: "modal" }, h("div", { class: "modal__box qr", role: "dialog", "aria-modal": "true", "aria-label": "Cobro con QR de Mercado Pago" },
    h("h3", {}, "Escaneá con la app de Mercado Pago"),
    h("div", { class: "qr__img", html: qrSvg(r.json.url, 6) }),
    h("p", { class: "qr__amt" }, money(sale.total)), status, h("p", { class: "hint" }, "El asiento queda reservado ", left, "."),
    h("div", { class: "modal__act" }, h("button", { type: "button", class: "btn btn--ghost", onclick: () => close(true) }, "Cancelar venta"))));
  document.body.append(ov);
  const until = Date.parse(sale.expires);
  while (!stop) {
    const s = Math.max(0, Math.round((until - Date.now()) / 1000));
    setText(left, `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} min más`);
    if (s === 0) { setText(status, "Se venció el tiempo para pagar."); await close(true); return; }
    const st = await api(`/api/pay/status?code=${encodeURIComponent(sale.code)}`);
    if (st.json?.state === "confirmada") {
      setText(status, "¡Pago recibido! Emitiendo…");
      try { const x = await rpc("bol_issue", { p_code: sale.code }); if (x.tickets?.length) { await close(false); await receipt(dep, x.tickets, { total: sale.total, expectedSeats: sale.expectedSeats }); return; } }
      catch (e) { setText(status, why(e)); }
    }
    await new Promise((res) => setTimeout(res, 3000));
  }
}

// ---------------------------------------------------------------- mi caja
async function chooseWindow() {
  if (!S.me?.admin || !S.caja) return;
  const current = S.caja.id;
  let windows;
  try { windows = (await rpc("bol_windows_list")).filter(w => w.active && w.id !== S.caja?.window_id); }
  catch (e) { toast(why(e), "err"); return; }
  if (S.caja?.id !== current) return;
  if (!windows.length) { toast("No hay otras ventanillas activas disponibles.", "err"); return; }
  const select = h("select", { "aria-label": "Boletería de destino" }, h("option", { value: "", disabled: true, selected: true }, "Elegí otra boletería"), ...windows.map(w => h("option", { value: w.id }, `${w.boleteria} · ${w.name}`)));
  const dialog = confirmBox(h("div", {}, h("h3", {}, "Cambiar boletería"), h("p", {}, `Caja actual: ${S.me.boleteria}. Para cambiar de ventanilla, primero se cierra esta caja y después se abre la nueva. No se trasladan cobros ni boletos.`), select), "Continuar al cierre", "Cancelar");
  select.focus(); const ok = await dialog;
  if (!ok || S.caja?.id !== current) return;
  const target = windows.find(w => w.id === select.value);
  if (!target) { toast("Elegí la boletería de destino.", "err"); return; }
  pendingWindow = target; S.tab = "caja"; render(); await loadCaja();
}
const kpi = (l, v, s) => h("div", { class: "kpi" }, h("span", { class: "kpi__l" }, l), h("strong", { class: "kpi__v" }, v), s ? h("span", { class: "kpi__s" }, s) : null);
const METHOD = { efectivo: "Efectivo", pos: "POS", mercadopago: "Mercado Pago", transferencia: "Transferencia", tarjeta: "Tarjeta", otro: "Otro" };
function cajaKpis(c) {
  const t = c.totals || {};
  return h("div", { class: "kpis" },
    kpi("Fondo inicial", money(c.opening_float)), kpi("Efectivo esperado", money(t.expected_cash), "fondo + efectivo neto"),
    kpi("Boletos", String(t.tickets ?? 0), t.voided ? `${t.voided} anulado${t.voided === 1 ? "" : "s"}` : "sin anulaciones"),
    kpi("Descuentos", money(t.discounts?.amount || 0), `${t.discounts?.count || 0} venta${t.discounts?.count === 1 ? "" : "s"}`));
}
const byMethod = (t) => h("div", { class: "tbl" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Medio de pago"), h("th", { class: "num" }, "Cobros"), h("th", { class: "num" }, "Devoluciones"), h("th", { class: "num" }, "Neto"))),
  h("tbody", {}, ...Object.entries(t.by_method || {}).map(([m, v]) => h("tr", {}, h("td", {}, METHOD[m] || m), h("td", { class: "num" }, money(v.cobros)), h("td", { class: "num" }, money(v.devoluciones)), h("td", { class: "num" }, h("b", {}, money(v.neto))))))));
function commissionCaja(raw) {
  const c=commissionDetail(raw);
  if(!c)return h("p",{class:"hint"},"Comisiones no disponibles para este informe.");
  const n=Number(c.unknown_issued)+Number(c.unknown_reversed);
  const rows=[...c.issued.map(t=>({key:"Emitido",...t})),...c.reversals.map(t=>({key:"Reversión",...t}))];
  return h("div",{class:"closebox"},h("p",{class:"lbl"},"Comisiones de la caja"),
    h("div",{class:"kpis"},kpi("Registradas",commissionMoney(c.earned)),kpi("Revertidas",commissionMoney(c.reversed)),kpi("Saldo registrado",commissionMoney(c.net_accrued),n?"Parcial: "+n+" por revisar":"No altera efectivo esperado")),
    h("details",{class:"prev"},h("summary",{},"Ver detalle por boleto"),
      ...rows.map(t=>h("p",{class:"hint"},t.key+" · "+t.code+" · asiento "+t.seat+(t.boleteria?" · "+t.boleteria:"")+" · "+commissionTicketLabel(t)))),
    h("p",{class:"hint"},"El saldo de comisiones se registra por separado. No se descuenta de la caja."));
}
async function loadCaja() {
  els.caja.replaceChildren(h("p", { class: "hint" }, "Cargando la caja…"));
  const cajaId = S.caja?.id; if (!cajaId) return;
  let c, list = [];
  try { [c, list] = await Promise.all([rpc("bol_cash_detail", { p_session: cajaId }), rpc("bol_cash_list", { p_user: S.me.user_id })]); }
  catch (e) { els.caja.replaceChildren(h("p", { class: "hint" }, why(e))); return; }
  if (S.caja?.id !== cajaId) return;
  const counted = h("input", { inputmode: "numeric", placeholder: "$", "aria-label": "Efectivo contado" });
  const note = h("input", { placeholder: "Nota (opcional)", "aria-label": "Nota del cierre" });
  const diff = h("b", {});
  counted.addEventListener("input", () => { const d = num(counted.value) - Number(c.totals.expected_cash); setText(diff, counted.value ? (d === 0 ? "sin diferencia" : (d > 0 ? "sobran " : "faltan ") + money(Math.abs(d))) : "—"); });
  const closeBtn = h("button", { type: "button", class: "btn btn--primary", onclick: async () => {
    if (!counted.value) { toast("Escribí cuánto efectivo contaste.", "err"); return; }
    if (!(await confirmBox(`Cerrar la caja con ${money(num(counted.value))} contados. Después no se puede vender con esta caja.${pendingWindow ? " Luego podrás abrir " + pendingWindow.boleteria + " · " + pendingWindow.name + "." : ""}`, "Cerrar caja", "Volver"))) return;
    if (S.caja?.id !== cajaId) return;
    closeBtn.disabled = true;
    let x;
    try { x = await rpc("bol_cash_close", { p_counted: num(counted.value), p_note: note.value }); }
    catch (e) { toast(why(e), "err", 7000); closeBtn.disabled = false; return; }
    const target = pendingWindow; pendingWindow = null;
    toast(`Caja cerrada. Diferencia: ${money(x.difference)}.`, "ok", 6000); S.caja = null; resetWindowDraft();
    await printCashSession(x.id); await openCajaScreen("", target);
  } }, "Cerrar mi caja");
  els.caja.replaceChildren(
    h("header", { class: "caja__head" }, h("div", {}, h("h1", {}, "Mi caja"), h("p", { class: "hint" }, `${c.window} · ${c.user} · abierta ${dayLabel(new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(new Date(c.opened_at)))} a las ${hm(c.opened_at)}`)),
      h("div", {}, cashFormatControl(), h("button", { type: "button", class: "btn btn--ghost", onclick: () => printCashSession(c.id) }, icon("descargar", 16), "Imprimir informe completo"))),
    pendingWindow ? h("div", { class: "closebox switch-notice" }, h("b", {}, `Destino elegido: ${pendingWindow.boleteria} · ${pendingWindow.name}`), h("p", {}, "Contá el efectivo de la caja actual y cerrala para abrir la nueva."), h("button", { type: "button", class: "btn btn--ghost btn--sm", onclick: () => { pendingWindow = null; loadCaja(); } }, "Cancelar cambio")) : null,
    cajaKpis(c), byMethod(c.totals),
    commissionCaja(c.commission),
    h("div", { class: "closebox" }, h("p", { class: "lbl" }, "Cierre del turno"),
      h("label", { class: "recv" }, h("span", {}, "Efectivo contado"), counted, h("span", {}, "Diferencia"), diff), note, closeBtn,
      h("p", { class: "hint" }, "Se cierra tu caja, no la de los demás. Una caja cerrada se puede consultar pero no recibe ventas: para seguir vendiendo, abrí otra.")),
    h("p", { class: "lbl" }, "Boletos de esta caja"), ticketTable(c.tickets, false),
    list.length > 1 ? h("details", { class: "prev" }, h("summary", {}, "Mis cajas anteriores"), h("div", { class: "tbl" }, h("table", {}, h("thead", {}, h("tr", {}, ...["Ventanilla", "Abrió", "Cerró", "Esperado", "Contado", "Diferencia", "Informe"].map((x) => h("th", {}, x)))),
      h("tbody", {}, ...list.filter((x) => !x.open).map((x) => h("tr", {}, h("td", {}, x.window), h("td", {}, `${dm(x.opened_at)} ${hm(x.opened_at)}`), h("td", {}, `${dm(x.closed_at)} ${hm(x.closed_at)}`),
        h("td", { class: "num" }, money(x.expected_cash)), h("td", { class: "num" }, money(x.counted_cash)), h("td", { class: "num" }, money(x.difference)), h("td", {}, h("button", { class: "btn btn--ghost btn--sm", type: "button", onclick: () => printCashSession(x.id) }, "Imprimir")))))))) : null);
}
async function printCashSession(id) {
  try {
    const detail = await rpc("bol_cash_detail", { p_session: id });
    await printCashReport(detail, EQ.cashPaper);
  } catch (e) {
    toast("No se pudo imprimir el informe completo. La caja no se vuelve a cerrar: podés consultar y reimprimir desde Cajas anteriores.", "err", 9000);
  }
}

// ---------------------------------------------------------------- historial
const PRINT = { sin_pedido: ["Sin imprimir", "warn"], pedido: ["Impresión sin confirmar", "warn"], salio: ["Impreso", "ok"], no_salio: ["No salió", "bad"] };
function ticketTable(tickets, actions = true) {
  if (!tickets?.length) return h("div", { class: "empty" }, h("strong", {}, "No hay boletos."));
  const row = (t) => h("tr", { class: t.voided ? "is-void" : "" },
    h("td", { class: "mono" }, `${dm(t.issued_at)} ${hm(t.issued_at)}`, t.seller ? h("small", { class: "sub block" }, t.seller) : null),
    h("td", { class: "mono" }, t.code, h("small", { class: "sub block" }, t.sale + (t.local_ref ? " · " + t.local_ref : ""))),
    h("td", {}, `${t.time} · ${short(t.from)} → ${short(t.to)}`, h("small", { class: "sub block" }, dm(t.date))),
    h("td", { class: "num" }, t.seat),
    h("td", {}, t.name !== "Pasajero" ? t.name : "—", t.doc ? h("small", { class: "sub block" }, "DNI " + docPretty(t.doc)) : null),
    h("td", { class: "num" }, money(t.price), Number(t.discount) > 0 ? h("small", { class: "sub block" }, `desc. ${t.discount_ref || ""} −${money(t.discount)}`) : t.manual ? h("small", { class: "sub block" }, "a mano") : null),
    h("td", {}, t.voided ? h("span", { class: "chip chip--bad", title: t.void_reason }, "Anulado") : h("span", { class: "chip chip--" + PRINT[t.print_state]?.[1] }, PRINT[t.print_state]?.[0] || t.print_state)),
    actions && !t.voided ? h("td", {}, h("span", { class: "acts" },
      h("button", { type: "button", class: "btn btn--ghost btn--sm", onclick: () => reprint(t) }, "Reimprimir"),
      h("button", { type: "button", class: "btn btn--ghost btn--sm", onclick: () => voidTicket(t) }, "Anular"))) : h("td", {}));
  return h("div", { class: "tbl" }, h("table", {}, h("thead", {}, h("tr", {}, ...["Emitido", "Boleto · venta", "Servicio", "Asiento", "Pasajero", "Precio", "Estado", ""].map((x) => h("th", { class: x === "Precio" || x === "Asiento" ? "num" : "" }, x)))), h("tbody", {}, ...tickets.map(row))));
}
async function reprint(t) {
  try {
    const x = await rpc("bol_reprint", { p_ticket: t.code });
    await rpc("bol_print_log", { p_tickets: [x.code], p_kind: "pedido", p_reprint: true, p_device: EQ.name || DEV_SHORT }).catch(() => {});
    try { await printTickets([x], { reprint: true, seller: S.me.name, timesOf }); }
    catch { toast("No se pudo abrir la impresión en este equipo.", "err"); return; }
    const ok = await confirmBox(h("div", {}, h("h3", {}, "¿Salió bien el boleto?"), h("p", {}, `${x.code} · asiento ${x.seat}. Es el mismo boleto: no se cobra de nuevo.`)), "Sí, salió", "No salió");
    await rpc("bol_print_log", { p_tickets: [x.code], p_kind: ok ? "salio" : "no_salio", p_reprint: true, p_device: EQ.name || DEV_SHORT });
    loadHist();
  } catch (e) { toast(why(e), "err"); }
}
async function voidTicket(t) {
  const reason = h("input", { placeholder: "Por ejemplo: el pasajero no viaja", "aria-label": "Motivo" });
  const ok = await confirmBox(h("div", {}, h("h3", {}, `Anular el boleto ${t.code}`), h("p", {}, `Asiento ${t.seat} · ${t.time} · ${money(t.price)}. El asiento vuelve a quedar libre y la devolución sale de tu caja.`), h("label", { class: "field" }, h("span", {}, "Motivo"), reason)), "Anular boleto", "Volver");
  if (!ok) return;
  try { await rpc("bol_void", { p_ticket: t.code, p_reason: reason.value }); toast("Boleto anulado.", "ok"); loadHist(); loadDeps(true); }
  catch (e) { toast(why(e), "err", 6000); }
}
const H = { q: "", from: addDays(todayJ(), -7), to: todayJ() };
async function loadHist() {
  const qIn = h("input", { type: "search", value: H.q, placeholder: "Número de boleto, de venta, nombre o DNI", "aria-label": "Buscar" });
  const f = h("input", { type: "date", value: H.from, "aria-label": "Desde" }), t = h("input", { type: "date", value: H.to, "aria-label": "Hasta" });
  const res = h("div", {}, h("p", { class: "hint" }, "Buscando…"));
  const form = h("form", { class: "histq", onsubmit: (e) => { e.preventDefault(); H.q = qIn.value.trim(); H.from = f.value; H.to = t.value; loadHist(); } }, qIn, f, t, h("button", { class: "btn", type: "submit" }, icon("search", 16), "Buscar"));
  els.hist.replaceChildren(h("header", { class: "caja__head" }, h("div", {}, h("h1", {}, "Historial"), h("p", { class: "hint" }, `Boletos de ${S.me.window}. Reimprimir no genera otra venta ni otro cobro.`))), form, res);
  try { res.replaceChildren(ticketTable(await rpc("bol_history", { p_q: H.q, p_from: H.from, p_to: H.to }))); }
  catch (e) { res.replaceChildren(h("p", { class: "hint" }, why(e))); }
}

// ---------------------------------------------------------------- equipo: impresora y venta sin internet
async function loadEquipo() {
  const paper = h("select", { "aria-label": "Papel", onchange: (e) => { EQ.paper = e.target.value; saveEq(); toast("Listo.", "ok"); } },
    ...[["80", "Térmica de 80 mm"], ["58", "Térmica de 58 mm"], ["a4", "Hoja A4 (impresora común)"]].map(([v, l]) => h("option", { value: v, selected: EQ.paper === v }, l)));
  const auto = h("input", { type: "checkbox", checked: EQ.autoPrint, onchange: (e) => { EQ.autoPrint = e.target.checked; saveEq(); } });
  const name = h("input", { value: EQ.name, placeholder: "Por ejemplo: PC mostrador 1", onchange: (e) => { EQ.name = e.target.value.trim(); saveEq(); } });
  const test = h("button", { type: "button", class: "btn btn--ghost", onclick: () => {
    const sample = { code: "PRUE-BA00-0000", sale: "", route: "", date: todayJ(), time: "00:00", from: "Prueba", to: "Impresora", seat: "00", name: "PRUEBA DE IMPRESORA", doc: "", price: 0, method: "efectivo", boleteria: S.me.boleteria, window: S.me.window, issued_at: new Date().toISOString(), offline: true, local_ref: "PRUEBA — NO ES UN BOLETO" };
    printTickets([sample], {}).catch(() => toast("Este equipo no pudo abrir la impresión.", "err"));
  } }, "Imprimir una prueba");
  const offBox = h("div", {}, h("p", { class: "hint" }, "Cargando…"));
  els.equipo.replaceChildren(
    h("header", { class: "caja__head" }, h("div", {}, h("h1", {}, "Equipo"), h("p", { class: "hint" }, `Configuración de esta PC (identificador ${DEV_SHORT}).`))),
    h("div", { class: "eqgrid" },
      h("section", {}, h("p", { class: "lbl" }, "Impresión"),
        h("p", { class: "hint" }, "La impresora se elige en el cuadro de impresión del sistema (sirve cualquier marca). Acá se ajusta el ancho del papel."),
        h("label", { class: "field" }, h("span", {}, "Papel de los boletos"), paper), cashFormatControl(),
        h("label", { class: "check" }, auto, h("span", {}, "Abrir el cuadro de impresión apenas se cobra")), test,
        h("p", { class: "hint" }, "La venta se guarda y se cobra antes de imprimir. Si el boleto no sale (impresora apagada, sin papel o cuadro cancelado), se reimprime con el mismo número.")),
      h("section", {}, h("p", { class: "lbl" }, "Nombre del equipo"), name, h("p", { class: "lbl" }, "Venta sin internet"), offBox)));
  renderOffline(offBox);
}

// ---------------------------------------------------------------- sin internet: preparar, vender, sincronizar
async function offlineReady() {
  try { const p = await off.kvGet("pkg"); return !!(p && p.enabled && p.device === DEVICE && Date.parse(p.valid_until) > Date.now() && p.quotas?.length); } catch { return false; }
}
async function renderOffline(box) {
  const pkg = await off.kvGet("pkg").catch(() => null);
  const sales = await off.allSales().catch(() => []);
  const pend = sales.filter((s) => s.state === "pendiente");
  const enabled = !!S.cfg.offlineEnabled;
  const st = await off.checkStorage();
  box.replaceChildren(
    h("p", { class: "hint" }, enabled ? "Para un corte de internet: la administración aparta asientos exclusivos para este equipo y este equipo los guarda. Sin conexión solo se venden esos asientos, en efectivo." : "Todavía no está habilitada por la empresa (falta aprobar la prueba con una PC real)."),
    h("p", { class: st.ok ? "hint" : "warn" }, st.ok ? `Guardado local: funciona${st.persisted ? " y el navegador lo conserva" : ""}. ${st.reason}` : `Guardado local: NO funciona en este navegador (${st.reason}). No se puede vender sin internet acá.`),
    h("p", { class: "hint" }, "Atención: borrar los datos del sitio, cambiar de perfil del navegador o perder el equipo puede dejar ventas sin conciliar."),
    h("div", { class: "acts" },
      h("button", { type: "button", class: "btn btn--ghost", onclick: async () => { try { await rpc("bol_device_register", { p_device: DEVICE, p_name: EQ.name || `Equipo ${DEV_SHORT}` }); toast("Equipo registrado en tu ventanilla.", "ok"); } catch (e) { toast(why(e), "err", 6000); } } }, "Registrar este equipo"),
      enabled && st.ok ? h("button", { type: "button", class: "btn", onclick: async () => {
        try { const p = await rpc("bol_offline_package", { p_device: DEVICE }); p.routes = S.content.routes; await off.kvSet("pkg", p); toast(`Preparado: ${p.quotas.length} salida(s) con asientos apartados, válido hasta las ${hm(p.valid_until)}.`, "ok", 6000); renderOffline(box); }
        catch (e) { toast(why(e), "err", 6000); }
      } }, "Preparar para cortes de internet") : null,
      pend.length ? h("button", { type: "button", class: "btn", onclick: () => syncOffline(false).then(() => renderOffline(box)) }, `Subir ${pend.length} venta(s) pendiente(s)`) : null),
    pkg ? h("p", { class: "hint" }, `Preparado ${dm(pkg.prepared_at)} ${hm(pkg.prepared_at)} · válido hasta ${dm(pkg.valid_until)} ${hm(pkg.valid_until)} · ${pkg.quotas.length} salida(s).`) : null,
    pkg?.quotas?.length ? h("ul", { class: "offq" }, ...pkg.quotas.map((q) => {
      const mine = sales.filter((s) => s.quota === q.id);
      return h("li", {}, `${q.time} del ${dm(q.date)} · ${short(q.from_name)} → ${short(q.to_name)} · asientos ${q.seats.join(", ")} · vendidos sin internet: ${mine.length}`,
        h("button", { type: "button", class: "btn btn--ghost btn--sm", onclick: async () => {
          if (mine.some((s) => s.state === "pendiente")) { toast("Primero subí las ventas pendientes.", "err"); return; }
          try { const r = await rpc("bol_offline_reconcile", { p_quota: q.id, p_sales: mine.map((s) => s.id) }); toast(`Cupo conciliado. Volvieron a la venta: ${r.released_seats.join(", ") || "ninguno"}.`, "ok", 6000); }
          catch (e) { toast(why(e), "err", 7000); }
        } }, "Conciliar el cupo"));
    })) : null,
    sales.length ? h("ul", { class: "offq" }, ...sales.map((s) => h("li", {}, `${s.local_ref} · asiento ${s.seat} · ${money(s.price)} · `, h("b", {}, s.state === "pendiente" ? "pendiente de subir" : s.state === "registrada" ? `registrada (${s.ticket})` : `para revisar: ${s.reason}`)))) : null);
}

// Sube las ventas hechas sin internet. Reintentar es seguro: la base reconoce cada venta por su identificador.
async function syncOffline(quiet) {
  let pend;
  try { pend = (await off.allSales()).filter((s) => s.state === "pendiente"); } catch { return; }
  if (els.pend) { els.pend.hidden = !pend.length; setText(els.pend, `${pend.length} venta(s) sin subir`); }
  if (!pend.length || !sb) return;
  try {
    const res = await rpc("bol_offline_sync", { p_device: DEVICE, p_sales: pend.map(({ id, local_ref, quota, seat, name, doc, method, price, sold_at, seller, caja }) => ({ id, local_ref, quota, seat, name, doc, method, price, sold_at, seller, caja })) });
    for (const r of res) await off.updateSale(r.id, { state: r.status, ticket: r.ticket, sale: r.sale, reason: r.reason || "" });
    const rev = res.filter((r) => r.status === "revision").length;
    toast(`Ventas sin internet subidas: ${res.length - rev} registradas${rev ? `, ${rev} para revisar` : ""}.`, rev ? "err" : "ok", 7000);
    if (els.pend) els.pend.hidden = true;
  } catch (e) { if (!quiet) toast(why(e), "err", 6000); }
}

// Pantalla sin conexión: solo los asientos del cupo de este equipo, con la configuración del coche que se guardó.
async function offlineMode() {
  S.offline = true;
  const pkg = await off.kvGet("pkg");
  const render = async () => {
    const sales = await off.allSales();
    const soldHere = new Set(sales.map((s) => `${s.quota}|${s.seat}`));
    const pend = sales.filter((s) => s.state === "pendiente").length;
    const quotas = pkg.quotas.map((q) => ({ ...q, left: q.seats.filter((s) => !soldHere.has(`${q.id}|${s}`)) }));
    app.replaceChildren(h("div", { class: "erp bol" },
      h("header", { class: "top top--off" }, h("img", { class: "top__logo", src: "/img/logo-panamericano-vector.svg", alt: "Panamericano" }),
        h("div", { class: "top__who" }, h("span", {}, "Sin conexión"), h("strong", {}, pkg.window)),
        h("div", { class: "top__me" }, h("span", {}, `${pkg.seller_name} · ${pend} venta(s) pendiente(s) de subir`))),
      h("main", { class: "bol__main bol__main--off" }, h("section", { class: "sale" },
        h("p", { class: "warn" }, `Sin conexión. Solo se venden los asientos apartados para este equipo, en ${pkg.methods.join(", ")}. Cada venta queda guardada en esta PC y se sube cuando vuelve internet. Sesión válida hasta ${dm(pkg.valid_until)} ${hm(pkg.valid_until)}.`),
        ...quotas.map((q) => offlineQuota(q, pkg, render))))));
  };
  await render();
  window.addEventListener("online", () => { toast("Volvió internet: subiendo las ventas…", "ok"); setTimeout(() => location.reload(), 1500); });
}
function offlineQuota(q, pkg, rerender) {
  if (!q.left.length) return h("div", { class: "empty" }, h("strong", {}, `${q.time} del ${dm(q.date)}: cupo agotado.`));
  if (!(q.fare > 0)) return h("div", { class: "empty" }, h("strong", {}, `${q.time} del ${dm(q.date)}: sin tarifa publicada, no se vende sin conexión.`));
  const seat = h("select", { "aria-label": "Asiento" }, ...q.left.map((s) => h("option", { value: s }, `Asiento ${s}${q.map?.pos?.[s] ? " · " + q.map.pos[s] : ""}${q.map?.floor?.[s] ? " · " + q.map.floor[s] : ""}`)));
  const name = h("input", { placeholder: "Nombre y apellido (opcional)" }), doc = h("input", { placeholder: "DNI (opcional)", inputmode: "numeric" });
  const route = (pkg.routes || []).find((r) => r.id === q.route);
  const board = route ? ticketTimes(route, String(q.date).slice(0, 10), q.time, q.from_name, q.to_name).board : null;
  const cutoffDep = { date: String(q.date).slice(0, 10), time: q.time, board };
  if (notForSaleNow(cutoffDep)) return h("div", { class: "empty" }, h("strong", {}, q.time + " del " + dm(q.date) + ": ya salió."));
  const btn = h("button", { type: "button", class: "btn btn--primary", onclick: async () => {
    if (notForSaleNow(cutoffDep)) { rerender(); return; }
    btn.disabled = true;
    try {
      const rec = await off.addSale({ id: crypto.randomUUID(), quota: q.id, seat: seat.value, name: name.value.trim(), doc: doc.value.trim(), method: "efectivo", price: Number(q.fare),
        sold_at: new Date().toISOString(), seller: pkg.seller, caja: pkg.caja, device: pkg.device }, pkg.device.replace(/-/g, "").slice(0, 4).toUpperCase());
      // recién guardada (y releída) se imprime; si no hay impresora queda guardada igual y se reimprime desde la pantalla
      const t = { code: rec.local_ref, local_ref: rec.local_ref, offline: true, sale: "", route: q.route, date: q.date, time: q.time, from: q.from_name, to: q.to_name, seat: rec.seat,
        name: rec.name || "Pasajero", doc: rec.doc, price: rec.price, method: "efectivo", boleteria: pkg.boleteria, window: pkg.window, issued_at: rec.saved_at };
      toast(`Venta guardada en el equipo: ${rec.local_ref}.`, "ok", 5000);
      try { await printTickets([t], { seller: pkg.seller_name, timesOf: (x) => (route ? ticketTimes(route, String(x.date).slice(0, 10), x.time, x.from, x.to) : {}) }); } catch { toast("No se pudo imprimir: la venta quedó guardada.", "err"); }
      rerender();
    } catch (e) { toast(String(e?.message || e), "err", 8000); btn.disabled = false; }
  } }, `Cobrar ${money(q.fare)} en efectivo y emitir`);
  return h("div", { class: "offsale" }, h("h2", {}, `${short(q.from_name)} → ${short(q.to_name)}`),
    h("p", { class: "hint" }, `Servicio de las ${q.time} del ${dm(q.date)}${board ? ` · sube ${dm(board.date)} ${board.time}` : ""} · quedan ${q.left.length} asiento(s) del cupo`), seat, name, doc, btn);
}

boot();


