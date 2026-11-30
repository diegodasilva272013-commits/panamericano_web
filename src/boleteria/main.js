// Boletería: venta en el mostrador. Salidas del día a la izquierda; a la derecha el coche, el pasajero y el cobro.
// Todo lo que valida plata y asientos lo hace la base (bol_sell); acá solo se arma el pedido y se imprime.
import { createClient } from "@supabase/supabase-js";
import { SUPABASE } from "../scripts/config.js";
import { mergeContent } from "../scripts/data.js";
import { DEFAULT_CONTENT } from "../content/defaults.js";
import { h, icon, toast, confirmBox } from "../admin/ui.js";
import { departures, departed, busFor, seatList, freeIn, bestSeats, fareOf, ticketTimes, money, short, docPretty } from "./model.js";
import { printTickets, qrSvg } from "./ticket.js";

const STAFF_DOMAIN = "boleteria.panamericano.app";
const TZ = "America/Argentina/Jujuy";
const POLL_MS = 15000;
const app = document.getElementById("app");
const sb = SUPABASE.url && SUPABASE.anonKey ? createClient(SUPABASE.url, SUPABASE.anonKey, { auth: { persistSession: true, autoRefreshToken: true, storageKey: "pm-boleteria-auth" } }) : null;

const todayJ = () => new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(new Date());
const nowMin = () => { const [hh, mm] = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date()).split(":").map(Number); return hh * 60 + mm; };
const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dayLabel = (iso) => (iso === todayJ() ? "Hoy" : iso === addDays(todayJ(), 1) ? "Mañana" : new Intl.DateTimeFormat("es-AR", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(iso + "T12:00:00Z")));
const setText = (n, t) => { if (n.textContent !== t) n.textContent = t; };

// errores de la base: "CODIGO:mensaje para la persona"
function why(e) {
  const m = String(e?.message || e || "");
  const x = /^([A-Z_]+):(.*)$/s.exec(m);
  if (x) return x[1] === "SEAT_TAKEN" ? `El asiento ${x[2]} se acaba de vender en otro lado. Elegí otro.` : x[2].trim();
  if (/fetch|network|Failed|abort/i.test(m)) return "No hay conexión. Revisá internet y probá de nuevo.";
  if (/permission denied|PGRST202|does not exist/i.test(m)) return "La boletería todavía no está activada en la base (falta correr supabase/boleteria.sql).";
  return "No se pudo completar. Probá de nuevo.";
}
async function rpc(fn, args = {}) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}
async function api(path, init = {}) {
  try { const r = await fetch(path, init); let json = null; try { json = await r.json(); } catch { /* sin cuerpo */ } return { ok: r.ok, status: r.status, json }; }
  catch { return { ok: false, status: 0, json: null }; }
}

// ---------------------------------------------------------------- estado
const S = { me: null, content: null, boleteria: "", date: todayJ(), deps: [], info: new Map(), sel: null, tab: "vender", mp: false, loading: false };
let draft = null;
const newDraft = (dep) => {
  const lastDest = dep.dests.at(-1);
  return { key: dep.key, to: lastDest.idx, n: 1, seats: [], manual: false, people: [], price: "", method: "efectivo", received: "", ref: "" };
};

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
    h("section", { class: "bol-entry__art" }, h("img", { src: "/img/logo-panamericano-sm.webp", alt: "Panamericano de Jujuy S.A." }), h("h1", {}, "Boletería"), h("p", {}, "Venta de pasajes en el mostrador, con los mismos asientos que la web.")),
    h("section", { class: "bol-entry__form" }, h("h2", {}, "Entrá con tu usuario"), form)));
  user.focus();
}

async function boot() {
  if (!sb) { app.replaceChildren(h("main", { class: "bol-entry" }, h("section", { class: "bol-entry__form" }, h("h2", {}, "Falta conectar la base de datos."), h("p", {}, "Configurá Supabase en Vercel.")))); return; }
  const { data } = await sb.auth.getSession();
  if (!data.session) return loginScreen();
  try { S.me = await rpc("bol_me"); }
  catch (e) { await sb.auth.signOut(); return loginScreen(why(e)); }
  const { data: row } = await sb.from("site_content").select("data").eq("id", "main").maybeSingle();
  S.content = mergeContent(structuredClone(DEFAULT_CONTENT), row?.data || {});
  const boleterias = (S.content.boleterias || []).map((b) => b.name);
  S.boleteria = S.me.admin ? (localStorage.getItem("pm-bol-admin") || boleterias[0] || "San Salvador de Jujuy") : S.me.boleteria;
  api("/api/pay/config").then((r) => { S.mp = !!r.json?.mp; render(); });
  shell();
  loadDeps();
  setInterval(() => { if (!document.hidden && !document.querySelector(".modal")) loadDeps(true); }, POLL_MS);
}

