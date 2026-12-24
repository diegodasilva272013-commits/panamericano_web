// Datos agregados de bol_block_stats, nunca se calcula ocupación ni venta a partir de ellos.
const norm = value => String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().trim().replace(/\s+/g, " ");
export const NO_REASON = "Sin motivo indicado";

export function parseBlockStats(data) {
  if (!Array.isArray(data)) throw new Error("block_stats_invalid");
  return data.map(r => {
    if (!r || (r.reason !== null && typeof r.reason !== "string") ||
        !Number.isSafeInteger(r.blocked) || !Number.isSafeInteger(r.released) ||
        r.blocked < 0 || r.released < 0 || r.released > r.blocked) throw new Error("block_stats_invalid");
    return { reason: r.reason?.trim() || NO_REASON, blocked: r.blocked, released: r.released };
  });
}
export function filterBlockStats(rows, query) {
  const q = norm(query);
  return rows.filter(r => !q || norm(r.reason).includes(q));
}
export function blockTotals(rows) {
  return rows.reduce((a,r)=>({ blocked:a.blocked+r.blocked, released:a.released+r.released }), {blocked:0,released:0});
}
