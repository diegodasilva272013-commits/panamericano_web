// A bordo: la app del guarda, en el celular. Elige su viaje y desde ahí:
//  · Vender: ve los asientos que quedan libres en ese momento, asigna uno y cobra (efectivo o Mercado Pago). Queda vendido al
//    instante en la web y en todas las boleterías (es la misma base y la misma regla que impide vender dos veces un asiento).
//  · Pasajeros: quién sube en cada parada, y marca a cada uno cuando sube.
//  · Controlar: escanea el QR del boleto (o escribe el código, o el de una reserva de la web) y ve si es válido.
//  · Avisos: informa demoras, cortes, desvíos, accidentes o si el coche está averiado o detenido; lo ven los pasajeros en /envivo.
//  · Caja: lo que vendió él.
//  · Sin señal se vende igual: la venta queda guardada en el celular (y el asiento marcado como ocupado) y se sube sola
//    cuando vuelve la señal; ahí se emite el boleto real. Si mientras tanto ese asiento se vendió en otro lado, la base le da
//    al pasajero otro libre del mismo tramo y la app lo avisa.
import { createClient } from "@supabase/supabase-js";
import { SUPABASE } from "../scripts/config.js";
import { mergeContent, stopInfo } from "../scripts/data.js";
import { DEFAULT_CONTENT } from "../content/defaults.js";
import { h, icon, toast, confirmBox } from "../admin/ui.js";
import { busFor, freeIn, fareOf, ticketTimes, money, short, docPretty, stopsOf } from "../boleteria/model.js";
import { printTickets, qrSvg, verifyUrl } from "../boleteria/ticket.js";
import { createQrCamera } from "./qr-camera.js";
import { activeTrips, currentStop, servedStops, destsFrom, passTime, byStop, sourceLabel } from "./model.js";

const STAFF_DOMAIN = "boleteria.panamericano.app";
const TZ = "America/Argentina/Jujuy";
const POLL_MS = 12000, TRIP_KEY = "pm-guarda-viaje";
const app = document.getElementById("app");
const sb = SUPABASE.url && SUPABASE.anonKey ? createClient(SUPABASE.url, SUPABASE.anonKey, { auth: { persistSession: true, autoRefreshToken: true, storageKey: "pm-guarda-auth" } }) : null;
const setText = (n, t) => { if (n.textContent !== t) n.textContent = t; };
const clock = (ms) => new Intl.DateTimeFormat("es-AR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms));
const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60_000); return m < 1 ? "recién" : m < 60 ? `hace ${m} min` : `hace ${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`; };
const store = { get: (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } }, set: (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch { /* sin almacenamiento */ } } };
const jget = (k, d) => { try { return JSON.parse(store.get(k)) ?? d; } catch { return d; } };
const jset = (k, v) => store.set(k, v == null ? "" : JSON.stringify(v));
const isNet = (e) => /fetch|network|Failed|abort|Load failed/i.test(String(e?.message || e || ""));
// ventas hechas sin señal, esperando subir (quedan en el celular aunque se cierre la app)
const QKEY = "pm-guarda-cola", CKEY = (k) => "pm-guarda-cache-" + k;
const queue = () => jget(QKEY, []);
const setQueue = (q) => jset(QKEY, q);

function why(e) {
  const m = String(e?.message || e || "");
  const x = /^([A-Z_]+):(.*)$/s.exec(m);
  if (x) return x[1] === "SEAT_TAKEN" ? `El asiento ${x[2]} se acaba de vender en otro lado. Elegí otro.` : x[2].trim();
  if (/fetch|network|Failed|abort/i.test(m)) return "No hay señal. Esperá a tener conexión y probá de nuevo.";
  if (/PGRST202|does not exist|Could not find the function/i.test(m)) return "Falta activar la app del guarda en la base (correr los archivos supabase/actualizar-2026-12-03*.sql).";
  return "No se pudo completar. Probá de nuevo.";
}
async function rpc(fn, args = {}) { const { data, error } = await sb.rpc(fn, args); if (error) throw new Error(error.message); return data; }
async function api(path, init = {}) { try { const r = await fetch(path, init); let json = null; try { json = await r.json(); } catch { /* sin cuerpo */ } return { ok: r.ok, status: r.status, json }; } catch { return { ok: false, status: 0, json: null }; } }

// ---------------------------------------------------------------- estado
const S = { me: null, content: null, trip: null, from: 0, tab: "vender", info: null, manifest: null, notices: [], mp: false, online: navigator.onLine, at: 0 };
let draft = null;
const newDraft = () => ({ to: null, seats: [], people: [], price: "", method: "efectivo", received: "", ref: "" });

// ---------------------------------------------------------------- entrar
function loginScreen(msg = "") {
  stopScan();
  const user = h("input", { id: "u", autocomplete: "username", required: true, autocapitalize: "none", spellcheck: "false" });
  const pass = h("input", { id: "p", type: "password", autocomplete: "current-password", required: true });
  const err = h("p", { class: "login__err", role: "alert" }, msg);
  const btn = h("button", { class: "btn btn--primary", type: "submit" }, "Entrar");
  const form = h("form", { class: "login", onsubmit: async (e) => {
    e.preventDefault(); btn.disabled = true; setText(err, "");
    const u = user.value.trim().toLowerCase(), email = u.includes("@") ? u : `${u}@${STAFF_DOMAIN}`;
    const { error } = await sb.auth.signInWithPassword({ email, password: pass.value });
    btn.disabled = false;
    if (error) { setText(err, /invalid/i.test(error.message) ? "Usuario o contraseña incorrectos." : "No se pudo entrar. Revisá la señal."); pass.select(); return; }
    boot();
  } }, h("label", { for: "u" }, "Usuario"), user, h("label", { for: "p" }, "Contraseña"), pass, err, btn);
  app.replaceChildren(h("main", { class: "gd-entry" },
    h("img", { src: "/img/logo-panamericano-vector.svg", alt: "Panamericano de Jujuy S.A.", class: "gd-entry__logo" }),
    h("h1", {}, "A bordo"), h("p", { class: "gd-entry__sub" }, "Para el guarda o ayudante del chofer: vender en el coche, controlar boletos y avisar demoras."),
    form));
  user.focus();
}