// ---------------------------------------------------------------- armado
let els = {};
function shell() {
  const bolSel = S.me.admin
    ? h("select", { class: "top__bol", "aria-label": "Boletería", onchange: (e) => { S.boleteria = e.target.value; localStorage.setItem("pm-bol-admin", S.boleteria); S.sel = null; draft = null; loadDeps(); } },
        ...(S.content.boleterias || []).map((b) => h("option", { value: b.name, selected: b.name === S.boleteria }, b.name)))
    : h("strong", { class: "top__bol" }, S.boleteria);
  const day = h("div", { class: "days", role: "group", "aria-label": "Día" });
  const tabs = h("div", { class: "tabs2", role: "tablist" },
    h("button", { type: "button", role: "tab", "data-t": "vender", onclick: () => { S.tab = "vender"; render(); } }, icon("reservas", 18), "Vender"),
    h("button", { type: "button", role: "tab", "data-t": "caja", onclick: () => { S.tab = "caja"; render(); loadCaja(); } }, icon("coin", 18), "Caja del día"));
  els = { day, tabs, list: h("div", { class: "deps", role: "list" }), sale: h("section", { class: "sale", "aria-live": "polite" }), caja: h("section", { class: "caja", hidden: true }), status: h("span", { class: "top__st" }) };
  app.replaceChildren(h("div", { class: "erp bol" },
    h("header", { class: "top" },
      h("img", { class: "top__logo", src: "/img/logo-panamericano-sm.webp", alt: "Panamericano" }),
      h("div", { class: "top__who" }, h("span", {}, "Boletería"), bolSel),
      tabs,
      h("div", { class: "top__me" }, els.status, h("span", {}, S.me.name), h("button", { type: "button", class: "link", onclick: async () => { await sb.auth.signOut(); location.reload(); } }, icon("logout", 16), "Salir"))),
    h("main", { class: "bol__main" },
      h("div", { class: "board" }, h("div", { class: "board__head" }, h("h1", {}, "Salidas"), day), els.list),
      els.sale, els.caja)));
  render();
}

async function loadDeps(quiet = false) {
  const deps = departures(S.content.routes, S.boleteria, S.date).filter((d) => S.date !== todayJ() || !departed(d, nowMin()));
  S.deps = deps;
  if (!quiet) { S.loading = true; render(); }
  const results = await Promise.all(deps.map((d) => sb.rpc("trip_info", { p_route: d.routeId, p_date: d.date, p_time: d.time }).then((r) => [d.key, r.data], () => [d.key, null])));
  S.info = new Map(results.filter(([, v]) => v));
  S.loading = false;
  setText(els.status, `Actualizado ${new Intl.DateTimeFormat("es-AR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date())}`);
  if (S.sel && !S.deps.some((d) => d.key === S.sel)) { S.sel = null; draft = null; }
  if (!S.sel && S.deps.length) selectDep(S.deps[0].key, false);
  // si el asiento elegido se vendió en otro lado mientras tanto, se avisa y se propone otro
  if (draft) {
    const dep = S.deps.find((d) => d.key === draft.key), taken = S.info.get(draft.key)?.taken || [];
    const lost = dep ? draft.seats.filter((s) => !freeIn(taken, s, dep.idx, draft.to)) : [];
    if (lost.length) { toast(`El asiento ${lost.join(", ")} se vendió en otro lado. Te propongo otro.`, "err", 5000); draft.manual = false; draft.seats = []; }
  }
  render();
}

function selectDep(key, doRender = true) {
  S.sel = key;
  const dep = S.deps.find((d) => d.key === key);
  draft = dep ? newDraft(dep) : null;
  if (doRender) render();
}

