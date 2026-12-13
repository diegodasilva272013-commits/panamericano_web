// Quién puede administrar usuarios, preguntado a la base (supabase/actualizar-2026-12-13-usuarios-y-permisos.sql).
// Lo usan api/users.js y api/staff.js, que trabajan con la clave de servicio: por eso cada pedido trae la sesión
// de la persona y acá se comprueba qué puede hacer ella antes de tocar nada.
import { createClient } from "@supabase/supabase-js";

export const STAFF_DOMAIN = "boleteria.panamericano.app"; // el usuario "ana" entra como ana@boleteria.panamericano.app (nunca recibe mails)
export const USERNAME = /^[a-z0-9._-]{3,30}$/;
export const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;

// actor: la persona que hizo el pedido. Va en el encabezado x-actor para que la auditoría de la base registre quién fue
// (supabase/actualizar-2026-12-13b-auditoria.sql; la base solo le cree a ese encabezado cuando viene con la clave de servicio).
export function serviceClient(actor = null) {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, ...(actor ? { global: { headers: { "x-actor": actor } } } : {}) });
}

// "ana" -> ana@boleteria.panamericano.app ; "carla@empresa.com" -> tal cual. null si no es válido.
export function loginToEmail(login) {
  const l = String(login || "").trim().toLowerCase();
  if (l.includes("@")) return EMAIL.test(l) && l.length <= 120 ? { login: l, email: l, username: null } : null;
  return USERNAME.test(l) ? { login: l, email: `${l}@${STAFF_DOMAIN}`, username: l } : null;
}

// La base todavía sin la migración de permisos: la función no existe y se vuelve a la regla vieja (tabla admins).
const missing = (error) => error && (error.code === "PGRST202" || error.code === "42883" || /could not find the function|does not exist/i.test(error.message || ""));

async function isGeneral(sb, uid) {
  const { data } = await sb.from("admins").select("user_id").eq("user_id", uid).maybeSingle();
  return !!data;
}

// ¿La persona tiene este permiso?
export async function hasPerm(sb, uid, perm) {
  const { data, error } = await sb.rpc("acc_user_has_perm", { p_uid: uid, p_perm: perm });
  if (!error) return data === true;
  if (missing(error)) return isGeneral(sb, uid);
  throw new Error(`acc_user_has_perm: ${error.message}`);
}

// ¿actor puede manejar a target? (no a sí mismo, no a un general si no es general, no a alguien que puede más que él)
export async function canManage(sb, actor, target) {
  const { data, error } = await sb.rpc("acc_can_manage", { p_actor: actor, p_target: target });
  if (!error) return data === true;
  if (missing(error)) return actor !== target && (await isGeneral(sb, actor));
  throw new Error(`acc_can_manage: ${error.message}`);
}

// Sesión de quien hace el pedido. Devuelve su id o null.
export async function sessionUser(sb, token) {
  if (!token) return null;
  const { data } = await sb.auth.getUser(token);
  return data?.user?.id || null;
}

// Registro de cambios (acc_log). Si la tabla todavía no existe no frena la operación.
export async function log(sb, { actor, target, targetName = "", action, detail = {} }) {
  try {
    const { data: name } = await sb.rpc("acc_actor_name", { p_uid: actor });
    await sb.from("acc_log").insert({ actor, actor_name: name || "", target_user: target, target_name: targetName, action, detail });
  } catch (e) { console.error("[acc_log]", e?.message); }
}

// Adaptador común para Vercel: POST con JSON y la sesión en Authorization.
export function endpoint(tag, handle) {
  return async function (req, res) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.method !== "POST") { res.setHeader("Allow", "POST"); res.status(405).json({ error: "metodo" }); return; }
    let body = req.body;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = null; } }
    const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    try {
      const base = serviceClient();
      const actor = base ? await sessionUser(base, token).catch(() => null) : null;
      const [status, json] = await handle({ sb: actor ? serviceClient(actor) : base, token, body });
      res.status(status).json(json);
    } catch (e) {
      console.error(`[${tag}]`, e?.message);
      res.status(500).json({ error: "interno", message: "No pudimos completar la operación. Probá de nuevo." });
    }
  };
}
