// Auditoría: cada alta, cambio o baja en la base, con quién, cuándo, desde dónde y qué cambió.
// El registro lo escribe la base sola (supabase/actualizar-2026-12-13b-auditoria.sql); esta pantalla solo lo lee con
// public.audit_list, que controla el permiso «Ver la auditoría». Nadie puede cambiar ni borrar el registro desde acá.
import { h, icon, chip, kpi, table, input, drawer, put, download } from "./kit.js";
import { plainErr } from "../admin/ui.js";
import { sb } from "./api.js";
import { toCsv } from "./model.js";
import { pageHead } from "./views-ops.js";

// nombres en llano de las tablas (las que no están acá se muestran con su nombre técnico)
export const TABLES = {
  reservations: "Reservas", payments: "Cobros y devoluciones", expenses: "Gastos", payment_orders: "Pagos online",
  payment_events: "Avisos de Mercado Pago", payment_attempts: "Intentos de pago online", tickets: "Boletos", ticket_keys: "Clave de los boletos",
  staff: "Vendedores y guardas", quotas: "Cupos externos", notices: "Avisos a pasajeros", site_content: "Contenido de la web",
  admins: "Administradores generales", "auth.users": "Cuentas (inicio de sesión)", acc_users: "Usuarios", acc_user_roles: "Perfiles de cada usuario",
  acc_user_overrides: "Permisos dados o quitados aparte", acc_roles: "Perfiles", acc_role_permissions: "Permisos de cada perfil",
  acc_permissions: "Catálogo de permisos", acc_log: "Registro de usuarios y permisos", vehicles: "Vehículos", geofences: "Geocercas",
  fleet_routes: "Recorridos", fleet_route_stops: "Paradas de los recorridos", fleet_trips: "Viajes de la flota", fleet_trip_stops: "Paradas de los viajes",
  fleet_alerts: "Alertas de la flota", fleet_settings: "Límites de la flota", geofence_events: "Entradas y salidas de geocercas",
};
const ACC = { alta: ["Alta", "ok"], cambio: ["Cambio", "warn"], baja: ["Baja", "bad"] };
const VIA = {
  usuario: "Una persona del sistema", servidor: "El servidor (pagos online, usuarios)", web: "La web pública (sin sesión)",
  cuentas: "Inicio de sesión / cuentas", base: "Directo en la base",
};
const ACC_LOG = {
  usuario_alta: "Creó el usuario", usuario_cambio: "Cambió perfiles o permisos", perfil_alta: "Creó el perfil", perfil_cambio: "Cambió el perfil",
  perfil_baja: "Borró el perfil", general_alta: "Lo nombró administrador general", general_baja: "Le sacó administrador general",
  venta: "Cambió la venta en boletería o a bordo", contrasena: "Cambió la contraseña", acceso_bloqueado: "Bloqueó el acceso", acceso_habilitado: "Habilitó el acceso",
};