// ---------------------------------------------------------------- pintar
function render() {
  if (!els.list) return;
  els.tabs.querySelectorAll("button").forEach((b) => { const on = b.dataset.t === S.tab; b.classList.toggle("is-on", on); b.setAttribute("aria-selected", String(on)); });
  els.sale.hidden = S.tab !== "vender"; els.caja.hidden = S.tab !== "caja";
  document.querySelector(".board").hidden = S.tab !== "vender";
  renderDays(); renderList();
  if (S.tab === "vender") renderSale();
}

function renderDays() {
  const t = todayJ(), opts = [t, addDays(t, 1), addDays(t, 2)];
  const input = h("input", { type: "date", value: S.date, min: t, "aria-label": "Otra fecha", onchange: (e) => { if (e.target.value) { S.date = e.target.value; S.sel = null; draft = null; loadDeps(); } } });
  els.day.replaceChildren(...opts.map((d) => h("button", { type: "button", class: d === S.date ? "is-on" : "", "aria-pressed": String(d === S.date), onclick: () => { S.date = d; S.sel = null; draft = null; loadDeps(); } }, dayLabel(d))), input);
}

function freeCount(dep) {
  const info = S.info.get(dep.key), bus = busFor(dep.route, S.content.buses);
  if (!info) return null;
  return seatList(bus).filter((s) => freeIn(info.taken, s, dep.idx, dep.stops.length - 1)).length;
}

function renderList() {
  if (S.loading && !S.deps.length) { els.list.replaceChildren(h("p", { class: "hint" }, "Cargando salidas…")); return; }
  if (!S.deps.length) { els.list.replaceChildren(h("div", { class: "empty" }, h("strong", {}, S.date === todayJ() ? "No quedan salidas hoy desde esta boletería." : "No hay salidas ese día desde esta boletería."), h("p", { class: "hint" }, "Elegí otro día arriba."))); return; }
  const total = seatList(busFor(S.deps[0].route, S.content.buses)).length;
  els.list.replaceChildren(...S.deps.map((d) => {
    const info = S.info.get(d.key), free = freeCount(d), closed = info?.closed;
    const pct = free == null ? 0 : Math.round(((total - free) / total) * 100);
    return h("button", { type: "button", role: "listitem", class: "dep" + (S.sel === d.key ? " is-sel" : "") + (closed ? " is-closed" : "") + (free === 0 ? " is-full" : ""), onclick: () => selectDep(d.key) },
      h("span", { class: "dep__t" }, d.board ? d.board.time : d.time),
      h("span", { class: "dep__r" }, h("strong", {}, `Hacia ${short(d.route.to)}`), h("small", {}, depLine(d))),
      h("span", { class: "dep__f" }, closed ? h("b", {}, "Cerrada") : free == null ? "…" : h("span", {}, h("b", {}, String(free)), free === 1 ? " libre" : " libres"),
        h("i", { class: "dep__bar", "aria-hidden": "true" }, h("i", { style: `width:${pct}%` }))));
  }));
}

// "Sale de Jujuy 10:45 · llega a La Quiaca 16:05" con lo publicado en el panel; si falta el horario de paso, se dice.
function depLine(d) {
  const end = d.dests.at(-1), parts = [];
  if (d.idx > 0) parts.push(`Sale de ${short(d.route.from)} ${d.time}${d.date !== S.date ? " (día anterior)" : ""}`);
  else parts.push(`Sale de ${short(d.route.from)}`);
  if (d.idx > 0 && !d.board) parts.push("sin horario de paso cargado");
  if (end?.arrive) parts.push(`llega a ${short(end.name)} ${end.arrive.time}`);
  return parts.join(" · ");
}

