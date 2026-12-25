import { schedules } from "./views-schedules.js";
import { diagramador } from "./views-diagramador.js";
import { createDiscountInbox } from "../shared/discount-inbox.js";
import { configured, getSession, signIn, signOut, accessMe, loadAll, sb } from "./api.js";
import { h, icon, toast, confirmBox, plainErr } from "../admin/ui.js";
import { bookings, todayJ, pending, orphanPayments, addDays, money } from "./model.js";
import { routeName } from "./trips.js";
import { openBooking } from "./detail.js";
import { inicio, reservas, salidas, pasajeros } from "./views-ops.js";
import { cobros, gastos, finanzas } from "./views-money.js";
import { ventas, vendedores, cupos, avisos } from "./views-bol.js";
import { bloqueos } from "./views-bloqueos.js";
import { comisiones } from "./views-comisiones.js";
import { ventanillas, cajas, descuentos, coches, contingencia } from "./views-operacion.js";
import { usuarios } from "./views-users.js";
import { auditoria } from "./views-audit.js";
import { mapa } from "./flota/view-live.js";
import { viajes } from "./flota/view-trips.js";
import { alertas } from "./flota/view-alerts.js";
import { geocercas } from "./flota/view-fences.js";
import { vehiculos } from "./flota/view-vehicles.js";
import { reportes } from "./flota/view-reports.js";
import { ajustesFlota } from "./flota/view-settings.js";
import { fleet, openAlerts } from "./flota/store.js";
import { fetchOpenAlerts } from "./flota/data.js";

const app = document.getElementById("app");
const VIEWS = [
  { id: "inicio", label: "Inicio", icon: "resumen", group: "", render: inicio, perm: ["reservas.ver", "cobros.ver", "finanzas.ver"] },
  { id: "reservas", label: "Reservas", icon: "reservas", group: "Operación", render: reservas, badge: "pendientes", perm: ["reservas.ver"] },
  { id: "salidas", label: "Salidas", icon: "horarios", group: "Operación", render: salidas, perm: ["reservas.ver"] },
  { id: "pasajeros", label: "Pasajeros", icon: "users", group: "Operación", render: pasajeros, perm: ["reservas.ver"] },
  { id: "avisos", label: "Avisos a pasajeros", icon: "alert", group: "Operación", render: avisos, perm: ["avisos.ver"] },
  { id: "cobros", label: "Cobros", icon: "coin", group: "Dinero", render: cobros, badge: "porcobrar", perm: ["cobros.ver", "finanzas.ver"] },
  { id: "gastos", label: "Gastos", icon: "receipt", group: "Dinero", render: gastos, perm: ["gastos.ver", "finanzas.ver"] },
  { id: "finanzas", label: "Finanzas", icon: "chart", group: "Dinero", render: finanzas, perm: ["finanzas.ver"] },
  { id: "ventas", label: "Ventas de boletería", icon: "receipt", group: "Boletería", render: ventas, perm: ["boleteria.ventas"] },
  { id: "bloqueos", label: "Estadísticas de bloqueos", icon: "chart", group: "Boletería", render: bloqueos, perm: ["boleteria.ventas"] },
  { id: "vendedores", label: "Vendedores y guardas", icon: "users", group: "Boletería", render: vendedores, perm: ["usuarios.ver"] },
  { id: "cupos", label: "Cupos externos", icon: "reservas", group: "Boletería", render: cupos, perm: ["boleteria.cupos"] },
  { id: "ventanillas", label: "Ventanillas", icon: "users", group: "Boletería", render: ventanillas, perm: ["usuarios.ver", "boleteria.ventas"] },
  { id: "cajas", label: "Cajas", icon: "coin", group: "Boletería", render: cajas, perm: ["boleteria.ventas"] },
  { id: "comisiones", label: "Comisiones", icon: "coin", group: "Boletería", render: comisiones, perm: ["boleteria.comisiones"] },
  { id: "descuentos", label: "Descuentos", icon: "receipt", group: "Boletería", render: descuentos, badge: "descuentos", perm: ["boleteria.descuentos", "boleteria.ventas"] },
  { id: "contingencia", label: "Venta sin internet", icon: "alert", group: "Boletería", render: contingencia, perm: ["boleteria.contingencia"] },
  { id: "diagrama", label: "Diagramador", icon: "horarios", group: "Operación", render: diagramador, perm: ["servicios.diagrama"] },
  { id: "horarios", label: "Horarios y destinos", icon: "horarios", group: "Operación", render: schedules, perm: ["web.editar"] },
  { id: "coches", label: "Coches y diagramación", icon: "bus", group: "Operación", render: coches, perm: ["servicios.coches", "servicios.diagrama"] },
  { id: "mapa", label: "Mapa en vivo", icon: "mapa", group: "Flota", render: mapa, perm: ["flota.ver"] },
  { id: "viajes", label: "Viajes", icon: "ruta", group: "Flota", render: viajes, perm: ["flota.ver"] },
  { id: "alertas", label: "Alertas", icon: "campana", group: "Flota", render: alertas, badge: "alertas", perm: ["flota.ver"] },
  { id: "geocercas", label: "Geocercas y recorridos", icon: "geocerca", group: "Flota", render: geocercas, perm: ["flota.ver"] },
  { id: "vehiculos", label: "Vehículos y equipos", icon: "bus", group: "Flota", render: vehiculos, perm: ["flota.ver"] },
  { id: "reportes", label: "Reportes", icon: "reporte", group: "Flota", render: reportes, perm: ["flota.ver"] },
  { id: "ajustes-flota", label: "Límites y tolerancias", icon: "ajustes", group: "Flota", render: ajustesFlota, perm: ["flota.ver"] },
  { id: "usuarios", label: "Usuarios y permisos", icon: "users", group: "Administración", render: usuarios, perm: ["usuarios.ver"] },
  { id: "auditoria", label: "Auditoría", icon: "reporte", group: "Administración", render: auditoria, perm: ["auditoria.ver"] },
];
// cada pantalla se ve con cualquiera de sus permisos; la base filtra además los datos y rechaza lo que no corresponde
const allowed = (v) => !!me && (me.superadmin || v.perm.some((p) => me.can(p)));
const diagramOnly=()=>!!me&&!me.superadmin&&me.can("servicios.diagrama")&&(me.perms||[]).every(p=>["servicios.diagrama","reservas.ver"].includes(p));
const views = () => VIEWS.filter(v=>allowed(v)&&(!diagramOnly()||v.id==="diagrama"));
const mark = '<img src="/img/logo-panamericano-vector.svg" width="360" height="252" alt="Panamericano de Jujuy S.A." decoding="async">';
const brand = () => h("div", { class: "brand", html: mark });