async function boot() {
  if (!sb) { app.replaceChildren(h("main", { class: "gd-entry" }, h("h1", {}, "Falta conectar la base de datos."))); return; }
  const { data } = await sb.auth.getSession();
  if (!data.session) return loginScreen();
  const cached = jget("pm-guarda-yo", null);
  try { S.me = await rpc("bol_me"); jset("pm-guarda-yo", { ...S.me, uid: data.session.user.id }); }
  catch (e) {
    // sin señal al abrir: se sigue con lo último que se guardó de este mismo usuario
    if (isNet(e) && cached?.uid === data.session.user.id) S.me = cached;
    else { await sb.auth.signOut(); return loginScreen(why(e)); }
  }
  if (S.me.role === "boleteria") { await sb.auth.signOut(); return loginScreen("Tu usuario es de boletería: entrá en /boleteria. Para vender a bordo, la administración tiene que darte usuario de guarda o ayudante."); }
  let remote = null;
  try { const { data: row, error } = await sb.from("site_content").select("data").eq("id", "main").maybeSingle(); if (!error && row?.data) { remote = row.data; jset("pm-guarda-contenido", remote); } } catch { /* sin señal */ }
  S.content = mergeContent(structuredClone(DEFAULT_CONTENT), remote || jget("pm-guarda-contenido", {}));
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("/sw-guarda.js", { scope: "/guarda" }).catch(() => {});
  api("/api/pay/config").then((r) => { S.mp = !!r.json?.mp; if (S.trip) render(); });
  addEventListener("online", () => { S.online = true; syncQueue().then(() => refresh()); });
  addEventListener("offline", () => { S.online = false; render(); });
  const saved = store.get(TRIP_KEY), trips = activeTrips(S.content.routes, Date.now());
  const t = trips.find((x) => x.key === saved);
  if (t) openTrip(t); else pickTrip();
  setInterval(() => { if (S.trip && !document.hidden && !document.querySelector(".modal")) syncQueue().then(() => refresh(true)); }, POLL_MS);
  syncQueue();
}

// ---------------------------------------------------------------- elegir el viaje
function pickTrip() {
  stopScan();
  S.trip = null;
  const trips = activeTrips(S.content.routes, Date.now());
  const item = (t) => h("button", { type: "button", class: "gd-trip", onclick: () => openTrip(t) },
    h("span", { class: "gd-trip__t" }, t.time, t.date !== todayIso() ? h("small", {}, "ayer") : null),
    h("span", { class: "gd-trip__r" }, h("strong", {}, `${short(t.route.from)} → ${short(String(t.route.to).replace(/\*$/, ""))}`),
      h("small", {}, t.state === "por_salir" ? `sale en ${Math.max(1, Math.round((t.dep - Date.now()) / 60_000))} min` : t.state === "en_viaje" ? `en viaje · llega ${clock(t.end)}` : "llegando")),
    icon("arrow", 18));
  app.replaceChildren(h("div", { class: "gd" },
    topBar(),
    h("main", { class: "gd-main" },
      h("h1", { class: "gd-h1" }, "¿En qué viaje estás?"),
      h("p", { class: "gd-hint" }, "Viajes de ahora: los que salen en las próximas 3 horas y los que están en camino."),
      trips.length ? h("div", { class: "gd-trips" }, ...trips.map(item)) : h("div", { class: "gd-empty" }, h("strong", {}, "No hay viajes en curso ahora."), h("p", {}, "Aparecen acá desde 3 horas antes de la salida.")))));
}
const todayIso = () => new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(new Date());

function openTrip(t) {
  stopScan();
  S.trip = t; lastCheck = null; store.set(TRIP_KEY, t.key);
  S.from = currentStop(t, Date.now());
  const c = jget(CKEY(t.key), null);
  S.info = c?.info || null; S.manifest = c?.manifest || null; S.at = c?.at || 0; S.notices = [];
  draft = newDraft();
  shell(); refresh();
}

// ---------------------------------------------------------------- armado
let els = {};
function topBar() {
  return h("header", { class: "gd-top" },
    h("img", { src: "/img/logo-panamericano-vector.svg", alt: "Panamericano", class: "gd-top__logo" }),
    h("span", { class: "gd-top__who" }, h("small", {}, "A bordo"), h("b", {}, S.me?.name || "")),
    h("button", { type: "button", class: "gd-top__out", onclick: async () => { stopScan(); await sb.auth.signOut(); store.set(TRIP_KEY, ""); location.reload(); } }, icon("logout", 18), h("span", { class: "sr" }, "Salir")));
}

const TABS = [["vender", "Vender", "reservas"], ["pasajeros", "Pasajeros", "users"], ["controlar", "Controlar", "check"], ["avisos", "Avisos", "alert"], ["caja", "Caja", "coin"]];
function shell() {
  const t = S.trip;
  els = {
    net: h("p", { class: "gd-net", role: "status", hidden: true }),
    where: h("select", { class: "gd-where__sel", "aria-label": "Parada por la que va el coche", onchange: (e) => { S.from = Number(e.target.value); draft = newDraft(); render(); } }),
    body: h("main", { class: "gd-main" }),
    nav: h("nav", { class: "gd-nav", "aria-label": "Secciones" }, ...TABS.map(([k, l, ic]) => h("button", { type: "button", "data-t": k, onclick: () => { S.tab = k; render(); if (k === "caja") loadCaja(); } }, icon(ic, 22), h("span", {}, l)))),
  };
  app.replaceChildren(h("div", { class: "gd" }, topBar(),
    h("section", { class: "gd-trip-head" },
      h("div", { class: "gd-trip-head__r" },
        h("strong", {}, `${t.time} · ${short(t.route.from)} → ${short(String(t.route.to).replace(/\*$/, ""))}`),
        h("button", { type: "button", class: "gd-link", onclick: pickTrip }, "Cambiar viaje")),
      h("label", { class: "gd-where" }, icon("pin", 18), h("span", {}, "Va por"), els.where)),
    els.net, els.body, els.nav));
  render();
}