function renderSale() {
  const dep = S.deps.find((d) => d.key === S.sel);
  if (!dep || !draft) { els.sale.replaceChildren(h("div", { class: "empty" }, h("strong", {}, "Elegí una salida de la lista."))); return; }
  const info = S.info.get(dep.key) || { taken: [], closed: false };
  const bus = busFor(dep.route, S.content.buses);
  const a = dep.idx, b = draft.to;
  if (!draft.manual) draft.seats = bestSeats(bus, info.taken, a, b, draft.n);
  const fare = fareOf(dep.route, a, b);                                   // tarifa publicada en el panel (null si todavía no hay)
  const typed = Number(String(draft.price).replace(/\./g, "").replace(",", ".")) || 0; // precio escrito por el vendedor (solo si no hay tarifa)
  const unit = fare ?? typed;
  const total = unit * draft.seats.length;
  const free = seatList(bus).filter((s) => freeIn(info.taken, s, a, b)).length;

  const head = h("header", { class: "sale__head" },
    h("div", {}, h("p", { class: "sale__k" }, `${dayLabel(S.date)} · ${dep.idx > 0 ? "pasa por " + short(dep.stops[dep.idx]) : "sale de " + short(dep.route.from)} `,
        h("b", {}, dep.board ? dep.board.time : dep.time), dep.idx > 0 && !dep.board ? " (sin horario de paso cargado: es la salida del origen)" : ""),
      h("h2", {}, `${short(dep.stops[dep.idx])} → ${short(dep.stops[b])}`),
      h("p", { class: "sale__route" }, `Coche ${short(dep.route.from)} → ${short(dep.route.to)}`, dep.idx > 0 ? ` · salió ${dep.time}${dep.date !== S.date ? " del día anterior" : ""}` : "",
        dep.dests.find((x) => x.idx === b)?.arrive ? h("span", {}, ` · llega a ${short(dep.stops[b])} `, h("b", {}, dep.dests.find((x) => x.idx === b).arrive.time)) : "")),
    h("p", { class: "sale__free" }, h("b", {}, String(free)), ` libres hasta ${short(dep.stops[b])}`));
  if (info.closed) { els.sale.replaceChildren(head, h("div", { class: "empty" }, h("strong", {}, "Esta salida está cerrada."), h("p", { class: "hint" }, "La cerró la administración (coche fuera de servicio, feriado o cupo cerrado)."))); return; }

  // destino
  const dests = h("div", { class: "dests", role: "radiogroup", "aria-label": "Destino" }, ...dep.dests.map((d) => {
    const f = fareOf(dep.route, a, d.idx);
    return h("button", { type: "button", role: "radio", "aria-checked": String(d.idx === b), class: d.idx === b ? "is-on" : "", onclick: () => { draft.to = d.idx; draft.manual = false; renderSale(); } },
      h("strong", {}, short(d.name)), h("small", {}, [d.arrive ? `llega ${d.arrive.time}` : "", f != null ? money(f) : "sin tarifa publicada"].filter(Boolean).join(" · ")));
  }));

  // cantidad
  const setN = (n) => { draft.n = Math.max(1, Math.min(20, n)); draft.manual = false; renderSale(); };
  const qty = h("div", { class: "qty" }, h("span", {}, "Pasajeros"),
    h("button", { type: "button", "aria-label": "Uno menos", onclick: () => setN(draft.n - 1) }, "−"), h("b", { "aria-live": "polite" }, String(draft.n)), h("button", { type: "button", "aria-label": "Uno más", onclick: () => setN(draft.n + 1) }, "+"));

  // plano del coche
  const plan = h("div", { class: "plan", role: "group", "aria-label": "Asientos" }, h("span", { class: "plan__front" }, "Frente"),
    ...(bus?.rows || []).map((row) => h("div", { class: "plan__row" }, ...row.map((s) => {
      if (s == null || String(s).trim() === "") return h("span", { class: "plan__gap" });
      const st = String(s), isFree = freeIn(info.taken, st, a, b), on = draft.seats.includes(st);
      return h("button", { type: "button", class: "seat" + (on ? " is-on" : "") + (!isFree ? " is-taken" : ""), disabled: !isFree, "aria-pressed": String(on), "aria-label": `Asiento ${st}${isFree ? "" : ", ocupado"}`,
        onclick: () => { draft.manual = true; draft.seats = on ? draft.seats.filter((x) => x !== st) : [...draft.seats, st]; draft.n = Math.max(1, draft.seats.length); renderSale(); } }, st);
    }))));

  // pasajeros (opcional)
  draft.people = draft.seats.map((s, i) => draft.people[i] || { name: "", doc: "" });
  const pax = h("div", { class: "pax" }, h("p", { class: "pax__t" }, "Pasajeros ", h("small", {}, "nombre y DNI son opcionales, pero conviene pedirlos")),
    ...draft.seats.map((s, i) => h("div", { class: "pax__row" }, h("span", { class: "pax__seat" }, s),
      h("input", { placeholder: "Nombre y apellido", value: draft.people[i].name, "aria-label": `Nombre del pasajero del asiento ${s}`, oninput: (e) => { draft.people[i].name = e.target.value; } }),
      h("input", { placeholder: "DNI", inputmode: "numeric", value: draft.people[i].doc, "aria-label": `DNI del pasajero del asiento ${s}`, oninput: (e) => { draft.people[i].doc = e.target.value.replace(/[^\dA-Za-z.-]/g, ""); } }))));

  // precio
  const price = fare != null
    ? h("p", { class: "price" }, h("span", {}, `${money(fare)} × ${draft.seats.length}`), h("b", {}, money(total)))
    : h("div", { class: "price price--manual" },
        h("label", { class: "price__in" }, h("span", {}, "Este tramo no tiene tarifa publicada: precio por asiento"),
          h("input", { inputmode: "numeric", placeholder: "$", value: draft.price, "aria-label": "Precio por asiento", oninput: (e) => { draft.price = e.target.value.replace(/[^\d.,]/g, ""); e.target.value = draft.price; updTotal(); } })),
        h("small", {}, "Queda registrado como precio escrito a mano, con tu nombre y la hora. ",
          S.me.admin ? h("a", { href: "/admin", target: "_blank", rel: "noopener" }, "Publicar la tarifa en el panel") : "La administración puede publicar la tarifa en el panel."));

  // cobro
  const methods = [["efectivo", "Efectivo"], ["mp_qr", "QR Mercado Pago"], ["mp_local", "Mercado Pago del local"]];
  const pay = h("div", { class: "pay", role: "radiogroup", "aria-label": "Cómo paga" }, ...methods.map(([k, l]) =>
    h("button", { type: "button", role: "radio", "aria-checked": String(draft.method === k), class: draft.method === k ? "is-on" : "", disabled: k === "mp_qr" && !S.mp, title: k === "mp_qr" && !S.mp ? "Mercado Pago todavía no está activado" : "",
      onclick: () => { draft.method = k; renderSale(); } }, l)));
  const change = h("b", { class: "change" });
  const extra = draft.method === "efectivo"
    ? h("label", { class: "recv" }, h("span", {}, "Recibe"), h("input", { inputmode: "numeric", placeholder: "$", value: draft.received, oninput: (e) => { draft.received = e.target.value.replace(/[^\d]/g, ""); e.target.value = draft.received; updTotal(); } }), h("span", {}, "Vuelto"), change)
    : draft.method === "mp_local"
      ? h("label", { class: "recv" }, h("span", {}, "N° de operación"), h("input", { value: draft.ref, inputmode: "numeric", placeholder: "Lo ves en el comprobante de Mercado Pago", oninput: (e) => { draft.ref = e.target.value.trim(); } }))
      : h("p", { class: "hint" }, "Se muestra un QR en pantalla: el pasajero paga con su celular y el boleto se imprime solo cuando el pago entra.");
  const go = h("button", { type: "submit", class: "btn btn--primary go" });
  function updTotal() {
    const u = fare ?? (Number(String(draft.price).replace(/\./g, "").replace(",", ".")) || 0), tot = u * draft.seats.length;
    setText(go, !draft.seats.length ? "Elegí los asientos" : !(u > 0) ? "Escribí el precio del pasaje" : `Cobrar ${money(tot)} e imprimir`);
    const r = Number(draft.received) || 0;
    setText(change, r ? (r >= tot ? money(r - tot) : "falta " + money(tot - r)) : "—");
    change.classList.toggle("is-bad", r > 0 && r < tot);
    go.disabled = !draft.seats.length || !(tot > 0);
  }
  updTotal();

  const form = h("form", { class: "sale__form", onsubmit: (e) => { e.preventDefault(); sell(dep); } },
    h("div", { class: "sale__cols" },
      h("div", { class: "sale__left" }, h("p", { class: "lbl" }, "Hasta dónde viaja"), dests, qty, plan,
        h("p", { class: "legend" }, h("i", { class: "sw sw--free" }), "libre", h("i", { class: "sw sw--on" }), "elegido", h("i", { class: "sw sw--taken" }), "ocupado")),
      h("div", { class: "sale__right" }, pax, price, h("p", { class: "lbl" }, "Cómo paga"), pay, extra, go,
        h("p", { class: "hint kbd" }, "Enter cobra · el boleto sale por la impresora"))));
  els.sale.replaceChildren(head, form);
}

