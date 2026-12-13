// Cuenta de permisos del lado del navegador, igual a la de la base (acc_effective, acc_with_requires, acc_with_dependents),
// para mostrar el resultado mientras se edita. La que vale es la de la base: esto solo la anticipa.
// La prueba gps-server/test/permisos-modelo.test.mjs compara las dos con cientos de combinaciones.
export function model(perms) {
  const by = new Map(perms.map((p) => [p.key, p]));
  const withReq = (keys) => { const out = new Set(); const add = (k) => { if (out.has(k) || !by.has(k)) return; out.add(k); by.get(k).requires.forEach(add); }; keys.forEach(add); return out; };
  const withDeps = (keys) => { const out = new Set(); const add = (k) => { if (out.has(k) || !by.has(k)) return; out.add(k); perms.filter((p) => p.requires.includes(k)).forEach((p) => add(p.key)); }; keys.forEach(add); return out; };
  // roles: [{perms}] elegidos; allow / deny: listas de claves
  const effective = (roles, allow, deny) => {
    const d = withDeps(deny), a = [...withReq(allow)].filter((k) => !d.has(k));
    const fromRoles = new Set(roles.flatMap((r) => r.perms));
    const all = new Set([...fromRoles, ...a].filter((k) => !d.has(k)));
    return { all, fromRoles, allow: new Set(a), deny: d };
  };
  const areas = [...new Set(perms.map((p) => p.area))].map((area) => ({ area, perms: perms.filter((p) => p.area === area) }));
  return { by, withReq, withDeps, effective, areas };
}
export const appsOf = (eff, staff, superadmin) => ({
  erp: superadmin || [...eff].some((k) => k !== "web.editar"),
  web: superadmin || eff.has("web.editar"),
  boleteria: superadmin || eff.has("boleteria.supervisar") || (staff?.active && staff.role === "boleteria"),
  guarda: superadmin || (staff?.active && staff.role === "guarda"),
});