async function refresh(quiet = false) {
  const t = S.trip; if (!t) return;
  const args = { p_route: t.routeId, p_date: t.date, p_time: t.time };
  const [info, man, nots] = await Promise.all([
    sb.rpc("trip_info", args).then((r) => r.data, () => null),
    sb.rpc("guard_manifest", args).then((r) => (r.error ? null : r.data), () => null),
    sb.rpc("notice_list", { p_days: 2 }).then((r) => r.data || [], () => []),
  ]);
  // la señal se mide de verdad: con señal débil el celular dice "conectado" aunque no llegue nada
  S.online = !!info || (navigator.onLine && S.online && !!man);
  if (info) { S.info = info; S.at = Date.now(); }
  if (man) S.manifest = man;
  if (info || man) jset(CKEY(t.key), { info: S.info, manifest: S.manifest, at: S.at });
  S.notices = nots.filter((n) => n.route === t.routeId && (!n.time || n.time === t.time) && (!n.date || String(n.date).slice(0, 10) === t.date));
  // si el asiento elegido se vendió en otro lado mientras tanto, se avisa
  if (draft?.seats.length && S.info && draft.to != null) {
    const lost = draft.seats.filter((s) => !freeIn(S.info.taken, s, S.from, draft.to));
    if (lost.length) { toast(`El asiento ${lost.join(", ")} se vendió en otro lado. Elegí otro.`, "err", 5000); draft.seats = draft.seats.filter((s) => !lost.includes(s)); }
  }
  // el refresco automático no pisa lo que el guarda está haciendo (escribiendo, con la cámara abierta o en la caja)
  if (quiet && (S.tab === "controlar" || S.tab === "caja" || document.activeElement?.closest?.("input,textarea,select"))) { paintBadge(); return; }
  render();
}

// ---------------------------------------------------------------- pintar
function render() {
  stopScan();
  if (!S.trip || !els.body) return;
  paintNet();
  const served = servedStops(S.trip).filter((s) => s.idx < stopsOf(S.trip.route).length - 1);
  if (!served.some((s) => s.idx === S.from)) S.from = served.filter((s) => s.idx <= S.from).at(-1)?.idx ?? 0;
  els.where.replaceChildren(...served.map((s) => h("option", { value: s.idx, selected: s.idx === S.from }, `${short(s.name)}${passTime(S.trip, s.idx) ? " · " + passTime(S.trip, s.idx) : ""}`)));
  els.nav.querySelectorAll("button").forEach((b) => { const on = b.dataset.t === S.tab; b.classList.toggle("is-on", on); b.setAttribute("aria-current", on ? "page" : "false"); });
  paintBadge();
  if (S.tab === "vender") renderSell();
  else if (S.tab === "pasajeros") renderManifest();
  else if (S.tab === "controlar") renderCheck();
  else if (S.tab === "avisos") renderNotices();
}

function paintBadge() { const n = S.notices.filter((x) => x.active).length, b = els.nav?.querySelector('[data-t="avisos"]'); if (b) b.dataset.n = n ? String(n) : ""; }

