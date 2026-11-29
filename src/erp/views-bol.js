// Boletería en el ERP: vendedores (usuarios para vender en el mostrador) y cupos para plataformas externas.
import { h, icon, chip, kpi, table, input, drawer, put } from "./kit.js";
import { toast, confirmBox, plainErr } from "../admin/ui.js";
import { sb } from "./api.js";
import { money, todayJ, addDays, fmtDay, r2 } from "./model.js";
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
      table({ label: "Vendedores", empty: "Todavía no hay vendedores. Tocá «Crear un vendedor».", rows: list, onRow: (s) => form(s), cols: [
        { h: "Vendedor", c: (s) => h("span", {}, h("strong", {}, s.name), h("small", { class: "sub block mono" }, s.username)) },
        { h: "Boletería", c: (s) => s.boleteria },
        { h: "Estado", c: (s) => chip(s.active ? "Activo" : "Sin acceso", s.active ? "ok" : "off") },
        { h: "Alta", c: (s) => fmtDay(String(s.created_at).slice(0, 10)) }] }),
      h("p", { class: "hint" }, "Cada vendedor entra en ", h("a", { href: "/boleteria", target: "_blank", rel: "noopener" }, location.host + "/boleteria"), " con su usuario y contraseña, y vende los pasajes que suben en su boletería. Lo que vende se descuenta al instante de la web y de las otras boleterías."));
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
      bol: input({ label: "Boletería", options: bols.map((b) => [b, b]), value: s?.boleteria || bols[0] }),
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
        if (isNew) await staffApi({ action: "create", username, password: pass, name, boleteria: f.bol.get() });
        else {
          const { error } = await sb.from("staff").update({ name, boleteria: f.bol.get(), active: active.checked }).eq("user_id", s.user_id);
          if (error) throw error;
          if (pass) await staffApi({ action: "password", user_id: s.user_id, password: pass });
        }
        dr.close(); await load();
        if (isNew) await confirmBox(h("div", {}, h("h3", {}, "Vendedor creado"), h("p", {}, "Pasale estos datos para entrar:"),
          h("p", { class: "mono" }, `Dirección: ${location.host}/boleteria`), h("p", { class: "mono" }, `Usuario: ${username}`), h("p", { class: "mono" }, `Contraseña: ${pass}`)), "Listo", false);
        else toast(pass ? "Datos y contraseña actualizados." : "Vendedor actualizado.", "ok");
      } catch (x) { toast(why(x), "err", 8000); busy = false; save.disabled = false; }
    } }, f.name.el, f.user.el, f.bol.el, f.pass.el,
      !isNew && h("label", { class: "check" }, active, h("span", {}, "Puede entrar y vender")),
      h("div", { class: "payform__act" }, save));
    const dr = drawer({ title: isNew ? "Crear un vendedor" : s.name, sub: isNew ? "Usuario y contraseña para vender en el mostrador" : `${s.username}@ · ${s.boleteria}`, body: fm });
    f.name.input.focus();
  }

  ctx.viewUpdate = () => {};
  load();
  return h("div", { class: "page" }, pageHead("Vendedores", "Usuarios de boletería: cada uno vende desde su boletería con los mismos asientos que la web.",
    h("a", { class: "btn btn--ghost", href: "/boleteria", target: "_blank", rel: "noopener" }, icon("external", 18), "Abrir la boletería"),
    h("button", { type: "button", class: "btn btn--primary", onclick: () => form(null) }, icon("plus", 18), "Crear un vendedor")), out);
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
    h("button", { type: "button", class: "btn btn--primary", onclick: assign }, icon("plus", 18), "Asignar un cupo")), out);
}
