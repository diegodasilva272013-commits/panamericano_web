// Usuarios y permisos: quién entra a cada aplicación (ERP, web, boletería, a bordo) y qué puede ver o hacer en cada sección.
// Todo lo que se ve acá sale de la base (supabase/actualizar-2026-12-13-usuarios-y-permisos.sql): el catálogo de permisos,
// los perfiles y las fichas. Esta pantalla no decide nada: la base controla quién puede cambiar qué (nadie da más de lo
// que tiene, nadie se cambia a sí mismo, a un administrador general solo lo toca otro) y deja cada cambio en el registro.
import { h, icon, chip, kpi, table, input, drawer, put, download } from "./kit.js";
import { toast, confirmBox, plainErr } from "../admin/ui.js";
import { sb } from "./api.js";
import { fmtDay, toCsv, sellPlaces } from "./model.js";
import { pageHead } from "./views-ops.js";
import { model, appsOf } from "./perm-model.js";

const APPS = [
  ["erp", "Gestión (ERP)", "/erp"],
  ["web", "Panel de la web", "/admin"],
  ["boleteria", "Boletería (mostrador)", "/boleteria"],
  ["guarda", "A bordo (guardas)", "/guarda"],
];
const ACTIONS = {
  usuario_alta: "Creó el usuario", usuario_cambio: "Cambió perfiles o permisos", perfil_alta: "Creó el perfil", perfil_cambio: "Cambió el perfil",
  perfil_baja: "Borró el perfil", general_alta: "Lo nombró administrador general", general_baja: "Le sacó administrador general",
  venta: "Cambió la venta en boletería o a bordo", contrasena: "Cambió la contraseña", acceso_bloqueado: "Bloqueó el acceso", acceso_habilitado: "Habilitó el acceso",
};
const MODES = [["ninguna", "No vende"], ["boleteria", "Vende en una boletería (mostrador)"], ["guarda", "Vende y controla a bordo (guarda o ayudante)"]];
const USERNAME = /^[a-z0-9._-]{3,30}$/;