const tname = (t) => TABLES[t] || t;
const when = (ts) => (ts ? new Intl.DateTimeFormat("es-AR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "America/Argentina/Jujuy" }).format(new Date(ts)) : "—");
const dayJ = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Jujuy" }).format(d); // AAAA-MM-DD en hora de Jujuy
const startJ = (iso) => (iso ? new Date(`${iso}T00:00:00-03:00`).toISOString() : null);
const endJ = (iso) => (iso ? new Date(`${iso}T23:59:59.999-03:00`).toISOString() : null);
const val = (v) => (v == null ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));
const who = (f) => f.nombre || (f.actor ? "Persona sin ficha" : VIA[f.via] || f.via);
const why = (e) => {
  const m = String(e?.message || e || "");
  const x = /^(PERMISO|DATOS|SESION):(.*)$/s.exec(m);
  if (x) return x[2].trim();
  if (/audit_list|could not find the function|PGRST202|42883/i.test(m)) return "Falta activar la auditoría en la base: pegá supabase/actualizar-2026-12-13b-auditoria.sql en Supabase (SQL Editor) y tocá Run.";
  return plainErr(e);
};

// qué cambió, en una línea (para la tabla)
function resumen(f) {
  if (f.tabla === "acc_log" && f.despues?.action) return `${ACC_LOG[f.despues.action] || f.despues.action}${f.despues.target_name ? ": " + f.despues.target_name : ""}`;
  if (f.accion === "cambio") return Object.keys(f.despues || {}).filter((k) => k !== "updated_at").join(", ");
  const d = f.despues || f.antes || {};
  const pick = ["code", "passenger_name", "name", "login", "email", "amount", "description", "status", "action"].filter((k) => d[k] != null && d[k] !== "");
  return pick.slice(0, 3).map((k) => val(d[k])).join(" · ");
}

export function auditoria(ctx, pre = {}) {
  const today = dayJ(new Date()), weekAgo = dayJ(new Date(Date.now() - 6 * 864e5));
  const S = { desde: pre.desde || weekAgo, hasta: pre.hasta || today, tabla: pre.tabla || "", accion: "", actor: "", via: "", q: "" };
  let R = null, filas = [];
  const out = h("div", { class: "vstack" });
  const acts = h("div", { class: "tools" });
  let seq = 0;

  const args = (extra = {}) => ({
    p_desde: startJ(S.desde), p_hasta: endJ(S.hasta), p_tabla: S.tabla || null, p_accion: S.accion || null,
    p_actor: S.actor || null, p_via: S.via || null, p_buscar: S.q || null, ...extra,
  });
  async function call(extra) { const { data, error } = await sb.rpc("audit_list", args(extra)); if (error) throw error; return data; }

  async function load() {
    const n = ++seq;
    put(out, h("p", { class: "empty" }, "Cargando el registro…"));
    try { const r = await call(); if (n !== seq) return; R = r; filas = r.filas; draw(); }
    catch (e) { if (n === seq) put(out, h("div", { class: "empty" }, h("strong", {}, why(e)))); }
  }
  async function more(btn) {
    btn.disabled = true;
    try { const r = await call({ p_antes_de: filas.at(-1).id }); filas = filas.concat(r.filas); R = { ...R, mas: r.mas }; draw(); }
    catch (e) { btn.disabled = false; put(btn, why(e)); }
  }
  async function exportCsv(btn) {
    btn.disabled = true;
    try {
      let all = filas.slice(), mas = R.mas;
      while (mas && all.length < 5000) { const r = await call({ p_antes_de: all.at(-1).id, p_limite: 500 }); all = all.concat(r.filas); mas = r.mas; }
      download(`auditoria-${S.desde}-a-${S.hasta}.csv`, toCsv([
        ["Fecha y hora", (f) => when(f.at)], ["Acción", (f) => ACC[f.accion]?.[0] || f.accion], ["Sección", (f) => tname(f.tabla)], ["Registro", (f) => f.fila],
        ["Quién", (f) => who(f)], ["Desde", (f) => VIA[f.via] || f.via], ["Qué cambió", (f) => resumen(f)],
        ["Antes", (f) => (f.antes ? JSON.stringify(f.antes) : "")], ["Después", (f) => (f.despues ? JSON.stringify(f.despues) : "")],
      ], all));
    } catch (e) { put(btn, why(e)); }
    btn.disabled = false;
  }

  function detail(f) {
    const keys = [...new Set([...Object.keys(f.antes || {}), ...Object.keys(f.despues || {})])];
    const rows = keys.map((k) => ({ k, a: f.antes?.[k], d: f.despues?.[k] }));
    drawer({
      title: `${ACC[f.accion]?.[0] || f.accion} en ${tname(f.tabla)}`, sub: when(f.at),
      body: h("div", { class: "vstack" },
        h("dl", { class: "facts" },
          h("dt", {}, "Quién"), h("dd", {}, who(f)), h("dt", {}, "Desde"), h("dd", {}, VIA[f.via] || f.via),
          f.origen && [h("dt", {}, "Pedido"), h("dd", { class: "mono" }, f.origen)],
          h("dt", {}, "Registro"), h("dd", { class: "mono" }, f.fila || "—"), h("dt", {}, "Sección"), h("dd", {}, tname(f.tabla))),
        f.tabla === "acc_log" && f.despues?.action && h("p", {}, h("strong", {}, ACC_LOG[f.despues.action] || f.despues.action), f.despues.target_name ? ` · ${f.despues.target_name}` : ""),
        table({ label: "Datos", rows, empty: "Sin datos.", cols: [
          { h: "Dato", c: (r) => h("span", { class: "mono" }, r.k) },
          ...(f.accion !== "alta" ? [{ h: f.accion === "baja" ? "Tenía" : "Antes", c: (r) => h("span", { class: "mono" }, val(r.a)) }] : []),
          ...(f.accion !== "baja" ? [{ h: f.accion === "alta" ? "Quedó" : "Después", c: (r) => h("span", { class: "mono" }, val(r.d)) }] : []),
        ] }),
        f.accion === "cambio" && h("p", { class: "hint" }, "En un cambio se guarda solo lo que cambió.")),
    });
  }

  function draw() {
    const pa = R.por_accion || {};
    const desde = input({ label: "Desde", type: "date", value: S.desde, maxv: today });
    const hasta = input({ label: "Hasta", type: "date", value: S.hasta, maxv: today });
    const tablas = [...new Set([...(R.por_tabla || []).map((x) => x.tabla), ...(R.estado?.auditadas || [])])].sort((a, b) => tname(a).localeCompare(tname(b)));
    const tabla = input({ label: "Sección", value: S.tabla, options: [["", "Todas"], ...tablas.map((t) => [t, tname(t)])] });
    const accion = input({ label: "Acción", value: S.accion, options: [["", "Todas"], ["alta", "Altas"], ["cambio", "Cambios"], ["baja", "Bajas"]] });
    const personas = (R.por_persona || []).filter((p) => p.actor);
    const seen = new Set();
    const actor = input({ label: "Persona", value: S.actor, options: [["", "Todas"], ...personas.filter((p) => !seen.has(p.actor) && seen.add(p.actor)).map((p) => [p.actor, p.nombre || "Persona sin ficha"])] });
    const via = input({ label: "Desde", value: S.via, options: [["", "Todos lados"], ...Object.entries(VIA)] });
    const q = input({ label: "Buscar", value: S.q, placeholder: "código, nombre, monto…", cls: "grow" });
    const apply = () => { S.desde = desde.get() || weekAgo; S.hasta = hasta.get() || today; S.tabla = tabla.get(); S.accion = accion.get(); S.actor = actor.get(); S.via = via.get(); S.q = q.get().trim(); load(); };
    [desde, hasta, tabla, accion, actor, via].forEach((f) => f.input.addEventListener("change", apply));
    q.input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); apply(); } });

    put(acts, h("button", { type: "button", class: "btn btn--ghost", onclick: (e) => exportCsv(e.currentTarget) }, icon("descargar", 18), "Descargar (CSV)"));
    const falta = R.estado?.sin_auditar || [];
    put(out,
      falta.length && h("p", { class: "warn" }, `Hay ${falta.length === 1 ? "una tabla nueva" : falta.length + " tablas nuevas"} sin auditar: ${falta.join(", ")}. Para sumarlas, en Supabase (SQL Editor): select public.audit_attach_all();`),
      h("div", { class: "kpis kpis--sm" },
        kpi({ label: "Movimientos", value: String(R.total), sub: `del ${S.desde.split("-").reverse().join("/")} al ${S.hasta.split("-").reverse().join("/")}` }),
        kpi({ label: "Altas", value: String(pa.alta || 0), go: () => { S.accion = "alta"; load(); } }),
        kpi({ label: "Cambios", value: String(pa.cambio || 0), go: () => { S.accion = "cambio"; load(); } }),
        kpi({ label: "Bajas", value: String(pa.baja || 0), tone: pa.baja ? "warn" : "", go: () => { S.accion = "baja"; load(); } })),
      h("div", { class: "tools" }, desde.el, hasta.el, tabla.el, accion.el, actor.el, via.el, q.el),
      h("div", { class: "cols" },
        h("section", { class: "panel" }, h("h3", {}, "Quién hizo más cambios"),
          table({ label: "Por persona", rows: (R.por_persona || []).slice(0, 8), empty: "Nadie.", onRow: (p) => { if (p.actor) { S.actor = p.actor; load(); } }, cols: [
            { h: "Quién", c: (p) => p.nombre || (p.actor ? "Persona sin ficha" : VIA[p.via] || p.via) }, { h: "Movimientos", num: true, c: (p) => String(p.n) }] })),
        h("section", { class: "panel" }, h("h3", {}, "Dónde hubo más cambios"),
          table({ label: "Por sección", rows: (R.por_tabla || []).slice(0, 8), empty: "Nada.", onRow: (t) => { S.tabla = t.tabla; load(); }, cols: [
            { h: "Sección", c: (t) => tname(t.tabla) }, { h: "Movimientos", num: true, c: (t) => String(t.n) }] }))),
      table({ label: "Movimientos", rows: filas, onRow: detail, empty: "No hay movimientos con ese filtro.", cols: [
        { h: "Cuándo", c: (f) => h("span", { class: "mono" }, when(f.at)) },
        { h: "Acción", c: (f) => chip(...(ACC[f.accion] || [f.accion])) },
        { h: "Sección", c: (f) => h("span", {}, tname(f.tabla), f.fila && h("small", { class: "sub block mono" }, f.fila)) },
        { h: "Quién", c: (f) => h("span", {}, who(f), f.actor && h("small", { class: "sub block" }, VIA[f.via] || f.via)) },
        { h: "Qué", c: (f) => resumen(f) || h("span", { class: "sub" }, "—") }] }),
      R.mas && h("button", { type: "button", class: "btn btn--ghost", onclick: (e) => more(e.currentTarget) }, "Ver más"),
      h("p", { class: "hint" }, "Se registra todo lo que se carga, cambia o borra en la base, también lo que hace el servidor de pagos y los inicios de sesión. ",
        "No se registran las posiciones que mandan los GPS cada pocos segundos. Tocá un movimiento para ver los datos de antes y de después."));
  }

  load();
  return h("div", { class: "page" }, pageHead("Auditoría", "Quién cargó, cambió o borró qué, y cuándo. El registro lo lleva la base y no se puede cambiar ni borrar desde acá.", acts), out);
}