// ---------------------------------------------------------------- vender
function renderSell() {
  const t = S.trip, a = S.from, info = S.info;
  if (!info) { els.body.replaceChildren(h("p", { class: "gd-hint" }, "Cargando los asientos…")); return; }
  if (info.closed) { els.body.replaceChildren(h("div", { class: "gd-empty" }, h("strong", {}, "Esta salida está cerrada."), h("p", {}, "La cerró la administración."))); return; }
  const dests = destsFrom(t, a);
  if (!dests.length) { els.body.replaceChildren(h("div", { class: "gd-empty" }, h("strong", {}, "El coche ya está llegando al final del recorrido."))); return; }
  if (draft.to == null || !dests.some((d) => d.idx === draft.to)) { draft.to = dests.at(-1).idx; draft.seats = []; }
  const b = draft.to, st = stopsOf(t.route);
  // pisos del coche de esta salida: los manda la base (coche asignado o plano general); si el celular tiene guardada una
  // versión vieja sin mapa, el plano general del servicio
  const mapFl = (info.map?.floors || []).filter((f) => (f.rows || []).length);
  const floors = mapFl.length ? mapFl : [{ name: "", rows: busFor(t.route, S.content.buses)?.rows || [] }];
  const taken = takenNow();
  const free = floors.flatMap((f) => f.rows.flat()).filter((s) => s != null && String(s).trim() !== "").map(String).filter((s) => freeIn(taken, s, a, b));
  draft.seats = draft.seats.filter((s) => free.includes(s));
  const fare = fareOf(t.route, a, b);
  const typed = Number(String(draft.price).replace(/\./g, "").replace(",", ".")) || 0;
  const unit = fare ?? typed, total = unit * draft.seats.length;

  const head = h("div", { class: "gd-free" }, h("b", {}, String(free.length)), h("span", {}, `asiento${free.length === 1 ? "" : "s"} libre${free.length === 1 ? "" : "s"} de ${short(st[a])} a ${short(st[b])}`),
    h("small", {}, `actualizado ${clock(S.at || Date.now())}`));
  const destsEl = h("div", { class: "gd-chips", role: "radiogroup", "aria-label": "Hasta dónde viaja" }, ...dests.map((d) => {
    const f = fareOf(t.route, a, d.idx);
    return h("button", { type: "button", role: "radio", "aria-checked": String(d.idx === b), class: d.idx === b ? "is-on" : "", onclick: () => { draft.to = d.idx; draft.seats = []; renderSell(); } },
      h("strong", {}, short(d.name)), h("small", {}, [d.arrive ? d.arrive.time : "", f != null ? money(f) : "sin tarifa"].filter(Boolean).join(" · ")));
  }));
  const coach = info.map?.status === "asignado" && info.map.coach ? `Coche ${info.map.coach} · ${info.map.capacity} asientos` : null;
  const plan = h("div", { class: "gd-plan", role: "group", "aria-label": "Asientos" }, h("span", { class: "gd-plan__front" }, coach ? `Frente · ${coach}` : "Frente"),
    ...floors.flatMap((f) => [floors.length > 1 && f.name ? h("span", { class: "gd-plan__front" }, f.name) : null, ...f.rows.map((row) => h("div", { class: "gd-plan__row" }, ...row.map((s) => {
      if (s == null || String(s).trim() === "") return h("span", { class: "gd-plan__gap" });
      const sx = String(s), ok = free.includes(sx), on = draft.seats.includes(sx);
      return h("button", { type: "button", class: "gd-seat" + (on ? " is-on" : "") + (ok ? "" : " is-taken"), disabled: !ok, "aria-pressed": String(on), "aria-label": `Asiento ${sx}${ok ? ", libre" : ", ocupado"}`,
        onclick: () => { draft.seats = on ? draft.seats.filter((x) => x !== sx) : [...draft.seats, sx]; renderSell(); } }, sx);
    })))]));
  draft.people = draft.seats.map((s, i) => draft.people[i] || { name: "", doc: "" });
  const pax = draft.seats.length ? h("div", { class: "gd-pax" }, h("p", { class: "gd-lbl" }, "Pasajero ", h("small", {}, "(opcional)")),
    ...draft.seats.map((s, i) => h("div", { class: "gd-pax__row" }, h("span", { class: "gd-pax__seat" }, s),
      h("input", { placeholder: "Nombre y apellido", value: draft.people[i].name, autocomplete: "off", "aria-label": `Nombre del asiento ${s}`, oninput: (e) => { draft.people[i].name = e.target.value; } }),
      h("input", { placeholder: "DNI", inputmode: "numeric", value: draft.people[i].doc, autocomplete: "off", "aria-label": `DNI del asiento ${s}`, oninput: (e) => { draft.people[i].doc = e.target.value.replace(/[^\dA-Za-z.-]/g, ""); } })))) : null;
  const price = fare != null
    ? h("p", { class: "gd-price" }, h("span", {}, `${money(fare)} × ${draft.seats.length || 0}`), h("b", {}, money(total)))
    : h("label", { class: "gd-price gd-price--manual" }, h("span", {}, "Sin tarifa publicada: precio por asiento"),
        h("input", { inputmode: "numeric", placeholder: "$", value: draft.price, oninput: (e) => { draft.price = e.target.value.replace(/[^\d.,]/g, ""); e.target.value = draft.price; upd(); } }),
        h("small", {}, "Queda registrado como precio escrito a mano, con tu nombre."));
  const methods = [["efectivo", "Efectivo"], ["mp_qr", "QR Mercado Pago"], ["mp_local", "Mercado Pago (n° de operación)"]];
  const pay = h("div", { class: "gd-chips gd-chips--pay", role: "radiogroup", "aria-label": "Cómo paga" }, ...methods.map(([k, l]) =>
    h("button", { type: "button", role: "radio", "aria-checked": String(draft.method === k), class: draft.method === k ? "is-on" : "", disabled: k === "mp_qr" && !S.mp,
      title: k === "mp_qr" && !S.mp ? "Mercado Pago todavía no está activado" : "", onclick: () => { draft.method = k; renderSell(); } }, l)));
  const change = h("b", { class: "gd-change" });
  const extra = draft.method === "efectivo"
    ? h("label", { class: "gd-recv" }, h("span", {}, "Te da"), h("input", { inputmode: "numeric", placeholder: "$", value: draft.received, oninput: (e) => { draft.received = e.target.value.replace(/[^\d]/g, ""); e.target.value = draft.received; upd(); } }), h("span", {}, "Vuelto"), change)
    : draft.method === "mp_local"
      ? h("label", { class: "gd-recv" }, h("span", {}, "N° de operación"), h("input", { inputmode: "numeric", value: draft.ref, placeholder: "del comprobante de Mercado Pago", oninput: (e) => { draft.ref = e.target.value.trim(); upd(); } }))
      : h("p", { class: "gd-hint" }, "Aparece un QR en la pantalla: el pasajero lo paga con su celular y el boleto sale cuando el pago entra.");
  const go = h("button", { type: "submit", class: "btn btn--primary gd-go" });
  function upd() {
    const u = fare ?? (Number(String(draft.price).replace(/\./g, "").replace(",", ".")) || 0), tot = u * draft.seats.length;
    const off = !S.online;
    setText(go, !draft.seats.length ? "Tocá un asiento libre" : !(u > 0) ? "Escribí el precio" : draft.method === "mp_local" && !draft.ref ? "Escribí el n° de operación" : off && draft.method === "mp_qr" ? "Sin señal: cobrá en efectivo" : off ? `Cobrar ${money(tot)} sin señal` : `Cobrar ${money(tot)}`);
    const r = Number(draft.received) || 0;
    setText(change, r ? (r >= tot ? money(r - tot) : "falta " + money(tot - r)) : "—");
    change.classList.toggle("is-bad", r > 0 && r < tot);
    go.disabled = !draft.seats.length || !(tot > 0) || (draft.method === "mp_local" && !draft.ref) || (!S.online && draft.method === "mp_qr");
  }
  upd();
  const form = h("form", { class: "gd-sell", onsubmit: (e) => { e.preventDefault(); sell(); } },
    head, h("p", { class: "gd-lbl" }, `Sube en ${short(st[a])} · ¿hasta dónde viaja?`), destsEl, plan,
    h("p", { class: "gd-legend" }, h("i", { class: "sw sw--free" }), "libre", h("i", { class: "sw sw--on" }), "elegido", h("i", { class: "sw sw--taken" }), "ocupado"),
    pax, price, h("p", { class: "gd-lbl" }, "Cómo paga"), pay, extra, go);
  els.body.replaceChildren(form);
}

let busy = false;
async function sell() {
  if (busy || !draft.seats.length) return;
  const t = S.trip, a = S.from, b = draft.to, fare = fareOf(t.route, a, b);
  const typed = Number(String(draft.price).replace(/\./g, "").replace(",", ".")) || 0;
  if (fare == null && !(typed > 0)) { toast("Escribí el precio del pasaje.", "err"); return; }
  busy = true;
  const go = els.body.querySelector(".gd-go"); if (go) { go.disabled = true; setText(go, "Cobrando…"); }
  const args = { p_route: t.routeId, p_date: t.date, p_time: t.time, p_from: a, p_to: b, p_seats: draft.seats,
    p_people: draft.people.map((p) => ({ name: p.name.trim(), doc: p.doc.trim() })), p_price: fare == null ? typed : null, p_method: draft.method, p_ref: draft.ref || "" };
  try {
    if (!S.online && draft.method !== "mp_qr") await soldOffline(args, fare ?? typed);
    else {
      try {
        const r = await rpc("bol_sell", { ...args, p_boleteria: null });
        if (r.pending) await qrFlow(r); else await sold(r.tickets);
      } catch (e) {
        if (isNet(e) && draft.method !== "mp_qr") { S.online = false; await soldOffline(args, fare ?? typed); }
        else throw e;
      }
    }
  } catch (e) { toast(why(e), "err", 6000); }
  finally { busy = false; if (S.online) refresh(); else render(); }
}