let user = null, me = null, D = null, BK = [], loadedAt = 0, current = "inicio", pre = {}, main, navEl, sideEl, stampEl, loading = null, timer = null, leave = [], fleetTimer = null;

/* ---------- datos ---------- */
const compute = () => { BK = bookings(D.res, D.pay); };
function reload() {
  if (loading) return loading;
  loading = loadAll().then((d) => { D = d; loadedAt = Date.now(); compute(); badges(); stamp(); if (ctx.viewUpdate) ctx.viewUpdate(); else if (main) draw(); ctx.redrawDrawer?.(); }).finally(() => { loading = null; });
  return loading;
}
const modalOpen = () => !!document.querySelector(".drawer, .modal");
// se actualiza solo cada tanto y al volver a la pestaña, pero nunca mientras hay un formulario abierto
function autoRefresh() {
  if (document.hidden || !user || modalOpen() || Date.now() - loadedAt < 60000) return;
  reload().catch(() => {});
}

const ctx = {
  can: (p) => !!me?.can(p), me: () => me,
  data: () => D, bks: () => BK, routeName: (id) => routeName(D.content, id),
  go: (id, params = {}) => { pre = params; if (location.hash === "#/" + id) draw(); else location.hash = "#/" + id; },
  open: (code, opts) => openBooking(ctx, code, opts), reload, redraw: () => draw(),
  viewUpdate: null, redrawDrawer: null, onDrawerClose: () => { ctx.redrawDrawer = null; },
  // lo que una pantalla necesita soltar al irse (temporizadores, mapas, conexiones en vivo)
  cleanup: (fn) => { leave.push(fn); },
  // cobros que apuntan a una reserva que ya no existe (alguien la borró a mano): se avisan, no se pierden
  alerts: () => {
    const o = orphanPayments(D.res, D.pay).filter((p) => p.paid_at >= addDays(D.since, 62));
    // pagos online que no coinciden con lo pedido (por ejemplo una transferencia por otro monto): hay que mirarlos en la cuenta del proveedor
    const rev = (D.review || []).map((r) => h("button", { type: "button", class: "warn warn--btn", onclick: () => ctx.open(r.code) },
      `Pago online para revisar: reserva ${r.code} (${r.provider === "talo" ? "transferencia" : "Mercado Pago"}, se esperaban ${money(+r.amount)}). Mirá lo que llegó en tu cuenta de ${r.provider === "talo" ? "Talo" : "Mercado Pago"} y registralo en la reserva.`));
    return h("div", {}, ...rev, o.length ? h("button", { type: "button", class: "warn warn--btn", onclick: () => ctx.go("cobros", {}) }, `${o.length} ${o.length === 1 ? "cobro apunta" : "cobros apuntan"} a reservas que ya no existen (${money(o.reduce((a, p) => a + (p.kind === "devolucion" ? -p.amount : p.amount), 0))}). Revisalos en Cobros.`) : null);
  },
};