// ---------------------------------------------------------------- vender
let busy = false;
async function sell(dep) {
  if (busy || !draft.seats.length) return;
  const fare = fareOf(dep.route, dep.idx, draft.to);
  if (draft.method === "mp_local" && !draft.ref) { toast("Escribí el número de operación de Mercado Pago.", "err"); return; }
  const typed = Number(String(draft.price).replace(/\./g, "").replace(",", ".")) || 0;
  if (fare == null && !(typed > 0)) { toast("Escribí el precio del pasaje.", "err"); return; }
  busy = true;
  const go = els.sale.querySelector(".go"); go.disabled = true; setText(go, "Procesando…");
  try {
    const r = await rpc("bol_sell", {
      p_route: dep.routeId, p_date: dep.date, p_time: dep.time, p_from: dep.idx, p_to: draft.to, p_seats: draft.seats,
      p_people: draft.people.map((p) => ({ name: p.name.trim(), doc: p.doc.trim() })),
      p_price: fare == null ? typed : null,
      p_method: draft.method, p_ref: draft.ref || "", p_boleteria: S.me.admin ? S.boleteria : null,
    });
    if (r.pending) await qrFlow(dep, r);
    else { await done(dep, r.tickets); }
  } catch (e) {
    toast(why(e), "err", 6000);
    await loadDeps(true);
  } finally { busy = false; renderSale(); }
}