// asientos ocupados ahora: los de la base + los vendidos sin señal en este celular para este viaje
function takenNow() {
  const k = S.trip.key, mine = queue().filter((q) => q.trip === k).flatMap((q) => q.args.p_seats.map((seat) => ({ seat, from: q.args.p_from, to: q.args.p_to })));
  return [...(S.info?.taken || []), ...mine];
}

function paintNet() {
  if (!els.net) return;
  const q = queue(), bad = q.filter((x) => x.error);
  const parts = [];
  if (!S.online) parts.push("Sin señal: se vende igual. Las ventas quedan guardadas en el celular y se suben solas cuando vuelve la señal.");
  if (q.length) parts.push(`${q.length} venta${q.length === 1 ? "" : "s"} esperando señal para subirse.`);
  if (bad.length) parts.push(`${bad.length} no se pudo subir: ${bad[0].error} (mirá la Caja).`);
  els.net.hidden = !parts.length;
  els.net.dataset.k = !S.online ? "off" : bad.length ? "bad" : "wait";
  setText(els.net, parts.join(" "));
}

// Venta sin señal: se guarda en el celular con un número propio y el asiento queda ocupado acá mismo.
async function soldOffline(args, unit) {
  const local = `cel-${String(S.me.user_id || "x").slice(0, 8)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const st = stopsOf(S.trip.route);
  const item = { local, trip: S.trip.key, args, sold_at: new Date().toISOString(), total: unit * args.p_seats.length, from: st[args.p_from], to: st[args.p_to], label: `${S.trip.time} · ${short(S.trip.route.from)} → ${short(S.trip.route.to)}` };
  setQueue([...queue(), item]);
  draft = newDraft(); paintNet();
  await confirmBox(h("div", { class: "gd-sold" },
    h("h3", {}, "Vendido sin señal"), h("p", { class: "gd-sold__t" }, money(item.total), h("small", {}, ` · ${args.p_method === "efectivo" ? "Efectivo" : "Mercado Pago"}`)),
    ...args.p_seats.map((seat, i) => h("div", { class: "gd-tk gd-tk--off" },
      h("div", { class: "gd-tk__seat" }, h("small", {}, "Asiento"), h("b", {}, seat)),
      h("div", {}, h("b", {}, args.p_people[i]?.name || "Pasajero"), h("span", {}, `${short(item.from)} → ${short(item.to)}`), h("small", {}, `Comprobante provisorio ${local.slice(-9).toUpperCase()}`)))),
    h("p", { class: "gd-hint" }, "Quedó guardado en el celular y el asiento ya figura ocupado. Cuando vuelva la señal se sube solo y se genera el boleto con su código (aparece en la Caja).")), "Listo", false);
}

// Sube las ventas hechas sin señal. Cada una tiene su número: si se manda dos veces, la base la registra una sola vez.
let syncing = false;
async function syncQueue() {
  if (syncing || !sb) return;
  const q = queue(); if (!q.length) { paintNet(); return; }
  syncing = true;
  const done = [], moved = [];
  try {
    for (const it of q) {
      try {
        const r = await rpc("guard_sync_sale", { ...it.args, p_local: it.local, p_sold_at: it.sold_at });
        done.push(it.local); S.online = true;
        for (const m of r.moved || []) moved.push(`${m.name} (${it.label}): pasó del asiento ${m.from} al ${m.to}, porque el ${m.from} se vendió en otro lado mientras no había señal.`);
      } catch (e) {
        if (isNet(e)) { S.online = false; break; }   // sigue sin señal: se reintenta después
        it.error = why(e);                            // la base la rechazó: queda marcada para revisarla
      }
    }
  } finally {
    setQueue(queue().filter((x) => !done.includes(x.local)).map((x) => q.find((y) => y.local === x.local) || x));
    syncing = false; paintNet();
  }
  if (done.length) toast(`Se subieron ${done.length} venta${done.length === 1 ? "" : "s"} hechas sin señal.`, "ok", 5000);
  if (moved.length) await confirmBox(h("div", {}, h("h3", {}, "Cambio de asiento"), ...moved.map((m) => h("p", {}, m)), h("p", { class: "gd-hint" }, "Avisale al pasajero. Su boleto ya tiene el asiento nuevo.")), "Entendido", false);
}

const timesOf = (tk) => ticketTimes((S.content.routes || []).find((r) => r.id === tk.route), String(tk.date).slice(0, 10), tk.time, tk.from, tk.to);
const waText = (tk) => `Tu boleto de Panamericano: asiento ${tk.seat}, ${short(tk.from)} → ${short(tk.to)}, ${String(tk.date).slice(0, 10)} ${tk.time}. Código ${tk.code}. Verificalo acá: ${verifyUrl(tk.code)}`;

// Venta hecha: el boleto en la pantalla (con su QR para mostrar o fotografiar), para imprimir si hay impresora o mandar por WhatsApp.
async function sold(tickets) {
  draft = newDraft();
  const total = tickets.reduce((x, tk) => x + (Number(tk.price) || 0), 0);
  for (;;) {
    const again = await confirmBox(h("div", { class: "gd-sold" },
      h("h3", {}, "Vendido"), h("p", { class: "gd-sold__t" }, money(total), h("small", {}, ` · ${tickets[0].method === "efectivo" ? "Efectivo" : "Mercado Pago"}`)),
      ...tickets.map((tk) => h("div", { class: "gd-tk" },
        h("div", { class: "gd-tk__qr", html: qrSvg(verifyUrl(tk.code), 4) }),
        h("div", {}, h("b", {}, `Asiento ${tk.seat}`), h("span", {}, `${short(tk.from)} → ${short(tk.to)}`), h("code", {}, tk.code),
          h("a", { class: "gd-wa", href: `https://wa.me/?text=${encodeURIComponent(waText(tk))}`, target: "_blank", rel: "noopener" }, "Mandar por WhatsApp")))),
      tickets.some((tk) => tk.manual) ? h("p", { class: "gd-hint" }, "Precio escrito a mano: queda marcado así en la caja.") : null,
      h("p", { class: "gd-hint" }, "El pasajero puede fotografiar el QR. Si tenés impresora conectada al celular, tocá «Imprimir».")), "Imprimir", "Listo");
    if (!again) break;
    await printTickets(tickets, { routeName: `Coche ${short(S.trip.route.from)} → ${short(S.trip.route.to)}`, seller: S.me.name, timesOf });
  }
}