/* ---------- pantallas de entrada ---------- */
const entry = (kids) => h("div", { class: "entry" },
  h("aside", { class: "entry__art" }, brand(), h("div"), h("div", { class: "entry__copy" },
    h("p", { class: "entry__big" }, "Reservas, cobros y finanzas en un solo lugar."), h("p", {}, "La gestión de la empresa, sin tocar la web."))),
  h("main", { class: "entry__form" }, ...kids));

function loginScreen(error) {
  const email = h("input", { type: "text", id: "em", autocomplete: "username", autocapitalize: "none", spellcheck: "false", required: true });
  const pass = h("input", { type: "password", id: "pw", autocomplete: "current-password", required: true });
  const err = h("p", { class: "err", role: "alert" }, error || "");
  const btn = h("button", { class: "btn", type: "submit" }, "Entrar");
  app.replaceChildren(entry([h("h1", {}, "Gestión de Panamericano"), h("p", { class: "lead" }, "Ingresá con tu usuario de administración."),
    h("form", { class: "login", onsubmit: async (e) => {
      e.preventDefault(); err.textContent = ""; btn.disabled = true; btn.textContent = "Entrando…";
      try { await signIn(email.value.trim(), pass.value); await boot(); } catch (x) { err.textContent = plainErr(x); btn.disabled = false; btn.textContent = "Entrar"; }
    } }, h("div", { class: "field" }, h("label", { for: "em" }, "Usuario o email"), email), h("div", { class: "field" }, h("label", { for: "pw" }, "Contraseña"), pass), err, btn),
    h("p", { class: "hint" }, "¿Vendés en boletería o a bordo? Entrá por ", h("a", { href: "/entrar" }, "la entrada única"), ", que te lleva a lo tuyo.")]));
  email.focus();
}
const messageScreen = (title, text, ...btns) => app.replaceChildren(entry([h("h1", {}, title), h("p", { class: "lead" }, text), ...btns]));
const retry = () => h("button", { class: "btn btn--primary", type: "button", onclick: () => boot() }, "Reintentar");

let discPending = [], discTimer = null, discountInbox = null;   // descuentos esperando autorización (ver watchDiscounts)
/* ---------- armazón ---------- */
function badges() {
  if (!navEl) return;
  const n = { pendientes: BK.filter((b) => b.status === "pendiente" && b.date >= todayJ()).length, porcobrar: pending(BK).length, alertas: openAlerts().length, descuentos: discPending.length };
  views().forEach((v) => { const b = navEl.querySelector(`[data-id="${v.id}"] .nav__n`); if (!b) return; const c = n[v.badge] || 0; b.textContent = c > 99 ? "99+" : String(c); b.hidden = !c; b.title = v.badge === "pendientes" ? "Reservas por confirmar" : v.badge === "alertas" ? "Alertas de la flota sin atender" : v.badge === "descuentos" ? "Descuentos esperando autorización" : "Reservas con saldo por cobrar"; });
}
const stamp = () => { if (stampEl) stampEl.textContent = "Actualizado " + new Intl.DateTimeFormat("es-AR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Argentina/Jujuy" }).format(loadedAt); };

