import { h, icon, input, kpi, put, table } from "./kit.js";
import { sb } from "./api.js";
import { addDays, todayJ } from "./model.js";
import { pageHead } from "./views-ops.js";

export function bloqueos() {
  const hoy = todayJ();
  const desde = input({ label: "Desde", type: "date", value: addDays(hoy, -29), required: true });
  const hasta = input({ label: "Hasta", type: "date", value: hoy, required: true });
  const out = h("div", { class: "vstack", "aria-live": "polite" });
  const submit = h("button", { type: "submit", class: "btn btn--primary" }, icon("search", 17), "Consultar");
  let busy = false;
  async function load() {
    if (busy) return;
    const p_from = desde.get(), p_to = hasta.get();
    if (!p_from || !p_to || p_to < p_from) {
      hasta.error("Elegí un período válido.");
      return;
    }
    hasta.error("");
    busy = submit.disabled = desde.input.disabled = hasta.input.disabled = true;
    put(out, h("p", { class: "hint" }, "Consultando bloqueos…"));
    try {
      const { data, error } = await sb.rpc("bol_block_stats", { p_from, p_to });
      if (error) throw error;
      const rows = data || [];
      const totals = rows.reduce((a, r) => ({ blocked: a.blocked + r.blocked, released: a.released + r.released }), { blocked: 0, released: 0 });
      put(out, h("div", { class: "kpis kpis--sm" },
        kpi({ label: "Asientos bloqueados", value: String(totals.blocked) }),
        kpi({ label: "Liberados de esos bloqueos", value: String(totals.released) })),
      table({ label: "Bloqueos por motivo", empty: "No hubo bloqueos en el período seleccionado.", rows, cols: [
        { h: "Motivo", c: (r) => r.reason ?? "Sin motivo indicado" },
        { h: "Bloqueados", c: (r) => String(r.blocked) },
        { h: "Liberados", c: (r) => String(r.released) },
      ] }),
      h("p", { class: "hint" }, "Se cuenta un registro por asiento y tramo cada vez que se bloquea, no por operación. Los liberados siguen en el historial y no cuentan como ventas."));
    } catch {
      put(out, h("p", { class: "warn", role: "alert" }, "No se pudieron consultar los bloqueos. Revisá la conexión y volvé a intentar."));
    } finally {
      busy = submit.disabled = desde.input.disabled = hasta.input.disabled = false;
    }
  }
  const filtros = h("form", { class: "filters", onsubmit: (e) => { e.preventDefault(); void load(); } },
    desde.el, hasta.el, submit);
  void load();
  return h("div", { class: "page" },
    pageHead("Estadísticas de bloqueos", "Por fecha de bloqueo en Jujuy, en todas las ventanillas. No incluye ventas, reservas ni cupos externos."), filtros, out);
}
