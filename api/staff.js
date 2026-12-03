// Usuarios de boletería: los crea un administrador desde el ERP. Crear un usuario de inicio de sesión necesita la
// clave de servicio de Supabase, que vive SOLO en Vercel: por eso pasa por acá y no por el navegador.
// Cada pedido trae la sesión del administrador y se comprueba contra la tabla de administradores antes de hacer nada.
import { createClient } from "@supabase/supabase-js";

export const STAFF_DOMAIN = "boleteria.panamericano.app"; // el usuario "ana" entra como ana@boleteria.panamericano.app (nunca recibe mails)
const USER = /^[a-z0-9._-]{3,30}$/;

function client() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
}

export async function handle({ sb, token, body }) {
  if (!sb) return [503, { error: "no_disponible", message: "Falta configurar la clave de servicio en Vercel (SUPABASE_SERVICE_ROLE_KEY)." }];
  const { data: who } = await sb.auth.getUser(token || "");
  const uid = who?.user?.id;
  if (!uid) return [401, { error: "sesion", message: "Tu sesión venció. Volvé a entrar." }];
  const { data: adm } = await sb.from("admins").select("user_id").eq("user_id", uid).maybeSingle();
  if (!adm) return [403, { error: "permiso", message: "Solo un administrador puede manejar usuarios de boletería." }];

  const b = body && typeof body === "object" ? body : {};
  const pass = String(b.password || "");
  const passOk = pass.length >= 8 && pass.length <= 72;

  if (b.action === "create") {
    const username = String(b.username || "").trim().toLowerCase(), name = String(b.name || "").trim().slice(0, 60);
    const role = b.role === "guarda" ? "guarda" : "boleteria";                        // guarda: vende y controla a bordo
    const boleteria = role === "guarda" ? "A bordo" : String(b.boleteria || "").trim().slice(0, 60);
    if (!USER.test(username)) return [400, { error: "datos", message: "El usuario va en minúsculas, sin espacios (3 a 30 letras, números, punto o guion)." }];
    if (name.length < 2 || !boleteria) return [400, { error: "datos", message: "Completá el nombre y la boletería." }];
    if (!passOk) return [400, { error: "datos", message: "La contraseña tiene que tener al menos 8 caracteres." }];
    const { data: dup } = await sb.from("staff").select("user_id").eq("username", username).maybeSingle();
    if (dup) return [409, { error: "existe", message: "Ese usuario ya existe. Elegí otro." }];
    const { data: made, error } = await sb.auth.admin.createUser({ email: `${username}@${STAFF_DOMAIN}`, password: pass, email_confirm: true, user_metadata: { name, boleteria, role } });
    if (error || !made?.user) return [400, { error: "auth", message: /registered|exists/i.test(error?.message || "") ? "Ese usuario ya existe. Elegí otro." : "No se pudo crear el usuario." }];
    const { error: e2 } = await sb.from("staff").insert({ user_id: made.user.id, username, name, boleteria, role, active: true });
    if (e2) { await sb.auth.admin.deleteUser(made.user.id); return [500, { error: "interno", message: "No se pudo guardar el vendedor." }]; }
    return [200, { ok: true, user_id: made.user.id, username }];
  }

  if (b.action === "password") {
    if (!passOk) return [400, { error: "datos", message: "La contraseña tiene que tener al menos 8 caracteres." }];
    const { data: st } = await sb.from("staff").select("user_id").eq("user_id", String(b.user_id || "")).maybeSingle();
    if (!st) return [404, { error: "no_existe", message: "No existe ese vendedor." }];
    const { error } = await sb.auth.admin.updateUserById(st.user_id, { password: pass });
    if (error) return [500, { error: "auth", message: "No se pudo cambiar la contraseña." }];
    return [200, { ok: true }];
  }

  return [400, { error: "datos", message: "Acción desconocida." }];
}

export default async function (req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); res.status(405).json({ error: "metodo" }); return; }
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = null; } }
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  try {
    const [status, json] = await handle({ sb: client(), token, body });
    res.status(status).json(json);
  } catch (e) {
    console.error("[staff]", e?.message);
    res.status(500).json({ error: "interno", message: "No pudimos completar la operación. Probá de nuevo." });
  }
}