async function qrFlow(sale) {
  const r = await api("/api/pay/create", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: sale.code, method: "mp" }) });
  if (!r.ok || !r.json?.url) {
    await rpc("bol_cancel_pending", { p_code: sale.code }).catch(() => {});
    toast(r.json?.message || "No se pudo generar el QR de Mercado Pago. Cobrá en efectivo.", "err", 7000); return;
  }
  const status = h("p", { class: "gd-hint", role: "status" }, "Esperando el pago…");
  let stop = false;
  const close = async (cancel) => { stop = true; ov.remove(); if (cancel) { await rpc("bol_cancel_pending", { p_code: sale.code }).catch(() => {}); toast("Venta cancelada: el asiento quedó libre.", "ok"); } };
  const ov = h("div", { class: "modal" }, h("div", { class: "modal__box gd-qr", role: "dialog", "aria-modal": "true", "aria-label": "Cobro con QR de Mercado Pago" },
    h("h3", {}, "Escaneá con Mercado Pago"), h("div", { class: "gd-qr__img", html: qrSvg(r.json.url, 6) }), h("p", { class: "gd-sold__t" }, money(sale.total)), status,
    h("div", { class: "modal__act" }, h("button", { type: "button", class: "btn btn--ghost", onclick: () => close(true) }, "Cancelar venta"))));
  document.body.append(ov);
  const until = Date.parse(sale.expires);
  while (!stop) {
    if (Date.now() > until) { setText(status, "Se venció el tiempo para pagar."); await close(true); return; }
    const st = await api(`/api/pay/status?code=${encodeURIComponent(sale.code)}`);
    if (st.json?.state === "confirmada") {
      try { const x = await rpc("bol_issue", { p_code: sale.code }); if (x.tickets?.length) { await close(false); await sold(x.tickets); return; } } catch (e) { setText(status, why(e)); }
    }
    await new Promise((res) => setTimeout(res, 3000));
  }
}

// ---------------------------------------------------------------- pasajeros
function renderManifest() {
  const m = S.manifest;
  if (!m) { els.body.replaceChildren(h("p", { class: "gd-hint" }, "Cargando la lista…")); return; }
  const groups = byStop(S.trip, m.passengers), total = m.passengers.length, up = m.passengers.filter((p) => p.boarded_at).length;
  const row = (p) => {
    const paid = p.status === "confirmada";
    return h("li", { class: "gd-p" + (p.boarded_at ? " is-up" : "") + (paid ? "" : " is-unpaid") },
      h("span", { class: "gd-p__seat" }, p.seat),
      h("span", { class: "gd-p__who" }, h("strong", {}, p.name && p.name !== "Pasajero" ? p.name : "Sin nombre"),
        h("small", {}, [`hasta ${short(p.to_name)}`, p.doc ? "DNI " + docPretty(p.doc) : "", sourceLabel(p), paid ? "" : "reserva sin pagar"].filter(Boolean).join(" · "))),
      paid ? h("button", { type: "button", class: "gd-up" + (p.boarded_at ? " is-on" : ""), "aria-pressed": String(!!p.boarded_at), onclick: () => board(p, !p.boarded_at) },
        p.boarded_at ? "Subió" : "Marcar subió") : h("span", { class: "gd-p__warn" }, "Cobrar"));
  };
  els.body.replaceChildren(
    h("div", { class: "gd-free" }, h("b", {}, `${up}/${total}`), h("span", {}, "pasajeros subieron"), h("small", {}, "Tocá «Marcar subió» cuando sube cada uno.")),
    total ? h("div", { class: "gd-groups" }, ...groups.map((g) => {
      const info = stopInfo(g.name, S.content);
      return h("section", { class: "gd-group" + (g.idx === S.from ? " is-here" : "") },
        h("h2", {}, `Suben en ${short(g.name)}`, h("small", {}, ` · ${g.boarded}/${g.list.length}${passTime(S.trip, g.idx) ? " · " + passTime(S.trip, g.idx) : ""}`)),
        info.where ? h("p", { class: "gd-hint" }, "Se suben en ", h("b", {}, info.where)) : null,
        h("ul", { class: "gd-plist" }, ...g.list.map(row)));
    })) : h("div", { class: "gd-empty" }, h("strong", {}, "Todavía no hay pasajes vendidos para este viaje.")));
}
async function board(p, on) {
  try { const trip = S.trip; const result = await rpc("guard_board", { p_id: p.id, p_on: on }); if (S.trip !== trip) return; p.boarded_at = result.boarded_at; renderManifest(); }
  catch (e) { toast(why(e), "err"); }
}