async function done(dep, tickets) {
  const opts = { routeName: `Coche ${short(dep.route.from)} → ${short(dep.route.to)}`, seller: S.me.name, timesOf };
  const total = tickets.reduce((a, t) => a + (Number(t.price) || 0), 0);
  draft = newDraft(dep);
  loadDeps(true);
  await printTickets(tickets, opts); // abre el cuadro de impresión apenas se cobra
  // pantalla de venta realizada: acá se vuelve a imprimir si hizo falta
  for (;;) {
    const again = await confirmBox(h("div", { class: "sold" },
      h("h3", {}, "Venta realizada"),
      h("p", { class: "sold__t" }, money(total), h("small", {}, ` · ${tickets[0].method === "efectivo" ? "Efectivo" : "Mercado Pago"}`)),
      h("ul", {}, ...tickets.map((t) => h("li", {}, h("b", {}, `Asiento ${t.seat}`), h("span", {}, `${short(t.from)} → ${short(t.to)}`), h("code", {}, t.code)))),
      tickets.some((t) => t.manual) ? h("p", { class: "hint" }, "Precio escrito a mano: queda marcado así en la caja y en el registro de ventas.") : null,
      h("p", { class: "hint" }, "Si el boleto no salió, tocá «Imprimir los boletos». Queda registrado en la caja del día.")), "Imprimir los boletos", "Listo, nueva venta");
    if (!again) break;
    await printTickets(tickets, { ...opts, reprint: true });
  }
}

// horas de un boleto (sube / llega) según lo publicado en el panel
const timesOf = (t) => ticketTimes((S.content.routes || []).find((r) => r.id === t.route), String(t.date).slice(0, 10), t.time, t.from, t.to);

// QR de Mercado Pago de esta venta: se muestra, se espera el pago (lo confirma el aviso de Mercado Pago) y se imprime.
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
      setText(status, "¡Pago recibido! Imprimiendo…");
      try { const x = await rpc("bol_issue", { p_code: sale.code }); if (x.tickets?.length) { await close(false); await done(dep, x.tickets); return; } }
      catch (e) { setText(status, why(e)); }
    }
    await new Promise((res) => setTimeout(res, 3000));
  }
}

