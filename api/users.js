// Usuarios del sistema (ERP > Usuarios y permisos): crear el inicio de sesión, cambiar la contraseña y bloquear o
// habilitar el acceso. Eso necesita la clave de servicio de Supabase, que vive SOLO en Vercel: por eso pasa por acá.
// Los perfiles y permisos NO se tocan acá: los cambia la propia persona que administra, desde el ERP, con las funciones
// de la base (acc_user_save, acc_staff_set), que controlan que nadie dé más de lo que tiene.
import { STAFF_DOMAIN, loginToEmail, hasPerm, canManage, sessionUser, log, endpoint } from "./_lib/access.js";

const FOREVER = "876000h"; // ~100 años: así se "bloquea" un usuario en Supabase Auth
const passOk = (p) => typeof p === "string" && p.length >= 8 && p.length <= 72;
const PASS_MSG = "La contraseña tiene que tener entre 8 y 72 caracteres.";

export async function handle({ sb, token, body }) {
  if (!sb) return [503, { error: "no_disponible", message: "Falta configurar la clave de servicio en Vercel (SUPABASE_SERVICE_ROLE_KEY)." }];
  const uid = await sessionUser(sb, token);
  if (!uid) return [401, { error: "sesion", message: "Tu sesión venció. Volvé a entrar." }];
  if (!(await hasPerm(sb, uid, "usuarios.administrar"))) return [403, { error: "permiso", message: "Tu usuario no tiene permiso para administrar usuarios." }];
  const b = body && typeof body === "object" ? body : {};

  if (b.action === "create") {
    const who = loginToEmail(b.login);
    const name = String(b.name || "").trim().replace(/\s+/g, " ");
    const note = String(b.note || "").trim().slice(0, 300);
    if (!who) return [400, { error: "datos", message: "El usuario va en minúsculas, sin espacios (3 a 30 letras, números, punto o guion), o es un email." }];
    if (name.length < 2 || name.length > 80) return [400, { error: "datos", message: "Escribí el nombre (2 a 80 letras)." }];
    if (!passOk(b.password)) return [400, { error: "datos", message: PASS_MSG }];
    const { data: dup } = await sb.from("acc_users").select("user_id").eq("login", who.login).maybeSingle();
    let taken = !!dup;
    if (!taken && who.username) taken = !!(await sb.from("staff").select("user_id").eq("username", who.username).maybeSingle()).data;
    if (taken) return [409, { error: "existe", message: "Ese usuario ya existe. Elegí otro." }];
    const { data: made, error } = await sb.auth.admin.createUser({ email: who.email, password: b.password, email_confirm: true, user_metadata: { name } });
    if (error || !made?.user) {
      const exists = /registered|exists/i.test(error?.message || "");
      return [exists ? 409 : 400, { error: exists ? "existe" : "auth", message: exists ? "Ya hay una cuenta con ese usuario o email. Si es de alguien que ya está en la lista, editalo desde ahí." : "No se pudo crear el usuario." }];
    }
    const id = made.user.id;
    const { error: e2 } = await sb.from("acc_users").insert({ user_id: id, login: who.login, name, note, active: true, updated_by: uid });
    if (e2) { await sb.auth.admin.deleteUser(id); return [500, { error: "interno", message: "No se pudo guardar el usuario." }]; }
    await log(sb, { actor: uid, target: id, targetName: name, action: "usuario_alta", detail: { login: who.login } });
    return [200, { ok: true, user_id: id, login: who.login, email: who.email }];
  }

  const target = String(b.user_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(target)) return [400, { error: "datos", message: "Falta el usuario." }];
  if (!(await canManage(sb, uid, target)))
    return [403, { error: "permiso", message: target === uid ? "Lo tuyo lo cambia otra persona que administre usuarios." : "Esa persona puede hacer cosas que vos no podés (o es administrador general): solo la puede cambiar alguien con más permisos." }];
  const { data: au } = await sb.auth.admin.getUserById(target);
  if (!au?.user) return [404, { error: "no_existe", message: "Ese usuario no existe." }];
  const { data: row } = await sb.from("acc_users").select("name").eq("user_id", target).maybeSingle();
  const { data: st } = await sb.from("staff").select("username, name").eq("user_id", target).maybeSingle();
  const name = row?.name || st?.name || au.user.email || "";

  if (b.action === "password") {
    if (!passOk(b.password)) return [400, { error: "datos", message: PASS_MSG }];
    const { error } = await sb.auth.admin.updateUserById(target, { password: b.password });
    if (error) return [500, { error: "auth", message: "No se pudo cambiar la contraseña." }];
    await log(sb, { actor: uid, target, targetName: name, action: "contrasena", detail: {} }); // nunca la contraseña
    return [200, { ok: true }];
  }

  if (b.action === "active") {
    const on = b.active === true;
    const { error } = await sb.auth.admin.updateUserById(target, { ban_duration: on ? "none" : FOREVER });
    if (error) return [500, { error: "auth", message: on ? "No se pudo habilitar el acceso." : "No se pudo bloquear el acceso." }];
    // la ficha manda: inactivo = ningún permiso y no vende, aunque todavía tenga una sesión abierta
    const login = row ? null : st?.username || String(au.user.email || "").toLowerCase().replace(`@${STAFF_DOMAIN}`, "");
    const { error: e2 } = row
      ? await sb.from("acc_users").update({ active: on, updated_at: new Date().toISOString(), updated_by: uid }).eq("user_id", target)
      : await sb.from("acc_users").insert({ user_id: target, login, name: name.length >= 2 ? name : login, active: on, updated_by: uid });
    if (e2) return [500, { error: "interno", message: "Se cambió el inicio de sesión pero no la ficha. Probá de nuevo." }];
    await log(sb, { actor: uid, target, targetName: name, action: on ? "acceso_habilitado" : "acceso_bloqueado", detail: {} });
    return [200, { ok: true, active: on }];
  }

  return [400, { error: "datos", message: "Acción desconocida." }];
}

export default endpoint("users", handle);
