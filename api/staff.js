// Usuarios de boletería: los crea desde el ERP quien tenga el permiso "Administrar usuarios y permisos".
// Crear un usuario de inicio de sesión necesita la clave de servicio de Supabase, que vive SOLO en Vercel: por eso
// pasa por acá y no por el navegador. Cada pedido trae la sesión de la persona y se comprueba su permiso en la base
// (si la base todavía no tiene la migración de permisos, vale la regla vieja: solo la tabla de administradores).
import { STAFF_DOMAIN, USERNAME as USER, hasPerm, canManage, sessionUser, log, endpoint } from "./_lib/access.js";

export { STAFF_DOMAIN };

export async function handle({ sb, token, body }) {
  if (!sb) return [503, { error: "no_disponible", message: "Falta configurar la clave de servicio en Vercel (SUPABASE_SERVICE_ROLE_KEY)." }];
  const uid = await sessionUser(sb, token);
  if (!uid) return [401, { error: "sesion", message: "Tu sesión venció. Volvé a entrar." }];
  if (!(await hasPerm(sb, uid, "usuarios.administrar"))) return [403, { error: "permiso", message: "Tu usuario no tiene permiso para administrar usuarios." }];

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
    await log(sb, { actor: uid, target: made.user.id, targetName: name, action: "usuario_alta", detail: { login: username, venta: role, boleteria } });
    return [200, { ok: true, user_id: made.user.id, username }];
  }

  if (b.action === "password") {
    if (!passOk) return [400, { error: "datos", message: "La contraseña tiene que tener al menos 8 caracteres." }];
    const { data: st } = await sb.from("staff").select("user_id").eq("user_id", String(b.user_id || "")).maybeSingle();
    if (!st) return [404, { error: "no_existe", message: "No existe ese vendedor." }];
    if (!(await canManage(sb, uid, st.user_id))) return [403, { error: "permiso", message: "Esa persona puede hacer cosas que vos no podés: solo le cambia la contraseña alguien con más permisos." }];
    const { error } = await sb.auth.admin.updateUserById(st.user_id, { password: pass });
    if (error) return [500, { error: "auth", message: "No se pudo cambiar la contraseña." }];
    await log(sb, { actor: uid, target: st.user_id, action: "contrasena", detail: {} });
    return [200, { ok: true }];
  }

  return [400, { error: "datos", message: "Acción desconocida." }];
}

export default endpoint("staff", handle);