function shell() {
  discountInbox?.stop();discountInbox=null;
  if(me.can("boleteria.descuentos")) discountInbox=createDiscountInbox({
    rpc:async(fn,args)=>{const {data,error}=await sb.rpc(fn,args);if(error)throw error;return data;},
    errorText:plainErr,backgroundPush:true,openDetails:()=>ctx.go("descuentos"),onPending:rows=>{discPending=rows;badges();}
  });
  main = h("main", { class: "main main--erp", id: "main", tabindex: "-1" });
  navEl = h("nav", { class: "side__nav", "aria-label": "Secciones" });
  let last = null;
  views().forEach((v) => {
    if (v.group !== last) { last = v.group; if (v.group) navEl.append(h("p", { class: "side__group" }, v.group)); }
    navEl.append(h("button", { type: "button", "data-id": v.id, onclick: () => ctx.go(v.id) }, icon(v.icon), h("span", {}, v.label), v.badge && h("span", { class: "nav__n", hidden: true })));
  });
  stampEl = h("span", { class: "stamp", role: "status" });
  const refreshBtn = h("button", { type: "button", class: "ico", "aria-label": "Actualizar los datos", title: "Actualizar los datos", onclick: async () => { refreshBtn.disabled = true; try { await reload(); toast("Datos actualizados.", "ok", 2000); } catch (e) { toast(plainErr(e), "err", 7000); } finally { refreshBtn.disabled = false; } } }, icon("refresh", 20));
  sideEl = h("aside", { class: "side" }, h("div", { class: "livery", "aria-hidden": "true" }),
    h("div", { class: "side__bar" }, brand(), h("button", { type: "button", class: "side__toggle", "aria-label": "Abrir el menú", "aria-expanded": "false", onclick: (e) => { const o = sideEl.classList.toggle("is-open"); e.currentTarget.setAttribute("aria-expanded", String(o)); } }, icon("menu", 22), h("span", { class: "side__toggle__t" }, "Menú"))),
    h("div", { class: "side__body" }, navEl,
      h("div", { class: "side__foot" }, h("small", {}, me.name && me.name !== user.email ? h("strong", { class: "block" }, me.name) : null, user.email),
        me.apps?.web && h("a", { class: "link", href: "/admin" }, icon("external", 16), "Editar la web"),
        me.apps?.boleteria && h("a", { class: "link", href: "/boleteria" }, icon("external", 16), "Ir a Boletería"),
        h("button", { type: "button", class: "link", onclick: async () => { await discountInbox?.revokeDeviceNotices(); await signOut(); user = null; clearInterval(timer); clearInterval(fleetTimer); discountInbox?.stop(); discountInbox=null; discPending=[]; fleet.clear(); await boot(); } }, icon("logout", 17), "Cerrar sesión"))));
  app.replaceChildren(h("div", { class: "layout erp" }, h("a", { class: "skip", href: "#main" }, "Saltar al contenido"), sideEl,
    h("div", { class: "content" }, h("header", { class: "top top--erp" }, discountInbox?.button, stampEl, refreshBtn), main)));
  badges(); stamp();
}

function draw() {
  const list = views();
  const v = list.find((x) => x.id === current) || list[0];
  navEl.querySelectorAll("button[data-id]").forEach((b) => b.setAttribute("aria-current", String(b.dataset.id === v.id)));
  document.title = `${v.label} · Gestión de Panamericano`;
  ctx.viewUpdate = null;
  for (const fn of leave.splice(0)) { try { fn(); } catch (e) { console.warn("[erp] al salir de la pantalla", e); } }
  const params = pre; pre = {};
  let node;
  try { node = v.render(ctx, params); if (v.group === "Flota" && !ctx.viewUpdate) ctx.viewUpdate = () => {}; } // Flota se actualiza sola: el redibujado general borraría un dibujo o una edición en curso
  catch (e) { console.error(e); node = h("div", { class: "page" }, h("p", { class: "err", role: "alert" }, "No se pudo mostrar esta pantalla. Probá actualizar los datos."), retryBtn()); }
  main.replaceChildren(node);
  sideEl.classList.remove("is-open"); sideEl.querySelector(".side__toggle")?.setAttribute("aria-expanded", "false");
}
const retryBtn = () => h("button", { class: "btn", type: "button", onclick: () => reload().then(draw).catch((e) => toast(plainErr(e), "err", 7000)) }, "Actualizar");