// errores de la base: "PERMISO:texto" → texto (la base ya los escribe en llano)
const why = (e) => {
  const m = String(e?.message || e || "");
  const x = /^(PERMISO|DATOS|SESION):(.*)$/s.exec(m);
  if (x) return x[2].trim();
  if (/acc_overview|acc_user_save|could not find the function|PGRST202|42883/i.test(m)) return "Falta activar los usuarios y permisos en la base: pegá supabase/actualizar-2026-12-13-usuarios-y-permisos.sql en Supabase (SQL Editor) y tocá Run.";
  return plainErr(e);
};
async function call(fn, args) { const { data, error } = await sb.rpc(fn, args); if (error) throw error; return data; }
async function usersApi(body) {
  const { data } = await sb.auth.getSession();
  let r, json = null;
  try { r = await fetch("/api/users", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token || ""}` }, body: JSON.stringify(body) }); json = await r.json().catch(() => null); }
  catch { throw new Error("No hay conexión. Probá de nuevo."); }
  if (!r.ok) throw new Error(json?.message || "No se pudo completar.");
  return json;
}
const genPass = () => { const a = "abcdefghjkmnpqrstuvwxyz23456789"; const b = crypto.getRandomValues(new Uint8Array(10)); return [...b].map((x) => a[x % a.length]).join(""); };
const norm = (x) => String(x ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const when = (ts) => (ts ? new Intl.DateTimeFormat("es-AR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Argentina/Jujuy" }).format(new Date(ts)) : "—");
const slug = (s) => norm(s).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

const appChips = (apps) => h("span", { class: "chips" }, APPS.filter(([k]) => apps[k]).map(([, t]) => chip(t, "ok")), !APPS.some(([k]) => apps[k]) && chip("Sin acceso", "off"));

/* =========================================================== PANTALLA */
export function usuarios(ctx, pre = {}) {
  const S = { tab: pre.tab || "personas", q: "", filter: "todos", limit: 200 };
  let O = null, M = null;
  const out = h("div", { class: "vstack" });
  const tabsEl = h("div", { class: "tabs", role: "tablist", "aria-label": "Usuarios y permisos" });
  const body = h("div", { class: "vstack" });
  const acts = h("div", { class: "tools" });

  async function load() {
    try { O = await call("acc_overview"); M = model(O.permissions); draw(); }
    catch (e) { put(out, h("div", { class: "empty" }, h("strong", {}, why(e)))); }
  }
  const can = () => O.me.can_manage;
  const mine = () => new Set(O.me.perms);
  const roleOk = (r) => O.me.superadmin || r.perms.every((k) => mine().has(k)); // ¿puedo dar o cambiar este perfil?

  function draw() {
    const tabs = [["personas", `Personas (${O.users.length})`], ["perfiles", `Perfiles (${O.roles.length})`], ["matriz", "Matriz de permisos"], ["registro", "Registro de cambios"]];
    put(tabsEl, tabs.map(([id, t]) => h("button", { type: "button", role: "tab", "aria-selected": String(S.tab === id), class: "tab" + (S.tab === id ? " is-sel" : ""), onclick: () => { S.tab = id; draw(); } }, t)));
    put(acts,
      can() && S.tab === "personas" && h("button", { type: "button", class: "btn btn--primary", onclick: () => createUser() }, icon("plus", 18), "Crear un usuario"),
      can() && ctx.can("servicios.diagrama") && S.tab === "personas" && h("button", { type:"button", class:"btn btn--ghost", onclick:()=>createUser(true) }, icon("plus",18), "Crear usuario Diagramador"),
      can() && S.tab === "perfiles" && h("button", { type: "button", class: "btn btn--primary", onclick: () => editRole(null) }, icon("plus", 18), "Crear un perfil"),
      S.tab === "matriz" && h("button", { type: "button", class: "btn btn--ghost", onclick: exportCsv }, icon("descargar", 18), "Descargar quién puede qué (CSV)"));
    put(body, S.tab === "personas" ? people() : S.tab === "perfiles" ? roles() : S.tab === "matriz" ? matrix() : registry());
    put(out, !can() && h("p", { class: "warn" }, "Podés mirar, pero no cambiar: para crear usuarios o dar permisos hace falta el permiso «Administrar usuarios y permisos»."), tabsEl, body);
  }

  /* ---------- personas ---------- */
  function people() {
    const U = O.users;
    const q = norm(S.q);
    const rows = U.filter((u) => (!q || norm(`${u.name} ${u.login} ${u.email} ${u.note}`).includes(q))
      && (S.filter === "todos" || (S.filter === "activos" && u.active && !u.banned) || (S.filter === "bloqueados" && (!u.active || u.banned))
        || (S.filter === "generales" && u.superadmin) || (S.filter === "venden" && u.staff?.active) || (S.filter === "sinacceso" && !u.superadmin && !u.effective.length && !u.staff?.active)));
    const search = input({ label: "Buscar", value: S.q, placeholder: "nombre, usuario o email", cls: "grow" });
    search.input.addEventListener("input", () => { S.q = search.get(); const pos = search.input.selectionStart; draw(); const n = body.querySelector("input"); n?.focus(); n?.setSelectionRange(pos, pos); });
    const filter = input({ label: "Mostrar", value: S.filter, options: [["todos", "Todas las personas"], ["activos", "Con acceso"], ["bloqueados", "Bloqueadas"], ["generales", "Administradores generales"], ["venden", "Venden en boletería o a bordo"], ["sinacceso", "Sin ningún permiso"]] });
    filter.input.addEventListener("change", () => { S.filter = filter.get(); draw(); });
    return h("div", { class: "vstack" },
      h("div", { class: "kpis kpis--sm" },
        kpi({ label: "Personas con acceso", value: String(U.filter((u) => u.active && !u.banned).length), sub: `${U.length} en total` }),
        kpi({ label: "Administradores generales", value: String(U.filter((u) => u.superadmin).length), sub: "pueden todo" }),
        kpi({ label: "Venden", value: String(U.filter((u) => u.staff?.active).length), sub: "boletería o a bordo" }),
        kpi({ label: "Bloqueadas", value: String(U.filter((u) => !u.active || u.banned).length), tone: U.some((u) => !u.active || u.banned) ? "warn" : "" })),
      h("div", { class: "tools" }, search.el, filter.el),
      table({ label: "Personas", rows, onRow: (u) => editUser(u), empty: "No hay nadie con ese filtro.", cols: [
        { h: "Persona", c: (u) => h("span", {}, h("strong", {}, u.name), h("small", { class: "sub block mono" }, u.login)) },
        { h: "Perfiles", c: (u) => u.superadmin ? chip("Administrador general", "ok") : u.roles.length ? h("span", { class: "chips" }, u.roles.map((r) => chip(O.roles.find((x) => x.id === r)?.name || r))) : h("span", { class: "sub" }, "—") },
        { h: "Permisos", c: (u) => h("span", {}, `${u.effective.length} de ${O.permissions.length}`, (u.allow.length || u.deny.length) && h("small", { class: "sub block" }, [u.allow.length && `${u.allow.length} dado${u.allow.length === 1 ? "" : "s"} aparte`, u.deny.length && `${u.deny.length} quitado${u.deny.length === 1 ? "" : "s"}`].filter(Boolean).join(" · "))) },
        { h: "Venta", c: (u) => (u.staff?.active ? (u.staff.role === "guarda" ? "A bordo" : u.staff.boleteria) : h("span", { class: "sub" }, "—")) },
        { h: "Entra a", c: (u) => (!u.active || u.banned ? chip("Bloqueado", "bad") : appChips(appsOf(new Set(u.effective), u.staff, u.superadmin))) },
        { h: "Último ingreso", c: (u) => when(u.last_sign_in_at) }] }),
      h("p", { class: "hint" }, "Tocá una persona para ver y cambiar sus perfiles, permisos, venta y acceso. Todos entran por ", h("a", { href: "/entrar", target: "_blank", rel: "noopener" }, location.host + "/entrar"), ", que los lleva a lo que pueden usar."));
  }

  /* ---------- editor de una persona ---------- */
  // Arma los controles de perfiles + permisos uno por uno + venta, y devuelve sus valores. Se usa al crear y al editar.
  function accessEditor(u, preset = []) {
    const self = u && u.user_id === O.me.user_id;
    const locked = !can() || (u && (!u.manageable || self));
    const sel = new Set(u?.roles || []);
    const ov = new Map([...(u?.allow || preset).map((k) => [k, "dar"]), ...(u?.deny || []).map((k) => [k, "quitar"])]);
    const resEl = h("div", { class: "vstack" });
    const roleBox = h("div", { class: "perm-roles" }, O.roles.map((r) => {
      const cb = h("input", { type: "checkbox", checked: sel.has(r.id), disabled: locked || !roleOk(r) });
      cb.addEventListener("change", () => { cb.checked ? sel.add(r.id) : sel.delete(r.id); refresh(); });
      return h("label", { class: "check perm-role" }, cb, h("span", {}, h("strong", {}, r.name), h("small", { class: "sub block" }, r.description || `${r.perms.length} permisos`), !roleOk(r) && !locked && h("small", { class: "sub block" }, "Tiene permisos que vos no tenés: no lo podés dar.")));
    }));
    const cells = new Map();
    const permRows = M.areas.map(({ area, perms }) => h("div", { class: "perm-area" }, h("h4", {}, area), perms.map((p) => {
      const s = h("select", { "aria-label": `${p.label}: según perfil, dar o quitar`, disabled: locked || null },
        h("option", { value: "" }, "Según el perfil"), h("option", { value: "dar", disabled: !O.me.superadmin && !mine().has(p.key) ? true : null }, "Dar aparte"), h("option", { value: "quitar" }, "Quitar"));
      s.value = ov.get(p.key) || "";
      s.addEventListener("change", () => { s.value ? ov.set(p.key, s.value) : ov.delete(p.key); refresh(); });
      const res = h("span", { class: "perm-res" });
      cells.set(p.key, { res, s });
      return h("div", { class: "perm-row" }, h("div", {}, h("strong", {}, p.label), h("small", { class: "sub block" }, p.help), p.requires.length && h("small", { class: "sub block" }, "Necesita: " + p.requires.map((k) => M.by.get(k)?.label || k).join(", "))), s, res);
    })));
    const canSell = !u || USERNAME.test(u.login);
    const mode = input({ label: "Venta", value: u?.staff?.active ? u.staff.role : "ninguna", options: MODES });
    const bols = sellPlaces(ctx.data());
    const bol = input({ label: "Boletería", value: u?.staff?.boleteria && u.staff.boleteria !== "A bordo" ? u.staff.boleteria : bols[0], options: bols.map((b) => [b, b]) });
    if (locked || !canSell) { mode.input.disabled = true; bol.input.disabled = true; }
    const syncMode = () => { bol.el.hidden = mode.get() !== "boleteria"; refresh(); };
    mode.input.addEventListener("change", syncMode);

    function values() {
      const roles = O.roles.filter((r) => sel.has(r.id));
      const deny = [...ov].filter(([, v]) => v === "quitar").map(([k]) => k), gone = M.withDeps(deny);
      // un permiso dado que depende de uno quitado queda quitado (la base no acepta los dos a la vez)
      const allow = [...ov].filter(([k, v]) => v === "dar" && !gone.has(k)).map(([k]) => k);
      return { roles, allow, deny, mode: mode.get(), boleteria: bol.get(), e: M.effective(roles, allow, deny) };
    }
    function refresh() {
      const v = values(), sup = u?.superadmin;
      for (const [k, { res }] of cells) {
        const on = sup || v.e.all.has(k);
        const src = sup ? "administrador general" : v.e.deny.has(k) ? (ov.get(k) === "quitar" ? "quitado" : "quitado porque depende de otro quitado") : v.e.allow.has(k) ? (ov.get(k) === "dar" ? "dado aparte" : "lo necesita otro dado") : v.e.fromRoles.has(k) ? "por perfil" : "";
        put(res, chip(on ? "Puede" : "No puede", on ? "ok" : "off"), src && h("small", { class: "sub block" }, src));
      }
      const apps = appsOf(v.e.all, v.mode === "ninguna" ? null : { active: true, role: v.mode }, sup);
      put(resEl, h("p", {}, h("strong", {}, sup ? "Administrador general: puede todo, en todas las aplicaciones." : `Va a poder ${v.e.all.size} de ${O.permissions.length} cosas.`)), h("div", {}, "Entra a: ", appChips(apps)));
    }
    syncMode();
    return {
      values, self, locked,
      sections: [
        h("section", { class: "dsec" }, h("h3", {}, "Resultado"), resEl),
        h("section", { class: "dsec" }, h("h3", {}, "Perfiles"), h("p", { class: "hint" }, "Cada perfil es un grupo de permisos. Se puede tener más de uno: se suman."), roleBox),
        h("section", { class: "dsec" }, h("h3", {}, "Permisos uno por uno"),
          h("p", { class: "hint" }, "Para casos especiales: «Dar aparte» suma un permiso que el perfil no trae; «Quitar» lo saca aunque el perfil lo traiga. Al dar uno se suman los que necesita; al quitar uno se quitan también los que dependen de él."),
          permRows),
        h("section", { class: "dsec" }, h("h3", {}, "Venta en boletería o a bordo"),
          canSell ? h("p", { class: "hint" }, "Quien vende entra en /boleteria (mostrador) o /guarda (celular, a bordo) con este mismo usuario.") : h("p", { class: "hint" }, "Esta persona entra con un email. Para vender hace falta un usuario sin @: creale uno aparte."),
          mode.el, bol.el),
      ],
    };
  }

  async function saveAccess(u, name, note, v) {
    await call("acc_user_save", { p_user: u, p_name: name, p_roles: v.roles.map((r) => r.id), p_allow: v.allow, p_deny: v.deny, p_note: note });
  }
  async function saveSale(uid, before, v) {
    const was = before?.active ? before.role : "ninguna";
    const changed = v.mode !== was || (v.mode === "boleteria" && before?.boleteria !== v.boleteria);
    if (changed && !(v.mode === "ninguna" && !before)) await call("acc_staff_set", { p_user: uid, p_mode: v.mode, p_boleteria: v.mode === "boleteria" ? v.boleteria : null });
  }

  function editUser(u) {
    const A = accessEditor(u);
    const name = input({ label: "Nombre y apellido", value: u.name, required: true, max: 80 });
    const note = input({ label: "Nota interna (opcional)", value: u.note, long: true, max: 300, hint: "Por ejemplo: turno, sucursal o por qué tiene un permiso especial." });
    if (A.locked) { name.input.disabled = true; note.input.disabled = true; }
    const status = !u.active || u.banned ? chip("Bloqueado", "bad") : chip("Con acceso", "ok");
    const info = h("section", { class: "dsec" }, h("h3", {}, "Datos"),
      h("div", { class: "dsec__row" }, status, u.superadmin && chip("Administrador general", "ok")),
      h("p", { class: "sub" }, `Entra con: `, h("span", { class: "mono" }, u.login), u.email && u.email !== u.login && !u.email.endsWith("@boleteria.panamericano.app") ? ` (${u.email})` : "",
        ` · alta ${u.created_at ? fmtDay(String(u.created_at).slice(0, 10)) : "—"} · último ingreso ${when(u.last_sign_in_at)}`),
      name.el, note.el);
    const why2 = A.self ? "Esta es tu cuenta: tus permisos los cambia otra persona que administre usuarios." : !can() ? "" : !u.manageable ? (u.superadmin ? "Es administrador general: solo lo cambia otro administrador general." : "Puede hacer cosas que vos no podés: solo la cambia alguien con más permisos.") : "";
    // acceso: contraseña y bloqueo (pasan por el servidor, que tiene la clave de servicio)
    const access = can() && u.manageable && !A.self && h("section", { class: "dsec" }, h("h3", {}, "Acceso"),
      h("div", { class: "dsec__acts" },
        h("button", { type: "button", class: "btn btn--ghost", onclick: async () => {
          const pass = genPass();
          if (!(await confirmBox(h("div", {}, h("h3", {}, `¿Cambiar la contraseña de ${u.name}?`), h("p", {}, "La nueva contraseña va a ser:"), h("p", { class: "mono" }, pass), h("p", {}, "Anotala antes de confirmar: no se vuelve a mostrar.")), "Cambiar la contraseña"))) return;
          try { await usersApi({ action: "password", user_id: u.user_id, password: pass }); toast(`Contraseña cambiada. ${u.name} entra con «${u.login}» y la contraseña nueva.`, "ok", 9000); await load(); }
          catch (e) { toast(why(e), "err", 8000); }
        } }, icon("ajustes", 18), "Cambiar la contraseña"),
        h("button", { type: "button", class: "btn btn--ghost", onclick: async () => {
          const on = !u.active || u.banned;
          if (!(await confirmBox(on ? `¿Habilitar de nuevo el acceso de ${u.name}? Vuelve a tener lo que tenía.` : `¿Bloquear el acceso de ${u.name}? No va a poder entrar a ninguna aplicación ni vender. Sus ventas y registros quedan como están.`, on ? "Habilitar" : "Bloquear", "Cancelar", { focusCancel: !on }))) return;
          try { await usersApi({ action: "active", user_id: u.user_id, active: on }); dr.close(); toast(on ? "Acceso habilitado." : "Acceso bloqueado.", "ok"); await load(); }
          catch (e) { toast(why(e), "err", 8000); }
        } }, icon(!u.active || u.banned ? "check" : "x", 18), !u.active || u.banned ? "Habilitar el acceso" : "Bloquear el acceso")));
    const general = O.me.superadmin && !A.self && h("section", { class: "dsec" }, h("h3", {}, "Administrador general"),
      h("p", { class: "hint" }, "Un administrador general puede todo en todas las aplicaciones, incluido nombrar o sacar a otros administradores generales. Dalo solo a quien lo necesita."),
      h("div", { class: "dsec__acts" }, h("button", { type: "button", class: "btn btn--ghost", onclick: async () => {
        const on = !u.superadmin;
        if (!(await confirmBox(on ? `¿Nombrar a ${u.name} administrador general? Va a poder todo.` : `¿Sacarle a ${u.name} administrador general? Le queda lo que le den sus perfiles y permisos.`, on ? "Nombrar" : "Sacar", "Cancelar", { focusCancel: true }))) return;
        try { await call("acc_superadmin_set", { p_user: u.user_id, p_on: on }); dr.close(); toast(on ? "Ahora es administrador general." : "Ya no es administrador general.", "ok"); await load(); }
        catch (e) { toast(why(e), "err", 8000); }
      } }, u.superadmin ? "Sacar administrador general" : "Nombrar administrador general")));
    let busy = false;
    const save = h("button", { type: "button", class: "btn btn--primary", onclick: async () => {
      if (busy) return; name.error("");
      const nm = name.get().trim().replace(/\s+/g, " ");
      if (nm.length < 2) return name.error("Escribí el nombre.");
      const v = A.values();
      busy = true; save.disabled = true;
      try { await saveAccess(u.user_id, nm, note.get().trim(), v); await saveSale(u.user_id, u.staff, v); dr.close(); toast("Cambios guardados.", "ok"); await load(); }
      catch (e) { toast(why(e), "err", 9000); busy = false; save.disabled = false; }
    } }, "Guardar los cambios");
    const dr = drawer({ title: u.name, sub: u.superadmin ? "Administrador general" : u.roles.map((r) => O.roles.find((x) => x.id === r)?.name || r).join(" · ") || "Sin perfil",
      body: h("div", { class: "vstack perm-drawer" }, why2 && h("p", { class: "warn" }, why2), info, ...A.sections, access, general, hist(u)),
      foot: !A.locked ? save : null });
  }
  // últimos cambios de esta persona
  function hist(u) {
    const rows = O.log.filter((l) => l.target === u.name).slice(0, 8);
    return rows.length ? h("section", { class: "dsec" }, h("h3", {}, "Últimos cambios"), h("div", { class: "lines" }, rows.map((l) => h("div", { class: "line" }, h("span", { class: "sub" }, when(l.at)), h("span", {}, ACTIONS[l.action] || l.action), h("small", { class: "sub" }, l.actor))))) : null;
  }

  function createUser(diagram = false) {
    const A = accessEditor(null,diagram?["servicios.diagrama"]:[]);
    const f = {
      login: input({ label: "Usuario para entrar", placeholder: "por ejemplo: marta.caja o marta@empresa.com", required: true, hint: "Sin @: un usuario (minúsculas, números, punto o guion). Con @: su email. Para vender hace falta usuario sin @." }),
      name: input({ label: "Nombre y apellido", required: true, max: 80 }),
      pass: input({ label: "Contraseña", value: genPass(), hint: "Generada al azar: anotala y pasásela. Se puede cambiar después." }),
      note: input({ label: "Nota interna (opcional)", long: true, max: 300 }),
    };
    let busy = false;
    const save = h("button", { type: "button", class: "btn btn--primary", onclick: async () => {
      if (busy) return; Object.values(f).forEach((x) => x.error(""));
      const login = f.login.get().trim().toLowerCase(), nm = f.name.get().trim().replace(/\s+/g, " "), pass = f.pass.get();
      if (!(login.includes("@") ? /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(login) : USERNAME.test(login))) return f.login.error("Usá minúsculas, números, punto o guion (3 a 30), o un email.");
      if (nm.length < 2) return f.name.error("Escribí el nombre.");
      if (pass.length < 8) return f.pass.error("Al menos 8 caracteres.");
      const v = A.values();
      if (v.mode !== "ninguna" && login.includes("@")) return f.login.error("Para vender, el usuario va sin @.");
      busy = true; save.disabled = true;
      let made = null;
      try {
        made = await usersApi({ action: "create", login, name: nm, password: pass, note: f.note.get().trim() });
        await saveAccess(made.user_id, nm, f.note.get().trim(), v);
        await saveSale(made.user_id, null, v);
        dr.close(); await load();
        const apps = APPS.filter(([k]) => appsOf(v.e.all, v.mode === "ninguna" ? null : { active: true, role: v.mode }, false)[k]);
        await confirmBox(h("div", {}, h("h3", {}, "Usuario creado"), h("p", {}, "Pasale estos datos para entrar:"),
          h("p", { class: "mono" }, `Dirección: ${location.origin}${diagram?"/erp#/diagrama":"/entrar"}`), h("p", { class: "mono" }, `Usuario: ${login}`), h("p", { class: "mono" }, `Contraseña: ${pass}`),
          h("p", {}, apps.length ? "Va a poder entrar a: " + apps.map(([, t]) => t).join(", ") + "." : "Todavía no tiene ningún permiso: dale un perfil para que pueda entrar.")), "Listo", false);
      } catch (e) {
        if (made) { dr.close(); await load(); toast(`El usuario se creó, pero no se pudieron guardar sus permisos: ${why(e)} Abrilo en la lista y probá de nuevo.`, "err", 12000); }
        else { toast(why(e), "err", 9000); busy = false; save.disabled = false; }
      }
    } }, "Crear el usuario");
    const dr = drawer({ title: diagram?"Crear usuario Diagramador":"Crear un usuario", sub: diagram?"Acceso propio desde el celular. No se asigna venta ni caja.":"Un solo usuario para todas las aplicaciones: entra por /entrar y ve lo que le permitas.",
      body: h("div", { class: "vstack perm-drawer" }, h("section", { class: "dsec" }, h("h3", {}, "Datos"), f.login.el, f.name.el, f.pass.el, f.note.el), ...(diagram?[h("p",{class:"hint"},"Se concede Cargar diagramación y sus permisos necesarios. No se asigna venta ni caja.")]:A.sections)), foot: save });
    f.login.input.focus();
  }

  /* ---------- perfiles ---------- */
  function roles() {
    return h("div", { class: "vstack" },
      table({ label: "Perfiles", rows: O.roles, onRow: (r) => editRole(r), empty: "No hay perfiles. Creá uno.", cols: [
        { h: "Perfil", c: (r) => h("span", {}, h("strong", {}, r.name), h("small", { class: "sub block" }, r.description)) },
        { h: "Permisos", c: (r) => `${r.perms.length} de ${O.permissions.length}` },
        { h: "Entra a", c: (r) => appChips(appsOf(new Set(r.perms), null, false)) },
        { h: "Personas", num: true, c: (r) => String(r.users) },
        { h: "Cambiado", c: (r) => when(r.updated_at) }] }),
      h("p", { class: "hint" }, "Cambiar un perfil cambia al instante lo que pueden hacer todas las personas que lo tienen."));
  }
  function editRole(r) {
    const isNew = !r, locked = !can() || (r && !roleOk(r));
    const sel = new Set(r?.perms || []);
    const f = {
      name: input({ label: "Nombre del perfil", value: r?.name || "", required: true, max: 60 }),
      desc: input({ label: "Para qué es (opcional)", value: r?.description || "", long: true, max: 300 }),
    };
    if (locked) { f.name.input.disabled = true; f.desc.input.disabled = true; }
    const boxes = new Map();
    const sync = () => { for (const [k, cb] of boxes) { const needed = [...sel].some((x) => x !== k && M.withReq([x]).has(k)); cb.checked = sel.has(k) || needed; cb.title = needed && !sel.has(k) ? "Lo necesita otro permiso marcado" : ""; } put(countEl, `${M.withReq([...sel]).size} permisos · entra a: `, appChips(appsOf(M.withReq([...sel]), null, false))); };
    const countEl = h("p", { class: "sub" });
    const grid = M.areas.map(({ area, perms }) => h("div", { class: "perm-area" }, h("h4", {}, area), perms.map((p) => {
      const cb = h("input", { type: "checkbox", disabled: locked || (!O.me.superadmin && !mine().has(p.key)) || null });
      boxes.set(p.key, cb);
      cb.addEventListener("change", () => { if (cb.checked) sel.add(p.key); else { for (const d of M.withDeps([p.key])) sel.delete(d); } sync(); });
      return h("label", { class: "check perm-role" }, cb, h("span", {}, h("strong", {}, p.label), h("small", { class: "sub block" }, p.help)));
    })));
    let busy = false;
    const save = h("button", { type: "button", class: "btn btn--primary", onclick: async () => {
      if (busy) return; f.name.error("");
      const nm = f.name.get().trim();
      if (nm.length < 2) return f.name.error("Escribí el nombre.");
      let id = r?.id || slug(nm);
      if (isNew) { let n = 2; const base = id.slice(0, 36) || "perfil"; id = id.length >= 2 ? id : base; while (O.roles.some((x) => x.id === id)) id = `${base}-${n++}`; }
      busy = true; save.disabled = true;
      try { await call("acc_role_save", { p_id: id, p_name: nm, p_description: f.desc.get().trim(), p_perms: [...M.withReq([...sel])], p_create: isNew }); dr.close(); toast(isNew ? "Perfil creado." : `Perfil guardado. Cambió para ${r.users} persona${r.users === 1 ? "" : "s"}.`, "ok"); await load(); }
      catch (e) { toast(why(e), "err", 9000); busy = false; save.disabled = false; }
    } }, isNew ? "Crear el perfil" : "Guardar el perfil");
    const del = !isNew && !locked && h("button", { type: "button", class: "btn btn--ghost", onclick: async () => {
      if (!(await confirmBox(`¿Borrar el perfil «${r.name}»? ${r.users ? `${r.users} persona${r.users === 1 ? "" : "s"} lo ${r.users === 1 ? "tiene" : "tienen"}: pierden los permisos que les daba (salvo los que les den otros perfiles).` : "Nadie lo tiene."}`, "Borrar", "Cancelar", { focusCancel: true }))) return;
      try { await call("acc_role_delete", { p_id: r.id }); dr.close(); toast("Perfil borrado.", "ok"); await load(); } catch (e) { toast(why(e), "err", 9000); }
    } }, icon("trash", 18), "Borrar el perfil");
    const dr = drawer({ title: isNew ? "Crear un perfil" : r.name, sub: isNew ? "Un grupo de permisos con nombre, para dárselo a varias personas" : `${r.users} persona${r.users === 1 ? "" : "s"} con este perfil`,
      body: h("div", { class: "vstack perm-drawer" }, locked && can() && h("p", { class: "warn" }, "Este perfil tiene permisos que vos no tenés: solo lo cambia alguien con más permisos."),
        h("section", { class: "dsec" }, f.name.el, f.desc.el, countEl), h("section", { class: "dsec" }, h("h3", {}, "Permisos"), grid)),
      foot: !locked ? h("div", { class: "dsec__acts" }, del, save) : null });
    sync();
    f.name.input.focus();
  }

  /* ---------- matriz ---------- */
  function matrix() {
    const cols = [{ h: "Permiso", c: (p) => h("span", {}, h("strong", {}, p.label), h("small", { class: "sub block" }, p.area)) },
      ...O.roles.map((r) => ({ h: r.name, c: (p) => (r.perms.includes(p.key) ? chip("Sí", "ok") : h("span", { class: "sub" }, "—")) }))];
    return h("div", { class: "vstack" },
      h("p", { class: "hint" }, "Qué trae cada perfil. Los administradores generales tienen todo. Tocá un perfil en la pestaña Perfiles para cambiarlo."),
      table({ label: "Matriz de permisos por perfil", rows: O.permissions, cols }),
      h("h2", { class: "h2b" }, "Qué hace cada permiso"),
      table({ label: "Catálogo de permisos", rows: O.permissions, cols: [
        { h: "Permiso", c: (p) => h("span", {}, h("strong", {}, p.label), h("small", { class: "sub block mono" }, p.key)) },
        { h: "Aplicación y sección", c: (p) => `${p.app === "web" ? "Panel de la web" : "Gestión (ERP)"} · ${p.area}` },
        { h: "Qué permite", c: (p) => p.help },
        { h: "Necesita", c: (p) => p.requires.map((k) => M.by.get(k)?.label || k).join(", ") || "—" }] }));
  }
  function exportCsv() {
    const roleNames = (u) => u.roles.map((r) => O.roles.find((x) => x.id === r)?.name || r).join(" + ");
    const cols = [["Nombre", (u) => u.name], ["Usuario", (u) => u.login], ["Estado", (u) => (!u.active || u.banned ? "Bloqueado" : "Con acceso")],
      ["Administrador general", (u) => (u.superadmin ? "Sí" : "No")], ["Perfiles", roleNames],
      ["Venta", (u) => (u.staff?.active ? (u.staff.role === "guarda" ? "A bordo" : u.staff.boleteria) : "")],
      ...O.permissions.map((p) => [p.label, (u) => (u.superadmin || u.effective.includes(p.key) ? "Sí" : "")])];
    download(`usuarios-y-permisos-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(cols, O.users));
  }

  /* ---------- registro ---------- */
  function registry() {
    const label = (ks) => (ks || []).map((k) => M.by.get(k)?.label || O.roles.find((r) => r.id === k)?.name || k);
    const diff = (a, b) => { const A = new Set(a || []), B = new Set(b || []); return { add: [...B].filter((x) => !A.has(x)), del: [...A].filter((x) => !B.has(x)) }; };
    const detail = (l) => {
      const d = l.detail || {};
      if (l.action === "usuario_cambio" || l.action === "usuario_alta") {
        const a = d.antes || {}, b = d.despues || {}, parts = [];
        const r = diff(a.roles, b.roles), al = diff(a.allow, b.allow), de = diff(a.deny, b.deny);
        if (r.add.length) parts.push("perfil + " + label(r.add).join(", ")); if (r.del.length) parts.push("perfil − " + label(r.del).join(", "));
        if (al.add.length) parts.push("dado + " + label(al.add).join(", ")); if (al.del.length) parts.push("ya no dado: " + label(al.del).join(", "));
        if (de.add.length) parts.push("quitado: " + label(de.add).join(", ")); if (de.del.length) parts.push("ya no quitado: " + label(de.del).join(", "));
        if (a.name && b.name && a.name !== b.name) parts.push(`nombre: ${a.name} → ${b.name}`);
        if (d.login) parts.push(`usuario ${d.login}`);
        return parts.join(" · ") || "sin cambios de permisos";
      }
      if (l.action === "perfil_cambio" || l.action === "perfil_alta") { const x = diff(d.antes, d.despues); return [x.add.length && "+ " + label(x.add).join(", "), x.del.length && "− " + label(x.del).join(", "), d.usuarios ? `afecta a ${d.usuarios}` : ""].filter(Boolean).join(" · "); }
      if (l.action === "perfil_baja") return `${d.nombre || ""}${d.usuarios ? ` · lo tenían ${d.usuarios}` : ""}`;
      if (l.action === "venta") return d.despues ? (d.despues.modo === "ninguna" ? "ya no vende" : d.despues.modo === "guarda" ? "vende a bordo" : `vende en ${d.despues.boleteria}`) : "";
      return "";
    };
    const rows = O.log.slice(0, S.limit);
    return h("div", { class: "vstack" },
      table({ label: "Registro de cambios", rows, empty: "Todavía no hay cambios registrados.", cols: [
        { h: "Cuándo", c: (l) => when(l.at) }, { h: "Quién", c: (l) => l.actor || "—" }, { h: "A quién", c: (l) => h("strong", {}, l.target || "—") },
        { h: "Qué", c: (l) => ACTIONS[l.action] || l.action }, { h: "Detalle", c: (l) => h("small", {}, detail(l)) }] }),
      h("p", { class: "hint" }, "Se muestran los últimos 200 cambios. El registro no se puede editar ni borrar desde las aplicaciones."));
  }

  ctx.viewUpdate = () => {};
  load();
  return h("div", { class: "page" }, pageHead("Usuarios y permisos", "Quién entra a cada aplicación y qué puede ver o hacer en cada sección. Los cambios valen al instante.", acts), out);
}

