// Login único: una sola pantalla para todos (administración, oficina, boleterías, guardas).
// Entra con usuario (sin @) o email, la base dice a qué aplicaciones puede entrar (acc_me) y se lo lleva ahí.
// Cada aplicación guarda su sesión aparte (pm-admin-auth para /erp y /admin, pm-boleteria-auth, pm-guarda-auth):
// esta pantalla deja la sesión solo en la que se elige, así nadie queda con una sesión abierta de más.
import { createClient } from "@supabase/supabase-js";
import { SUPABASE } from "../scripts/config.js";
import { h, icon, plainErr } from "../admin/ui.js";

const STAFF_DOMAIN = "boleteria.panamericano.app"; // los usuarios sin @ son usuario@este-dominio (igual que /boleteria y /guarda)
const APPS = [
  { id: "erp", key: "pm-admin-auth", href: "/erp", icon: "resumen", title: "Gestión", text: "Reservas, cobros, finanzas, flota y usuarios, según tus permisos." },
  { id: "web", key: "pm-admin-auth", href: "/admin", icon: "edit", title: "Panel de la web", text: "Textos, fotos, horarios y tarifas que ve el público." },
  { id: "boleteria", key: "pm-boleteria-auth", href: "/boleteria", icon: "receipt", title: "Boletería", text: "Vender pasajes en el mostrador." },
  { id: "guarda", key: "pm-guarda-auth", href: "/guarda", icon: "bus", title: "A bordo", text: "Vender y controlar pasajes arriba del coche." },
];
const app = document.getElementById("app");
const ok = !!(SUPABASE.url && SUPABASE.anonKey);
// cliente de paso: no guarda nada en el navegador
const tmp = ok ? createClient(SUPABASE.url, SUPABASE.anonKey, { auth: { persistSession: false, autoRefreshToken: false, storageKey: "pm-entrar-tmp" } }) : null;

const brand = () => h("div", { class: "brand", html: '<img src="/img/logo-panamericano-vector.svg" width="360" height="252" alt="Panamericano de Jujuy S.A." decoding="async">' });
const entry = (kids) => h("div", { class: "entry" },
  h("aside", { class: "entry__art" }, brand(), h("div"), h("div", { class: "entry__copy" }, h("p", { class: "entry__big" }, "Un solo usuario para todo."), h("p", {}, "Entrás una vez y vas a lo que te toca."))),
  h("main", { class: "entry__form" }, ...kids));

export function loginToEmail(login) {
  const u = String(login || "").trim().toLowerCase();
  return u.includes("@") ? u : `${u}@${STAFF_DOMAIN}`;
}

function login(error) {
  const user = h("input", { type: "text", id: "us", autocomplete: "username", autocapitalize: "none", spellcheck: "false", required: true });
  const pass = h("input", { type: "password", id: "pw", autocomplete: "current-password", required: true });
  const err = h("p", { class: "err", role: "alert" }, error || "");
  const btn = h("button", { class: "btn", type: "submit" }, "Entrar");
  app.replaceChildren(entry([h("h1", {}, "Entrar a Panamericano"), h("p", { class: "lead" }, "Con tu usuario o tu email, y tu contraseña."),
    h("form", { class: "login", onsubmit: async (e) => {
      e.preventDefault(); err.textContent = ""; btn.disabled = true; btn.textContent = "Entrando…";
      try {
        const { data, error: x } = await tmp.auth.signInWithPassword({ email: loginToEmail(user.value), password: pass.value });
        if (x) throw x.message && /invalid login|credentials/i.test(x.message) ? new Error("El usuario o la contraseña no coinciden.") : x;
        pass.value = "";
        await choose(data.session);
      } catch (x) { err.textContent = /banned|bloque/i.test(String(x?.message)) ? "Tu acceso está bloqueado. Pedile a quien administra los usuarios que lo habilite." : plainErr(x); btn.disabled = false; btn.textContent = "Entrar"; }
    } }, h("div", { class: "field" }, h("label", { for: "us" }, "Usuario o email"), user), h("div", { class: "field" }, h("label", { for: "pw" }, "Contraseña"), pass), err, btn)]));
  user.focus();
}

async function choose(session) {
  const { data: me, error } = await tmp.rpc("acc_me");
  if (error) {
    await tmp.auth.signOut().catch(() => {});
    if (/acc_me|PGRST202|42883/i.test(`${error.code} ${error.message}`)) throw new Error("El login único todavía no está activado en la base. Entrá desde /erp, /boleteria o /guarda como siempre.");
    throw error;
  }
  const list = me.active ? APPS.filter((a) => me.apps?.[a.id]) : [];
  if (!list.length) {
    await tmp.auth.signOut().catch(() => {});
    return login(me.active ? "Tu usuario todavía no tiene permisos en ninguna aplicación. Pedíselos a quien administra los usuarios." : "Tu acceso está bloqueado. Pedile a quien administra los usuarios que lo habilite.");
  }
  if (list.length === 1) return go(list[0], session);
  app.replaceChildren(entry([h("h1", {}, `Hola, ${me.name || "de nuevo"}`), h("p", { class: "lead" }, "¿A dónde querés entrar?"),
    h("div", { class: "apps" }, list.map((a) => h("button", { type: "button", class: "app-pick", onclick: () => go(a, session) }, icon(a.icon, 26), h("span", {}, h("strong", {}, a.title), h("small", {}, a.text))))),
    h("button", { type: "button", class: "btn btn--ghost", onclick: async () => { await tmp.auth.signOut().catch(() => {}); login(); } }, "Entrar con otro usuario")]));
  app.querySelector(".app-pick")?.focus();
}

// Deja la sesión en la aplicación elegida y va ahí. La sesión de paso no se cierra en el servidor (cerrarla cerraría también esta).
async function go(a, session) {
  const dest = createClient(SUPABASE.url, SUPABASE.anonKey, { auth: { persistSession: true, autoRefreshToken: false, storageKey: a.key } });
  const { error } = await dest.auth.setSession({ access_token: session.access_token, refresh_token: session.refresh_token });
  if (error) return login(plainErr(error));
  location.assign(a.href);
}

if (!ok) app.replaceChildren(entry([h("h1", {}, "Falta conectar la base de datos"), h("p", { class: "lead" }, "Seguí los pasos del README, sección «Panel de administración».")]));
else login();