function route() {
  const id = location.hash.replace(/^#\//, "").split(/[?/]/)[0];
  const changed = id && views().some((v) => v.id === id) ? id : views()[0]?.id;
  if (!main) return;
  current = changed; draw();
  scrollTo(0, 0); main.querySelector(".title")?.setAttribute("tabindex", "-1");
}

/* ---------- arranque ---------- */
export async function boot() {
  discountInbox?.stop();discountInbox=null;discPending=[];
  if (!configured) return messageScreen("Falta conectar la base de datos", "Este sistema usa la misma base de datos que la web. Seguí los pasos del README, sección «Panel de administración».");
  let session;
  try { session = await getSession(); } catch (e) { return messageScreen("No pudimos cargar", plainErr(e), retry()); }
  if (!session) return loginScreen();
  user = session.user;
  const out = h("button", { class: "btn", type: "button", onclick: async () => { await signOut(); me = null; await boot(); } }, "Salir");
  try { me = await accessMe(user.id); } catch (e) { return messageScreen("No pudimos cargar", plainErr(e), retry()); }
  if (!me.active) return messageScreen("Acceso bloqueado", `El acceso de la cuenta ${user.email} está bloqueado. Pedile a quien administra los usuarios que lo habilite.`, out);
  if (!views().length) {
    // no tiene nada en Gestión: se le ofrecen las aplicaciones a las que sí puede entrar
    const go = [["web", "Ir al panel de la web", "/admin"], ["boleteria", "Ir a Boletería", "/boleteria"], ["guarda", "Ir a A bordo", "/guarda"]].filter(([k]) => me.apps?.[k]);
    return messageScreen("Sin permiso", go.length ? `La cuenta ${user.email} no tiene permisos en Gestión, pero puede entrar a otra aplicación.` : `La cuenta ${user.email} todavía no tiene permisos. Pedíselos a quien administra los usuarios.`, ...go.map(([, t, href]) => h("a", { class: "btn btn--primary", href }, t)), out);
  }
  try { D = await loadAll(); loadedAt = Date.now(); compute(); }
  catch (e) {
    if (e.setup) return messageScreen("Falta un paso en la base de datos", "Para llevar cobros y gastos hay que crear dos tablas nuevas. Se hace una sola vez, y no toca nada de lo que ya hay: en Supabase → SQL Editor → New query, pegá todo el archivo supabase/erp.sql del repositorio y tocá Run. Después volvé acá.", retry());
    return messageScreen("No pudimos cargar", plainErr(e), retry());
  }
  shell();
  route();
  clearInterval(timer); timer = setInterval(autoRefresh, 30000);
  if (me.can("flota.ver")) watchFleetBadge();
  
}

// La insignia de alertas del menú: se carga en segundo plano y se actualiza sola. Si la flota todavía no está activada en la base, no aparece y no molesta.
function watchFleetBadge() {
  clearInterval(fleetTimer);
  const refresh = async () => { try { if (!fleet.get()) await fleet.ensure(); else fleet.patchAlerts(await fetchOpenAlerts(2)); badges(); } catch { /* flota sin activar o sin conexión */ } };
  refresh(); fleetTimer = setInterval(() => { if (!document.hidden && user) refresh(); }, 45000);
}
fleet.on((w) => { if (w === "alerts" || w === "load") badges(); }); // la insignia de alertas sigue a los datos de la flota
addEventListener("hashchange", () => { if (user && main && document.body.contains(main)) route(); });
document.addEventListener("visibilitychange", autoRefresh);
addEventListener("online", autoRefresh);
boot();

