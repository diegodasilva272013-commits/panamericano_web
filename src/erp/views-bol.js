// Boletería en el ERP: vendedores (usuarios para vender en el mostrador) y cupos para plataformas externas.
import { h, icon, chip, kpi, table, input, drawer, put, download } from "./kit.js";
import { toast, confirmBox, plainErr } from "../admin/ui.js";
import { sb } from "./api.js";
import { money, todayJ, addDays, fmtDay, r2, toCsv } from "./model.js";
import { routeName } from "./trips.js";
import { pageHead } from "./views-ops.js";

const STAFF_DOMAIN = "boleteria.panamericano.app";
const why = (e) => { const m = String(e?.message || e || ""); const x = /^([A-Z_]+):(.*)$/s.exec(m); return x ? (x[1] === "SEAT_TAKEN" ? `El asiento ${x[2]} ya está vendido o reservado.` : x[2].trim()) : /permission denied|does not exist|PGRST20/i.test(m) ? "Falta activar la boletería en la base: ejecutá supabase/boleteria.sql en Supabase." : plainErr(e); };
async function staffApi(body) {
  const { data } = await sb.auth.getSession();
  let r, json = null;
  try { r = await fetch("/api/staff", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token || ""}` }, body: JSON.stringify(body) }); json = await r.json().catch(() => null); }
  catch { throw new Error("No hay conexión. Probá de nuevo."); }
  if (!r.ok) throw new Error(json?.message || "No se pudo completar.");
  return json;
}
const genPass = () => { const a = "abcdefghjkmnpqrstuvwxyz23456789"; const b = crypto.getRandomValues(new Uint8Array(10)); return [...b].map((x) => a[x % a.length]).join(""); };

/* =========================================================== VENDEDORES */
export function vendedores(ctx) {
  const out = h("div", { class: "vstack" });
  let list = [], sales = [];
  const fill = () => {
    const today = todayJ();
    const byBol = new Map();
    for (const t of sales) { const k = t.boleteria; const x = byBol.get(k) || { n: 0, total: 0 }; if (!t.voided_at) { x.n++; x.total += +t.price || 0; } byBol.set(k, x); }
    put(out,
      h("div", { class: "kpis kpis--sm" },
        kpi({ label: "Vendedores activos", value: String(list.filter((s) => s.active).length), sub: `${list.length} en total` }),
        ...[...byBol.entries()].slice(0, 4).map(([k, v]) => kpi({ label: `Hoy · ${k}`, value: money(v.total), sub: `${v.n} boleto${v.n === 1 ? "" : "s"}` }))),
      table({ label: "Vendedores", empty: "Todavía no hay vendedores, guardas ni ayudantes. Tocá «Crear un usuario».", rows: list, onRow: (s) => form(s), cols: [
        { h: "Vendedor", c: (s) => h("span", {}, h("strong", {}, s.name), h("small", { class: "sub block mono" }, s.username)) },
        { h: "Dónde vende", c: (s) => (s.role === "guarda" ? h("span", {}, "A bordo", h("small", { class: "sub block" }, "guarda o ayudante")) : s.boleteria) },
        { h: "Estado", c: (s) => chip(s.active ? "Activo" : "Sin acceso", s.active ? "ok" : "off") },
        { h: "Alta", c: (s) => fmtDay(String(s.created_at).slice(0, 10)) }] }),
      h("p", { class: "hint" }, "Cada vendedor entra en ", h("a", { href: "/boleteria", target: "_blank", rel: "noopener" }, location.host + "/boleteria"), " con su usuario y contraseña, y vende los pasajes que suben en su boletería. Los guardas y ayudantes del chofer (los que viajan en el coche) entran en ", h("a", { href: "/guarda", target: "_blank", rel: "noopener" }, location.host + "/guarda"), " desde el celular y venden a bordo. Lo que se vende en un lado se descuenta al instante de la web y de todos los demás."));
  };
  async function load() {
    const [s, t] = await Promise.all([
      sb.from("staff").select("*").order("boleteria").order("name"),
      sb.from("tickets").select("boleteria,price,voided_at,issued_at").gte("issued_at", new Date(Date.parse(todayJ() + "T00:00:00-03:00")).toISOString()),
    ]);
    if (s.error) { put(out, h("div", { class: "empty" }, h("strong", {}, why(s.error)))); return; }
    list = s.data || []; sales = t.data || []; fill();
  }

  function form(s) {
    const isNew = !s, bols = (ctx.data().content.boleterias || []).map((b) => b.name);
    const f = {
      name: input({ label: "Nombre y apellido", value: s?.name || "", required: true, max: 60 }),
      user: input({ label: "Usuario para entrar", value: s?.username || "", placeholder: "por ejemplo: ana.tilcara", hint: "En minúsculas, sin espacios." }),
      role: input({ label: "Qué hace", options: [["boleteria", "Vende en una boletería (mostrador)"], ["guarda", "Viaja en el coche (guarda o ayudante del chofer): vende y controla a bordo, desde el celular"]], value: s?.role || "boleteria" }),
      bol: input({ label: "Boletería", options: bols.map((b) => [b, b]), value: s?.boleteria && s.boleteria !== "A bordo" ? s.boleteria : bols[0] }),
      pass: input({ label: isNew ? "Contraseña" : "Nueva contraseña (opcional)", value: isNew ? genPass() : "", hint: isNew ? "Generada al azar: anotala y pasásela al vendedor. Se puede cambiar." : "Dejalo vacío para no cambiarla." }),
    };
    if (!isNew) { f.user.input.disabled = true; }
    const active = h("input", { type: "checkbox", checked: s ? s.active : true });
    let busy = false;
    const save = h("button", { type: "submit", class: "btn btn--primary" }, isNew ? "Crear el vendedor" : "Guardar");
    const fm = h("form", { class: "payform payform--flat", novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); if (busy) return;
      const name = f.name.get().trim(), username = f.user.get().trim().toLowerCase(), pass = f.pass.get().trim();
      f.name.error(""); f.user.error(""); f.pass.error("");
      if (name.length < 2) return f.name.error("Escribí el nombre.");
      if (isNew && !/^[a-z0-9._-]{3,30}$/.test(username)) return f.user.error("Usá minúsculas, números, punto o guion (3 a 30).");
      if ((isNew || pass) && pass.length < 8) return f.pass.error("Al menos 8 caracteres.");
      busy = true; save.disabled = true;
      try {
        const role = f.role.get() === "guarda" ? "guarda" : "boleteria", boleteria = role === "guarda" ? "A bordo" : f.bol.get();
        if (isNew) await staffApi({ action: "create", username, password: pass, name, boleteria, role });
        else {
          const { error } = await sb.from("staff").update({ name, boleteria, role, active: active.checked }).eq("user_id", s.user_id);
          if (error) throw error;
          if (pass) await staffApi({ action: "password", user_id: s.user_id, password: pass });
        }
        dr.close(); await load();
        if (isNew) await confirmBox(h("div", {}, h("h3", {}, "Vendedor creado"), h("p", {}, "Pasale estos datos para entrar:"),
          h("p", { class: "mono" }, `Dirección: ${location.host}/${f.role.get() === "guarda" ? "guarda" : "boleteria"}`), h("p", { class: "mono" }, `Usuario: ${username}`), h("p", { class: "mono" }, `Contraseña: ${pass}`)), "Listo", false);
        else toast(pass ? "Datos y contraseña actualizados." : "Vendedor actualizado.", "ok");
      } catch (x) { toast(why(x), "err", 8000); busy = false; save.disabled = false; }
    } }, f.name.el, f.user.el, f.role.el, f.bol.el, f.pass.el,
      !isNew && h("label", { class: "check" }, active, h("span", {}, "Puede entrar y vender")),
      h("div", { class: "payform__act" }, save));
    const syncRole = () => { f.bol.el.hidden = f.role.get() === "guarda"; };
    f.role.input.addEventListener("change", syncRole); syncRole();
    const dr = drawer({ title: isNew ? "Crear un vendedor, guarda o ayudante" : s.name, sub: isNew ? "Usuario y contraseña para vender en el mostrador o a bordo" : `${s.username}@ · ${s.role === "guarda" ? "guarda o ayudante, a bordo" : s.boleteria}`, body: fm });
    f.name.input.focus();
  }

  ctx.viewUpdate = () => {};
  load();
  return h("div", { class: "page" }, pageHead("Vendedores y guardas", "Usuarios para vender: en el mostrador de una boletería o a bordo (guardas y ayudantes del chofer), con los mismos asientos que la web.",
    h("a", { class: "btn btn--ghost", href: "/boleteria", target: "_blank", rel: "noopener" }, icon("external", 18), "Abrir la boletería"),
    ctx.can("usuarios.administrar") && h("button", { type: "button", class: "btn btn--primary", onclick: () => form(null) }, icon("plus", 18), "Crear un usuario")), out);
}

/* =========================================================== CUPOS EXTERNOS */
export function cupos(ctx) {
  const out = h("div", { class: "vstack" });
  const fill = () => {
    const d = ctx.data(), today = todayJ();
    const by = new Map();
    for (const r of d.res) {
      if (r.source !== "externo") continue;
      const g = by.get(r.code) || { code: r.code, platform: r.boleteria || r.passenger_name.replace(/^Cupo /, ""), route: r.route_id, date: r.trip_date, time: r.trip_time, live: [], released: 0, note: r.note };
      if (r.status === "cancelada") g.released++; else g.live.push(r.seat);
      by.set(r.code, g);
    }
    const rows = [...by.values()].filter((g) => g.date >= addDays(today, -1)).sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
    const seats = rows.reduce((a, g) => a + g.live.length, 0);
    put(out,
      h("div", { class: "kpis kpis--sm" }, kpi({ label: "Asientos en cupos", value: String(seats), sub: `${rows.length} salida${rows.length === 1 ? "" : "s"}` })),
      table({ label: "Cupos", empty: "No hay cupos asignados. Tocá «Asignar un cupo».", rows, onRow: (g) => detail(g), cols: [
        { h: "Salida", c: (g) => h("span", {}, h("strong", {}, `${fmtDay(g.date)} · ${g.time}`), h("small", { class: "sub block" }, routeName(d.content, g.route))) },
        { h: "Plataforma", c: (g) => h("strong", {}, g.platform) },
        { h: "Asientos", c: (g) => g.live.length ? g.live.slice().sort((a, b) => a.localeCompare(b, "es", { numeric: true })).join(", ") : "—" },
        { h: "Estado", c: (g) => chip(g.live.length ? `${g.live.length} apartado${g.live.length === 1 ? "" : "s"}` : "Devuelto", g.live.length ? "warn" : "off") }] }),
      h("p", { class: "hint" }, "Los asientos de un cupo aparecen ocupados en la web y en todas las boleterías al instante. Si la plataforma no los vende, devolvelos y vuelven a estar a la venta."));
  };

  function assign() {
    const d = ctx.data(), today = todayJ();
    const f = {
      route: input({ label: "Servicio", options: d.content.routes.map((r) => [r.id, routeName(d.content, r.id)]) }),
      date: input({ label: "Fecha", type: "date", value: addDays(today, 1), min: today }),
      time: input({ label: "Horario", options: [] }),
      plat: input({ label: "Plataforma", placeholder: "Por ejemplo: Central de Pasajes", max: 60 }),
      n: input({ label: "Cantidad de asientos", type: "number", min: "1", step: "1", value: "10", inputmode: "numeric" }),
      seats: input({ label: "Asientos puntuales (opcional)", placeholder: "Ej.: 41, 42, 43, 44", hint: "Vacío: se toman los primeros libres desde el fondo del coche." }),
      note: input({ label: "Nota (opcional)", max: 200 }),
    };
    const times = () => { const r = d.content.routes.find((x) => x.id === f.route.get()); f.time.input.replaceChildren(...(r?.times || []).map((t) => h("option", { value: t }, t))); };
    f.route.input.addEventListener("change", times); times();
    let busy = false;
    const save = h("button", { type: "submit", class: "btn btn--primary" }, "Apartar los asientos");
    const fm = h("form", { class: "payform payform--flat", novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); if (busy) return;
      f.plat.error(""); f.n.error("");
      const list = f.seats.get().split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
      if (f.plat.get().trim().length < 2) return f.plat.error("Escribí el nombre de la plataforma.");
      const n = Math.round(+f.n.get());
      if (!list.length && !(n > 0)) return f.n.error("Indicá cuántos asientos.");
      busy = true; save.disabled = true;
      try {
        const { data, error } = await sb.rpc("quota_assign", { p_route: f.route.get(), p_date: f.date.get(), p_time: f.time.get(), p_platform: f.plat.get().trim(), p_count: n || list.length, p_seats: list.length ? list : null, p_note: f.note.get() });
        if (error) throw new Error(error.message);
        await ctx.reload(); dr.close(); toast(`Listo: ${data.seats.length} asientos apartados para ${data.platform} (${data.seats.join(", ")}).`, "ok", 7000);
      } catch (x) { toast(why(x), "err", 8000); busy = false; save.disabled = false; }
    } }, f.route.el, h("div", { class: "grid2" }, f.date.el, f.time.el), f.plat.el, h("div", { class: "grid2" }, f.n.el, f.seats.el), f.note.el, h("div", { class: "payform__act" }, save));
    const dr = drawer({ title: "Asignar un cupo", sub: "Asientos que vende una plataforma externa", body: fm });
  }

  function detail(g) {
    const d = ctx.data();
    const picks = new Set();
    const boxes = g.live.slice().sort((a, b) => a.localeCompare(b, "es", { numeric: true })).map((s) => h("label", { class: "check" }, h("input", { type: "checkbox", onchange: (e) => { e.target.checked ? picks.add(s) : picks.delete(s); } }), h("span", {}, `Asiento ${s}`)));
    const release = async (seats) => {
      const txt = seats ? `¿Devolver ${seats.length} asiento${seats.length === 1 ? "" : "s"} (${seats.join(", ")})?` : `¿Devolver los ${g.live.length} asientos del cupo de ${g.platform}?`;
      if (!(await confirmBox(`${txt} Vuelven a estar a la venta en la web y en las boleterías.`, "Devolver", "Volver"))) return;
      const { data, error } = await sb.rpc("quota_release", { p_code: g.code, p_seats: seats });
      if (error) { toast(why(error), "err", 8000); return; }
      await ctx.reload(); dr.close(); toast(`${data.released} asiento${data.released === 1 ? "" : "s"} devuelto${data.released === 1 ? "" : "s"}.`, "ok");
    };
    const body = h("div", { class: "vstack" },
      h("p", {}, h("strong", {}, routeName(d.content, g.route)), ` · ${fmtDay(g.date)} · ${g.time}`),
      g.note ? h("p", { class: "hint" }, g.note) : null,
      g.live.length ? h("div", { class: "vstack" }, h("p", { class: "lbl" }, "Elegí los que la plataforma no vendió"), ...boxes) : h("p", { class: "hint" }, "Este cupo ya se devolvió completo."));
    const foot = g.live.length ? [h("button", { type: "button", class: "btn btn--ghost", onclick: () => release(null) }, "Devolver todos"), h("button", { type: "button", class: "btn btn--primary", onclick: () => (picks.size ? release([...picks]) : toast("Marcá los asientos a devolver.", "err")) }, "Devolver los marcados")] : null;
    const dr = drawer({ title: `Cupo · ${g.platform}`, sub: `${g.live.length} asientos apartados`, body, foot });
  }

  ctx.viewUpdate = fill; fill();
  return h("div", { class: "page" }, pageHead("Cupos externos", "Asientos apartados para plataformas que venden afuera. Se descuentan de la web y de las boleterías en el momento.",
    ctx.can("boleteria.cupos") && h("button", { type: "button", class: "btn btn--primary", onclick: assign }, icon("plus", 18), "Asignar un cupo")), out);
}

/* =========================================================== REGISTRO DE VENTAS DE BOLETERÍA */
const TZ = "America/Argentina/Jujuy";
const stamp = (ts) => new Intl.DateTimeFormat("es-AR", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ts));
const RV = { from: "", to: "", bol: "", win: "", who: "", state: "", q: "", limit: 200 };

export function ventas(ctx) {
  const today = todayJ(); if (!RV.from) { RV.from = today; RV.to = today; }
  let rows = [], staff = new Map(), loaded = false, err = "";
  const out = h("div", { class: "vstack" });
  const bols = (ctx.data().content.boleterias || []).map((b) => b.name);
  // ventanillas (nombre y boletería) para separar las ventas de cada una; vienen de la base
  const wins = ctx.data().wins || new Map(), winName = (t) => (t.window_id ? wins.get(t.window_id)?.name || "Ventanilla" : "");
  const f = {
    from: input({ label: "Desde", type: "date", value: RV.from, maxv: today }),
    to: input({ label: "Hasta", type: "date", value: RV.to, maxv: today }),
    bol: input({ label: "Boletería", options: [["", "Todas"], ...bols.map((b) => [b, b])], value: RV.bol }),
    win: input({ label: "Ventanilla", options: [["", "Todas"], ...[...wins.values()].sort((a, b) => `${a.boleteria} ${a.name}`.localeCompare(`${b.boleteria} ${b.name}`)).map((w) => [w.id, w.name])], value: RV.win }),
    who: input({ label: "Vendedor", options: [["", "Todos"]], value: RV.who }),
    state: input({ label: "Estado", options: [["", "Todos"], ["vigente", "Vigentes"], ["anulado", "Anulados"]], value: RV.state }),
    q: input({ label: "Buscar", placeholder: "Código, nombre o DNI", value: RV.q, cls: "grow" }),
  };
  const nameOf = (uid) => (uid ? staff.get(uid) || "Administración" : "—");
  const pass = (t) => {
    if (RV.bol && t.boleteria !== RV.bol) return false;
    if (RV.win && t.window_id !== RV.win) return false;
    if (RV.who && t.issued_by !== RV.who) return false;
    if (RV.state === "vigente" && t.voided_at) return false;
    if (RV.state === "anulado" && !t.voided_at) return false;
    const q = RV.q.trim().toLowerCase().replace(/[.\s]/g, "");
    if (q && !`${t.code} ${t.passenger_name} ${t.passenger_doc} ${t.sale_code}`.toLowerCase().replace(/[.\s]/g, "").includes(q)) return false;
    return true;
  };
  const jj = (n) => String(n).replace("San Salvador de Jujuy", "Jujuy");
  const fill = () => {
    if (err) { put(out, h("div", { class: "empty" }, h("strong", {}, err))); return; }
    if (!loaded) { put(out, h("p", { class: "hint" }, "Cargando las ventas…")); return; }
    const list = rows.filter(pass), live = list.filter((t) => !t.voided_at);
    const sum = (m) => r2(live.filter((t) => t.method === m).reduce((a, t) => a + (+t.price || 0), 0));
    const by = new Map();
    for (const t of live) { const k = nameOf(t.issued_by) + " · " + t.boleteria + (t.window_id ? " · " + winName(t) : ""); const x = by.get(k) || { n: 0, total: 0 }; x.n++; x.total += +t.price || 0; by.set(k, x); }
    const anulados = list.length - live.length;
    put(out,
      h("div", { class: "kpis kpis--sm" },
        kpi({ label: "Boletos vigentes", value: String(live.length), sub: `${anulados} anulado${anulados === 1 ? "" : "s"}` }),
        kpi({ label: "Efectivo", value: money(sum("efectivo")) }), kpi({ label: "Mercado Pago", value: money(sum("mercadopago")) }),
        kpi({ label: "Total vendido", value: money(sum("efectivo") + sum("mercadopago")) }),
        live.some((t) => t.price_manual) ? kpi({ label: "Con precio a mano", value: String(live.filter((t) => t.price_manual).length), sub: "sin tarifa publicada", tone: "warn" }) : null),
      by.size ? h("div", { class: "tbl" }, h("table", { "aria-label": "Ventas por vendedor" }, h("thead", {}, h("tr", {}, h("th", {}, "Vendedor · boletería · ventanilla"), h("th", { class: "num" }, "Boletos"), h("th", { class: "num" }, "Importe"))),
        h("tbody", {}, ...[...by.entries()].sort((a, b) => b[1].total - a[1].total).map(([k, v]) => h("tr", {}, h("td", {}, k), h("td", { class: "num" }, String(v.n)), h("td", { class: "num" }, money(v.total))))))) : null,
      table({ label: "Ventas de boletería", empty: "No hay ventas con esos filtros.", rows: list.slice(0, RV.limit), onRow: (t) => detail(t), cols: [
        { h: "Fecha y hora", c: (t) => h("span", {}, h("strong", { class: "mono" }, stamp(t.issued_at)), h("small", { class: "sub block" }, nameOf(t.issued_by))) },
        { h: "Boletería", c: (t) => h("span", {}, t.boleteria, t.window_id && h("small", { class: "sub block" }, winName(t))) },
        { h: "Boleto", c: (t) => h("span", {}, h("span", { class: "mono" }, t.code), h("small", { class: "sub block" }, `venta ${t.sale_code}`)) },
        { h: "Servicio", c: (t) => h("span", {}, `${jj(t.from_name)} → ${jj(t.to_name)}`, h("small", { class: "sub block" }, `${fmtDay(String(t.trip_date).slice(0, 10))} · sale ${t.trip_time}`)) },
        { h: "Asiento", num: true, c: (t) => t.seat },
        { h: "Pasajero", c: (t) => (t.passenger_name && t.passenger_name !== "Pasajero" ? h("span", {}, t.passenger_name, t.passenger_doc ? h("small", { class: "sub block" }, "DNI " + t.passenger_doc) : null) : "—") },
        { h: "Importe", num: true, c: (t) => h("span", {}, h("strong", {}, money(t.price)), t.price_manual ? h("small", { class: "sub block" }, "precio a mano") : null, +t.discount ? h("small", { class: "sub block" }, `descuento ${money(t.discount)}`) : null) },
        { h: "Pago", c: (t) => (t.method === "efectivo" ? "Efectivo" : "Mercado Pago") },
        { h: "Estado", c: (t) => (t.voided_at ? chip("Anulado", "bad") : chip("Vigente", "ok")) }] }),
      list.length > RV.limit ? h("button", { type: "button", class: "btn btn--ghost more", onclick: () => { RV.limit += 200; fill(); } }, `Ver más (${list.length - RV.limit} restantes)`) : null);
  };
  async function load() {
    loaded = false; err = ""; fill();
    const a = new Date(`${RV.from}T00:00:00-03:00`).toISOString(), b = new Date(`${RV.to}T23:59:59-03:00`).toISOString();
    const [t, s] = await Promise.all([
      sb.from("tickets").select("*").gte("issued_at", a).lte("issued_at", b).order("issued_at", { ascending: false }).limit(5000),
      sb.from("staff").select("user_id,name"),
    ]);
    if (t.error) { err = why(t.error); fill(); return; }
    staff = new Map((s.data || []).map((x) => [x.user_id, x.name]));
    rows = t.data || [];
    const ids = [...new Set(rows.map((x) => x.issued_by).filter(Boolean))];
    f.who.input.replaceChildren(...[["", "Todos"], ...ids.map((id) => [id, nameOf(id)])].map(([v, tx]) => h("option", { value: v, selected: v === RV.who ? true : null }, tx)));
    loaded = true; fill();
  }

  function detail(t) {
    const reason = input({ label: "Motivo de la anulación", placeholder: "Por ejemplo: el pasajero no viaja", max: 120 });
    const line = (k, v) => h("div", { class: "dsec__row" }, h("span", { class: "sub" }, k), h("strong", {}, v));
    const body = h("div", { class: "vstack" },
      h("div", { class: "dsec" },
        line("Vendió", `${nameOf(t.issued_by)} · ${t.boleteria}`), line("Cuándo", stamp(t.issued_at)), line("Boleto", t.code), line("Venta", t.sale_code),
        line("Servicio", `${t.from_name} → ${t.to_name}`), line("Salida", `${fmtDay(String(t.trip_date).slice(0, 10))} · ${t.trip_time} (hora de salida del origen)`), line("Asiento", t.seat),
        line("Pasajero", t.passenger_name && t.passenger_name !== "Pasajero" ? `${t.passenger_name}${t.passenger_doc ? " · DNI " + t.passenger_doc : ""}` : "Sin nombre"),
        line("Importe", `${money(t.price)} · ${t.method === "efectivo" ? "Efectivo" : "Mercado Pago"}${t.price_manual ? " · precio escrito a mano por el vendedor" : ""}`), line("Impresiones", String(t.prints)),
        t.voided_at ? line("Anulado", `${stamp(t.voided_at)} por ${nameOf(t.voided_by)}`) : null, t.voided_at ? line("Motivo", t.void_reason || "—") : null),
      !t.voided_at ? h("div", { class: "vstack" }, reason.el, h("p", { class: "hint" }, "Al anular, el asiento vuelve a estar libre y se descuenta de la caja.")) : null);
    const foot = !t.voided_at ? h("button", { type: "button", class: "btn btn--primary", onclick: async () => {
      reason.error("");
      if (reason.get().trim().length < 3) return reason.error("Escribí el motivo.");
      if (!(await confirmBox(`¿Anular el boleto ${t.code} (asiento ${t.seat}, ${money(t.price)})?`, "Anular boleto", "Volver", { focusCancel: true }))) return;
      const { error } = await sb.rpc("bol_void", { p_ticket: t.code, p_reason: reason.get().trim() });
      if (error) { toast(why(error), "err", 8000); return; }
      dr.close(); await ctx.reload(); await load(); toast("Boleto anulado.", "ok");
    } }, "Anular el boleto") : null;
    const dr = drawer({ title: `Boleto ${t.code}`, sub: t.voided_at ? "Anulado" : "Vigente", body, foot });
  }

  const csv = () => {
    const list = rows.filter(pass);
    download(`ventas-boleteria-${RV.from}_${RV.to}.csv`, toCsv([["Fecha y hora", (t) => stamp(t.issued_at)], ["Boletería", (t) => t.boleteria], ["Ventanilla", (t) => winName(t)], ["Vendedor", (t) => nameOf(t.issued_by)], ["Boleto", (t) => t.code], ["Venta", (t) => t.sale_code],
      ["Desde", (t) => t.from_name], ["Hasta", (t) => t.to_name], ["Día de salida", (t) => String(t.trip_date).slice(0, 10)], ["Hora de salida", (t) => t.trip_time], ["Asiento", (t) => t.seat],
      ["Pasajero", (t) => t.passenger_name], ["DNI", (t) => t.passenger_doc], ["Importe", (t) => t.price], ["Descuento", (t) => +t.discount || ""], ["Precio a mano", (t) => (t.price_manual ? "Sí" : "")], ["Pago", (t) => t.method], ["Estado", (t) => (t.voided_at ? "Anulado" : "Vigente")],
      ["Anulado por", (t) => (t.voided_at ? nameOf(t.voided_by) : "")], ["Fecha de anulación", (t) => (t.voided_at ? stamp(t.voided_at) : "")], ["Motivo", (t) => t.void_reason]], list));
  };

  const reload = () => { RV.from = f.from.get() || today; RV.to = f.to.get() || today; if (RV.to < RV.from) RV.to = RV.from; RV.limit = 200; load(); };
  f.from.input.addEventListener("change", reload); f.to.input.addEventListener("change", reload);
  [["bol", f.bol], ["win", f.win], ["who", f.who], ["state", f.state]].forEach(([k, fl]) => fl.input.addEventListener("change", () => { RV[k] = fl.get(); RV.limit = 200; fill(); }));
  let tm; f.q.input.addEventListener("input", () => { clearTimeout(tm); tm = setTimeout(() => { RV.q = f.q.get(); RV.limit = 200; fill(); }, 200); });
  ctx.viewUpdate = () => {}; load();
  return h("div", { class: "page" }, pageHead("Ventas de boletería", "Todo lo que se vendió en los mostradores: quién, cuándo, en qué boletería y ventanilla, cuánto y cómo pagó.",
    h("button", { type: "button", class: "btn btn--ghost", onclick: csv }, icon("descargar", 18), "Exportar a Excel")),
    h("div", { class: "tools no-print" }, f.from.el, f.to.el, f.bol.el, wins.size ? f.win.el : null, f.who.el, f.state.el, f.q.el), out);
}

/* =========================================================== AVISOS A PASAJEROS */
// Demoras, desvíos, cortes de ruta, accidentes, coche averiado o detenido. Los publica la administración (acá) o el guarda
// desde el coche (/guarda). Los pasajeros los ven en /envivo apenas se publican; vencen solos o cuando se dan por resueltos.
export const NOTICE_KINDS = [["demora", "Demora"], ["corte", "Corte de ruta"], ["desvio", "Desvío"], ["accidente", "Accidente en la ruta"], ["averia", "Coche averiado"], ["detenido", "Coche detenido, esperando"], ["otro", "Otro aviso"]];
const kindLabel = (k) => (NOTICE_KINDS.find((x) => x[0] === k) || [, k])[1];
export function avisos(ctx) {
  const out = h("div", { class: "vstack" });
  let list = [];
  const routes = () => ctx.data().content.routes || [];
  const target = (n) => {
    if (!n.route) return "Todos los servicios";
    const name = routeName(ctx.data().content, n.route).replace(/\*/g, "");
    return [name, n.time ? `salida ${n.time}` : "todas las salidas", n.date ? fmtDay(String(n.date).slice(0, 10)) : ""].filter(Boolean).join(" · ");
  };
  const stamp = (ts) => new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Jujuy", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ts));
  const fill = () => {
    const live = list.filter((n) => n.active);
    put(out,
      h("div", { class: "kpis kpis--sm" },
        kpi({ label: "Avisos vigentes", value: String(live.length), sub: live.length ? "los ven los pasajeros en /envivo" : "no hay avisos para los pasajeros", tone: live.length ? "warn" : undefined }),
        kpi({ label: "Últimos 3 días", value: String(list.length), sub: "vigentes y resueltos" })),
      table({ label: "Avisos", empty: "No hubo avisos en los últimos 3 días.", rows: list, onRow: (n) => (n.active ? resolve(n) : null), cols: [
        { h: "Aviso", c: (n) => h("span", {}, h("strong", {}, kindLabel(n.kind) + (n.delay_min ? ` · ${n.delay_min} min` : "")), h("small", { class: "sub block" }, [n.place, n.message].filter(Boolean).join(" · ") || "—")) },
        { h: "Para", c: (n) => target(n) },
        { h: "Publicó", c: (n) => h("span", {}, n.author || "—", h("small", { class: "sub block" }, stamp(n.updated_at || n.created_at))) },
        { h: "Estado", c: (n) => (n.active ? chip("Vigente", "warn") : chip(n.resolved_at ? "Resuelto" : "Vencido", "off")) }] }),
      h("p", { class: "hint" }, "Los pasajeros ven los avisos vigentes en ", h("a", { href: "/envivo", target: "_blank", rel: "noopener" }, location.host + "/envivo"), ". Los guardas y ayudantes también los publican desde el coche. Tocá un aviso vigente para darlo por resuelto."));
  };
  async function load() {
    const { data, error } = await sb.rpc("notice_list", { p_days: 3 });
    if (error) { put(out, h("div", { class: "empty" }, h("strong", {}, why(error)))); return; }
    list = data || []; fill();
  }
  async function resolve(n) {
    const ok = await confirmBox(h("div", {}, h("h3", {}, `${kindLabel(n.kind)}: ¿ya se resolvió?`), h("p", {}, `${target(n)}. Deja de verse en /envivo.`)), "Dar por resuelto", "Volver");
    if (!ok) return;
    const { error } = await sb.rpc("notice_resolve", { p_id: n.id });
    if (error) toast(why(error), "err"); else { toast("Aviso resuelto.", "ok"); load(); }
  }
  function form() {
    const rs = routes();
    const f = {
      kind: input({ label: "Qué pasa", options: NOTICE_KINDS, value: "demora" }),
      delay: input({ label: "Minutos de demora", type: "number", min: 1, maxv: 1440, inputmode: "numeric", value: "20" }),
      scope: input({ label: "Para quién", options: [["all", "Todos los servicios"], ["route", "Un servicio (todas sus salidas)"], ["trip", "Una salida"]], value: "trip" }),
      route: input({ label: "Servicio", options: rs.map((r) => [r.id, `${routeName(ctx.data().content, r.id).replace(/\*/g, "")} (${(r.times || []).length} salidas)`]), value: rs[0]?.id }),
      time: input({ label: "Salida", options: [] }),
      date: input({ label: "Día", type: "date", value: todayJ() }),
      place: input({ label: "Dónde (opcional)", placeholder: "por ejemplo: Ruta 9 a la altura de Volcán", max: 120 }),
      msg: input({ label: "Mensaje para los pasajeros", long: true, rows: 3, max: 280, placeholder: "Corto y claro: qué pasa y qué tienen que hacer." }),
      hours: input({ label: "Se ve durante", options: [["2", "2 horas"], ["6", "6 horas"], ["12", "12 horas"], ["24", "1 día"], ["48", "2 días"]], value: "12" }),
    };
    const times = () => { const r = rs.find((x) => x.id === f.route.get()); f.time.input.replaceChildren(...(r?.times || []).map((t) => h("option", { value: t }, t))); };
    const sync = () => { const sc = f.scope.get(); f.route.el.hidden = sc === "all"; f.time.el.hidden = f.date.el.hidden = sc !== "trip"; f.delay.el.hidden = f.kind.get() !== "demora"; };
    f.route.input.addEventListener("change", times); f.scope.input.addEventListener("change", sync); f.kind.input.addEventListener("change", sync);
    times(); sync();
    let busy = false;
    const save = h("button", { type: "submit", class: "btn btn--primary" }, "Publicar el aviso");
    const fm = h("form", { class: "payform payform--flat", novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); if (busy) return;
      const sc = f.scope.get(), kind = f.kind.get();
      busy = true; save.disabled = true;
      const { error } = await sb.rpc("notice_post", {
        p_route: sc === "all" ? null : f.route.get(), p_date: sc === "trip" ? f.date.get() : null, p_time: sc === "trip" ? f.time.get() : null,
        p_kind: kind, p_delay: kind === "demora" ? Number(f.delay.get()) || null : null, p_place: f.place.get(), p_message: f.msg.get(),
        p_lat: null, p_lng: null, p_hours: Number(f.hours.get()) });
      busy = false; save.disabled = false;
      if (error) { toast(why(error), "err", 7000); return; }
      dr.close(); toast("Aviso publicado: ya lo ven los pasajeros en /envivo.", "ok"); load();
    } }, f.kind.el, f.delay.el, f.scope.el, f.route.el, f.date.el, f.time.el, f.place.el, f.msg.el, f.hours.el, h("div", { class: "payform__act" }, save));
    const dr = drawer({ title: "Publicar un aviso", sub: "Lo ven los pasajeros en /envivo al instante", body: fm });
  }
  ctx.viewUpdate = () => {};
  load();
  return h("div", { class: "page" }, pageHead("Avisos a pasajeros", "Demoras, cortes de ruta, desvíos, accidentes o un coche detenido: lo que publiques acá lo ven los pasajeros en la app En vivo.",
    h("a", { class: "btn btn--ghost", href: "/envivo", target: "_blank", rel: "noopener" }, icon("external", 18), "Ver En vivo"),
    ctx.can("avisos.publicar") && h("button", { type: "button", class: "btn btn--primary", onclick: form }, icon("plus", 18), "Publicar un aviso")), out);
}