// ---------------------------------------------------------------- caja del día
async function loadCaja() {
  els.caja.replaceChildren(h("p", { class: "hint" }, "Cargando la caja…"));
  let d;
  try { d = await rpc("bol_day", { p_date: todayJ(), p_boleteria: S.me.admin ? S.boleteria : null }); }  // la caja es la de hoy, se venda para el día que sea
  catch (e) { els.caja.replaceChildren(h("p", { class: "hint" }, why(e))); return; }
  const cash = d.cash || {}, ef = Number(cash.efectivo || 0), mp = Number(cash.mercadopago || 0);
  const live = d.tickets.filter((t) => !t.voided), voided = d.tickets.length - live.length;
  const row = (t) => h("tr", { class: t.voided ? "is-void" : "" },
    h("td", { class: "mono" }, new Intl.DateTimeFormat("es-AR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(t.issued_at)), t.seller ? h("small", { class: "sub block" }, t.seller) : null),
    h("td", { class: "mono" }, t.code),
    h("td", {}, `${t.time} · ${short(t.from)} → ${short(t.to)}`, h("small", { class: "sub block" }, new Intl.DateTimeFormat("es-AR", { timeZone: "UTC", day: "2-digit", month: "2-digit" }).format(new Date(String(t.date).slice(0, 10) + "T12:00:00Z")))),
    h("td", { class: "num" }, t.seat),
    h("td", {}, t.name !== "Pasajero" ? t.name : "—", t.doc ? h("small", { class: "sub block" }, "DNI " + docPretty(t.doc)) : null),
    h("td", { class: "num" }, money(t.price), t.manual ? h("small", { class: "sub block" }, "a mano") : null), h("td", {}, t.method === "efectivo" ? "Efectivo" : "Mercado Pago"),
    h("td", {}, t.voided ? h("span", { class: "chip chip--bad", title: t.void_reason }, "Anulado") : h("span", { class: "acts" },
      h("button", { type: "button", class: "btn btn--ghost btn--sm", onclick: async () => { try { const x = await rpc("bol_reprint", { p_ticket: t.code }); await printTickets([x], { reprint: true, seller: S.me.name, timesOf }); } catch (e) { toast(why(e), "err"); } } }, "Reimprimir"),
      h("button", { type: "button", class: "btn btn--ghost btn--sm", onclick: () => voidTicket(t) }, "Anular"))));
  els.caja.replaceChildren(
    h("header", { class: "caja__head" }, h("div", {}, h("h1", {}, "Caja del día"), h("p", { class: "hint" }, `${dayLabel(d.date)} · ${d.boleteria}`)),
      h("button", { type: "button", class: "btn btn--ghost", onclick: () => window.print() }, icon("descargar", 16), "Imprimir cierre")),
    h("div", { class: "kpis" },
      h("div", { class: "kpi" }, h("span", { class: "kpi__l" }, "Efectivo"), h("strong", { class: "kpi__v" }, money(ef)), h("span", { class: "kpi__s" }, "neto de anulaciones")),
      h("div", { class: "kpi" }, h("span", { class: "kpi__l" }, "Mercado Pago"), h("strong", { class: "kpi__v" }, money(mp)), h("span", { class: "kpi__s" }, "QR y del local")),
      h("div", { class: "kpi" }, h("span", { class: "kpi__l" }, "Boletos"), h("strong", { class: "kpi__v" }, String(live.length)), h("span", { class: "kpi__s" }, voided ? `${voided} anulado${voided === 1 ? "" : "s"}` : "sin anulaciones"))),
    d.tickets.length
      ? h("div", { class: "tbl" }, h("table", {}, h("thead", {}, h("tr", {}, ...["Hora y vendedor", "Código", "Servicio", "Asiento", "Pasajero", "Precio", "Pago", ""].map((x) => h("th", { class: x === "Precio" || x === "Asiento" ? "num" : "" }, x)))), h("tbody", {}, ...d.tickets.map(row))))
      : h("div", { class: "empty" }, h("strong", {}, "Todavía no se vendieron boletos este día.")));
}

async function voidTicket(t) {
  const reason = h("input", { placeholder: "Por ejemplo: el pasajero no viaja", "aria-label": "Motivo" });
  const ok = await confirmBox(h("div", {}, h("h3", {}, `Anular el boleto ${t.code}`), h("p", {}, `Asiento ${t.seat} · ${t.time} · ${money(t.price)}. El asiento vuelve a quedar libre y se descuenta de la caja.`), h("label", { class: "field" }, h("span", {}, "Motivo"), reason)), "Anular boleto", "Volver");
  if (!ok) return;
  try { await rpc("bol_void", { p_ticket: t.code, p_reason: reason.value }); toast("Boleto anulado.", "ok"); loadCaja(); loadDeps(true); }
  catch (e) { toast(why(e), "err", 6000); }
}

boot();