// ---------------------------------------------------------------- controlar boleto
let lastCheck = null, scanStop = null;
function stopScan() { scanStop?.(); }
addEventListener("pagehide", stopScan);
document.addEventListener("visibilitychange", () => { if (document.hidden) stopScan(); });
function renderCheck() {
  const code = h("input", { id: "code", placeholder: "QR, código del boleto o de la venta", autocapitalize: "characters", autocomplete: "off", spellcheck: "false", "aria-label": "Código" });
  const out = h("div", { class: "gd-check__out", "aria-live": "polite" });
  let request = 0;
  const go = async (v) => {
    if (!v.trim()) return;
    const current = ++request, trip = S.trip; lastCheck = null;
    setText(out, "Controlando…");
    try { const result = await rpc("guard_check", { p_code: v, p_route: trip.routeId, p_date: trip.date, p_time: trip.time }); if (current !== request || S.trip !== trip || !out.isConnected) return; lastCheck = result; paintCheck(out); }
    catch (e) { if (current === request && S.trip === trip && out.isConnected) out.replaceChildren(h("p", { class: "gd-bad" }, why(e))); }
  };
  const video = h("video", { class: "gd-cam", playsinline: true, muted: true, hidden: true });
  video.muted = true; video.playsInline = true;
  const canvas = document.createElement("canvas");
  const trip = S.trip;
  const active = () => video.isConnected && S.tab === "controlar" && S.trip === trip && !document.hidden;
  const scanBtn = h("button", { type: "button", class: "btn btn--primary gd-scan", onclick: () => {
    if (scanner.running) scanner.stop(); else void scanner.start();
  } }, icon("search", 20), "Escanear el QR");
  const scanner = createQrCamera({
    video, canvas, active,
    onState: (state) => {
      scanStop = state === "idle" ? null : scanner.stop;
      setText(scanBtn, state === "opening" ? "Cancelar cámara" : state === "scanning" ? "Cerrar cámara" : "Escanear el QR");
    },
    onError: () => toast("No se pudo abrir la cámara. Revisá los permisos o escribí el código.", "err"),
    onValue: (v) => { if (!active()) return; try { navigator.vibrate?.(80); } catch { /* opcional */ } code.value = v; go(v); },
  });
  if (!scanner.available) {
    scanBtn.disabled = true;
    setText(scanBtn, "Cámara no disponible: escribí el código");
  }
  els.body.replaceChildren(h("div", { class: "gd-check" },
    h("h1", { class: "gd-h1" }, "Controlar un boleto"),
    h("p", { class: "gd-hint" }, "Escaneá el QR del boleto (impreso o en el celular del pasajero) o escribí el código. Para controlar todos los asientos de una venta, ingresá el código Venta (PB-…) impreso al pie de cada boleto."),
    scanBtn, video,
    h("form", { class: "gd-check__f", onsubmit: (e) => { e.preventDefault(); stopScan(); go(code.value); } }, code, h("button", { type: "submit", class: "btn btn--ghost" }, "Controlar")),
    out));
  if (lastCheck) paintCheck(out);
}
function paintCheck(out) {
  const c = lastCheck;
  const REASON = { ok: "Válido para este viaje", firma: "Código falso o adulterado", anulado: "Boleto anulado", otro_viaje: "Es de otro viaje", no_existe: "No existe", sin_pagar: "Reserva sin pagar: cobrale el pasaje", formato: "El código no tiene el formato de un boleto" };
  out.replaceChildren(h("div", { class: "gd-verdict " + (c.valid ? "is-ok" : "is-bad") },
    h("strong", {}, c.valid ? "✓ " + REASON.ok : "✕ " + (REASON[c.reason] || "No válido")),
    c.code ? h("code", {}, c.code) : null,
    c.valid ? h("p", {}, `${(c.seats || []).length} asiento${(c.seats || []).length === 1 ? "" : "s"} verificado${(c.seats || []).length === 1 ? "" : "s"}`) : null,
    c.reason === "otro_viaje" && c.trip ? h("p", {}, `Es del viaje de las ${c.trip.time} del ${String(c.trip.date).slice(0, 10)}.`) : null,
    ...(c.valid ? c.seats || [] : []).map((p) => h("div", { class: "gd-verdict__seat" },
      h("span", {}, h("b", {}, `Asiento ${p.seat}`), ` · ${short(p.from_name)} → ${short(p.to_name)}`, h("small", {}, [p.name && p.name !== "Pasajero" ? p.name : "Nombre no registrado", p.doc ? "DNI " + docPretty(p.doc) : "DNI no registrado"].join(" · "))),
      c.valid && p.status === "confirmada" ? h("button", { type: "button", class: "gd-up" + (p.boarded_at ? " is-on" : ""), disabled: !!p.boarded_at, onclick: async (e) => { e.currentTarget.disabled = true; try { const trip = S.trip; const boarded = await rpc("guard_confirm_board", { p_code: c.code, p_route: trip.routeId, p_date: trip.date, p_time: trip.time, p_id: p.id }); p.boarded_at = boarded.boarded_at; toast(boarded.already_registered ? "Ese asiento ya estaba registrado." : "Pasajero verificado y registrado.", "ok"); if (lastCheck === c && out.isConnected) paintCheck(out); refresh(true); } catch (err) { toast(why(err), "err"); if (lastCheck === c && out.isConnected) paintCheck(out); } } }, p.boarded_at ? "Ya registrado" : "Confirmar subida") : null))));
}

// ---------------------------------------------------------------- avisos
const KINDS = [["demora", "Demora", "demora"], ["corte", "Corte de ruta", "corte"], ["desvio", "Desvío", "desvio"], ["accidente", "Accidente", "accidente"], ["averia", "Coche averiado", "averia"], ["detenido", "Detenido, esperando", "detenido"], ["otro", "Otro", "otro"]];
const kindLabel = (k) => (KINDS.find((x) => x[0] === k) || [, "Aviso"])[1];
let nd = { kind: "demora", delay: "20", place: "", msg: "", loc: true };
function renderNotices() {
  const list = S.notices.filter((n) => n.active);
  const kinds = h("div", { class: "gd-chips gd-chips--kind", role: "radiogroup", "aria-label": "Qué pasa" }, ...KINDS.map(([k, l]) =>
    h("button", { type: "button", role: "radio", "aria-checked": String(nd.kind === k), class: nd.kind === k ? "is-on" : "", onclick: () => { nd.kind = k; renderNotices(); } }, l)));
  const send = h("button", { type: "submit", class: "btn btn--primary gd-go" }, "Avisar a los pasajeros");
  const form = h("form", { class: "gd-notice", onsubmit: async (e) => {
    e.preventDefault(); if (!S.online) { toast("Sin señal: el aviso sale cuando vuelva la conexión. Probá de nuevo en un rato.", "err"); return; }
    send.disabled = true; setText(send, "Publicando…");
    let lat = null, lng = null;
    if (nd.loc && navigator.geolocation) {
      const pos = await new Promise((res) => navigator.geolocation.getCurrentPosition(res, () => res(null), { enableHighAccuracy: true, timeout: 8000, maximumAge: 60_000 }));
      if (pos) { lat = +pos.coords.latitude.toFixed(5); lng = +pos.coords.longitude.toFixed(5); }
    }
    try {
      await rpc("notice_post", { p_route: S.trip.routeId, p_date: S.trip.date, p_time: S.trip.time, p_kind: nd.kind, p_delay: nd.kind === "demora" ? Number(nd.delay) || null : null,
        p_place: nd.place, p_message: nd.msg, p_lat: lat, p_lng: lng, p_hours: 12 });
      toast("Aviso publicado: ya lo ven los pasajeros en En vivo.", "ok"); nd = { ...nd, place: "", msg: "" }; await refresh();
    } catch (x) { toast(why(x), "err", 6000); }
    send.disabled = false; setText(send, "Avisar a los pasajeros");
  } },
    h("p", { class: "gd-lbl" }, "¿Qué pasa?"), kinds,
    nd.kind === "demora" ? h("label", { class: "gd-field" }, h("span", {}, "Minutos de demora"), h("input", { type: "number", inputmode: "numeric", min: 1, max: 1440, value: nd.delay, oninput: (e) => { nd.delay = e.target.value; } })) : null,
    h("label", { class: "gd-field" }, h("span", {}, "¿Dónde? (opcional)"), h("input", { value: nd.place, maxlength: 120, placeholder: "por ejemplo: Ruta 9 antes de Volcán", oninput: (e) => { nd.place = e.target.value; } })),
    h("label", { class: "gd-field" }, h("span", {}, nd.kind === "otro" ? "Mensaje" : "Mensaje (opcional)"), h("textarea", { rows: 2, maxlength: 280, placeholder: "Corto y claro: qué pasa y qué tienen que hacer.", oninput: (e) => { nd.msg = e.target.value; } }, nd.msg)),
    h("label", { class: "gd-checkline" }, h("input", { type: "checkbox", checked: nd.loc, onchange: (e) => { nd.loc = e.target.checked; } }), h("span", {}, "Marcar en el mapa dónde estoy")),
    send);
  els.body.replaceChildren(
    h("h1", { class: "gd-h1" }, "Avisos de este viaje"),
    list.length ? h("ul", { class: "gd-nlist" }, ...list.map((n) => h("li", { class: "gd-n", "data-k": n.kind },
      h("span", {}, h("strong", {}, kindLabel(n.kind) + (n.delay_min ? ` · ${n.delay_min} min` : "")), h("small", {}, [n.place, n.message].filter(Boolean).join(" · ") || "sin detalle"), h("small", {}, `${n.author || ""} · ${ago(Date.parse(n.updated_at || n.created_at))}`)),
      h("button", { type: "button", class: "btn btn--ghost btn--sm", onclick: async () => { try { await rpc("notice_resolve", { p_id: n.id }); toast("Listo: ya no se muestra.", "ok"); refresh(); } catch (e) { toast(why(e), "err"); } } }, "Ya se resolvió")))) :
      h("p", { class: "gd-hint" }, "No hay avisos activos para este viaje."),
    h("h2", { class: "gd-h2" }, "Publicar un aviso"), form);
}

// ---------------------------------------------------------------- caja
async function loadCaja() {
  els.body.replaceChildren(h("p", { class: "gd-hint" }, "Cargando tu caja…"));
  const pend = queue();
  const pendBox = pend.length ? h("section", { class: "gd-pend" }, h("h2", { class: "gd-h2" }, `Esperando señal (${pend.length})`),
    h("ul", { class: "gd-plist" }, ...pend.map((q) => h("li", { class: "gd-p is-wait" + (q.error ? " is-unpaid" : "") },
      h("span", { class: "gd-p__seat" }, q.args.p_seats.join(", ")),
      h("span", { class: "gd-p__who" }, h("strong", {}, `${short(q.from)} → ${short(q.to)} · ${money(q.total)}`), h("small", {}, [q.label, clock(Date.parse(q.sold_at)), q.error || "se sube cuando vuelva la señal"].join(" · ")))))) ) : null;
  let d; try { d = await rpc("bol_day", { p_date: todayIso(), p_boleteria: null }); }
  catch (e) { els.body.replaceChildren(h("h1", { class: "gd-h1" }, "Tu caja de hoy"), ...(pendBox ? [pendBox] : []), h("p", { class: isNet(e) ? "gd-hint" : "gd-bad" }, isNet(e) ? "Sin señal: lo ya subido se ve cuando vuelva la conexión." : why(e))); return; }
  const cash = d.cash || {}, live = d.tickets.filter((t) => !t.voided);
  els.body.replaceChildren(
    h("h1", { class: "gd-h1" }, "Tu caja de hoy"), pendBox,
    h("div", { class: "gd-kpis" },
      h("div", {}, h("small", {}, "Efectivo"), h("b", {}, money(cash.efectivo || 0))),
      h("div", {}, h("small", {}, "Mercado Pago"), h("b", {}, money(cash.mercadopago || 0))),
      h("div", {}, h("small", {}, "Boletos"), h("b", {}, String(live.length)))),
    d.tickets.length ? h("ul", { class: "gd-plist" }, ...d.tickets.map((t) => h("li", { class: "gd-p" + (t.voided ? " is-void" : "") },
      h("span", { class: "gd-p__seat" }, t.seat),
      h("span", { class: "gd-p__who" }, h("strong", {}, `${short(t.from)} → ${short(t.to)} · ${money(t.price)}`), h("small", {}, [clock(Date.parse(t.issued_at)), t.time + " h", t.method === "efectivo" ? "efectivo" : "Mercado Pago", t.manual ? "precio a mano" : "", t.voided ? "ANULADO" : t.code].filter(Boolean).join(" · "))),
      t.voided ? null : h("button", { type: "button", class: "btn btn--ghost btn--sm", onclick: () => voidTicket(t) }, "Anular")))) : h("div", { class: "gd-empty" }, h("strong", {}, "Todavía no vendiste boletos hoy.")));
}
async function voidTicket(t) {
  const reason = h("input", { placeholder: "por ejemplo: se equivocó de destino", "aria-label": "Motivo" });
  const ok = await confirmBox(h("div", {}, h("h3", {}, `Anular el asiento ${t.seat}`), h("p", {}, `${short(t.from)} → ${short(t.to)} · ${money(t.price)}. El asiento vuelve a quedar libre y se descuenta de tu caja.`), h("label", { class: "field" }, h("span", {}, "Motivo"), reason)), "Anular", "Volver");
  if (!ok) return;
  try { await rpc("bol_void", { p_ticket: t.code, p_reason: reason.value }); toast("Boleto anulado.", "ok"); loadCaja(); refresh(true); } catch (e) { toast(why(e), "err", 6000); }
}

boot();

