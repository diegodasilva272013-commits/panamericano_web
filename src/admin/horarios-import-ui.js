import { h, undoToast, toast, confirmBox } from "./ui.js";
import { createImportPreview, applyScheduleImport } from "./horarios-import-core.js";

const TEMPLATE = "Origen;Destino;Hora de salida;Parada;Hora de paso\r\nSan Salvador de Jujuy;La Quiaca;00:15;Abra Pampa;03:30\r\nSan Salvador de Jujuy;La Quiaca;00:15;La Quiaca;04:45\r\n";
const nameFor = (r) => r.label + " · " + r.time;

function descargarEjemplo() {
  const url = URL.createObjectURL(new Blob(["\uFEFF", TEMPLATE], { type: "text/csv;charset=utf-8" }));
  const link = h("a", { href: url, download: "plantilla-horarios.csv" }); link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function scheduleImportTool({ routes, dirty, rerender, commitPendingEdit }) {
  const panel = h("div", { class: "schedule-import__view", "aria-live": "polite" });
  const input = h("input", {
    type: "file", accept: ".pdf,.png,.jpg,.jpeg,.xlsx,.xls,.csv", "aria-label": "Archivo de nuevos horarios",
  });
  let lectura = 0;
  input.addEventListener("change", async () => {
    const id = ++lectura, file = input.files?.[0];
    if (!file) return;
    const status = h("p", { class: "hint", role: "status" }, "Preparando lectura…");
    panel.replaceChildren(status);
    try {
      const { readScheduleFile } = await import("./horarios-import-file.js");
      const sheets = await readScheduleFile(file, msg => { if (id === lectura) status.textContent = msg; });
      if (id !== lectura) return;
      const result = createImportPreview(sheets, routes);
      draw(file.name, result);
    } catch (err) {
      if (id === lectura) panel.replaceChildren(h("p", { class: "err", role: "alert" }, "No se pudo leer el archivo. ", err?.message || "Revisá el formato y volvé a intentar."));
    } finally { if (id === lectura) input.value = ""; }
  });
  const draw = (filename, { candidates, warnings }) => {
    const eligible = candidates.filter(x => !x.unchanged && !x.conflict && !x.retired);
    const selected = new Set(), checks = new Map();
    const makeDirect = h("input", { type: "checkbox", "aria-label": "Dejar las salidas nuevas seleccionadas como directas" });
    const status = h("p", { class: "hint", role: "status" });
    const apply = h("button", { class: "btn btn--primary", type: "button", disabled: true }, "Copiar al borrador");
    const stats = () => {
      apply.disabled = !selected.size;
      status.textContent = selected.size + " de " + eligible.length + " salidas con cambios seleccionadas.";
    };
    apply.addEventListener("click", async () => {
      if (!selected.size) return;
      const newDirect = makeDirect.checked;
      const selection = new Set(selected);
      if (!(await confirmBox("Vas a copiar " + selection.size + " salidas al borrador. Todavía no se publica nada. Los horarios sin seleccionar no cambian.", "Copiar al borrador", "Volver a revisar", { focusCancel: true }))) return;
      if (!commitPendingEdit()) return;
      try {
        undoToast("Se copiaron los horarios al borrador. Revisalos antes de guardar y publicar.", () => {
          applyScheduleImport(routes, candidates, selection, { newDirect });
          dirty(); rerender();
        });
      } catch (err) { toast(err?.message || "No pudimos copiar los horarios.", "err", 7500); }
    });
    const all = h("button", { type: "button", class: "btn btn--ghost", onclick: () => {
      eligible.forEach(x => { selected.add(x.key); checks.get(x.key).checked = true; }); stats();
    } }, "Seleccionar cambios válidos");
    const clear = h("button", { type: "button", class: "btn btn--ghost", onclick: () => {
      selected.clear(); checks.forEach(x => { x.checked = false; }); stats();
    } }, "Desmarcar todo");
    const hcell = (name) => h("th", { scope: "col" }, name);
    const rows = candidates.map(c => {
      const route = routes.find(r => r.id === c.routeId);
      const eligible = !c.unchanged && !c.conflict && !c.retired;
      const check = h("input", { type: "checkbox", "aria-label": "Incluir " + nameFor(c), disabled: !eligible });
      if (eligible) {
        checks.set(c.key, check);
        check.addEventListener("change", () => { if (check.checked) selected.add(c.key); else selected.delete(c.key); stats(); });
      }
      const kind = c.conflict ? "Conflicto · no se copia" : c.retired ? "Retirada · no se reactiva" : c.unchanged
        ? "Sin cambios" : c.recognized ? "Cambiar horas de paso" : "Nueva salida";
      const changes = Object.entries(c.passes);
      return h("tr", {}, h("td", {}, check),
        h("th", { scope: "row" }, c.label, h("small", {}, c.service || c.routeId)),
        h("td", { class: "mono" }, c.time), h("td", {}, kind),
        h("td", {}, ...(changes.length ? changes.map(([place, after]) => h("div", {},
          h("strong", {}, place + ": "), route?.passes?.[c.time]?.[place] ?? "sin dato", " → ", after === "no" ? "No entra" : after))
          : [h("span", {}, c.unchanged ? "Igual que el borrador" : "Sin cambios en paradas")])),
        h("td", {}, c.source));
    });
    panel.replaceChildren(
      h("h4", {}, "Vista previa: " + filename),
      h("p", { class: "hint" }, "Verificá el recorrido, la salida y cada hora de paso contra el archivo. Las filas ambiguas se informan pero no se importan."),
      warnings.length ? h("details", { class: "adv", open: true }, h("summary", {}, warnings.length + " observaciones para revisar"),
        h("ul", { class: "schedule-import__warnings" }, warnings.map(w => h("li", {}, h("strong", {}, w.source + ": "), w.msg)))) : null,
      rows.length ? h("div", { class: "schedule-import__table" }, h("table", {},
        h("thead", {}, h("tr", {}, ...["Incluir", "Recorrido", "Salida", "Estado", "Antes → después", "Origen del dato"].map(hcell))),
        h("tbody", {}, ...rows))) : h("p", { class: "warn" }, "No se encontraron salidas para copiar. No se modificaron tus horarios."),
      eligible.length ? h("div", { class: "stack stack--tight" },
        h("div", { class: "schedule-import__actions" }, all, clear), status,
        eligible.some(x => !x.recognized) ? h("label", { class: "schedule-import__direct" }, makeDirect,
          h("span", {}, "Marcar las salidas nuevas elegidas como directas. Si no lo marcás, quedan retiradas y ocultas hasta que las habilites.")) : null,
        h("div", { class: "schedule-import__actions" }, apply)) : null,
    );
    stats();
  };
  return h("details", { class: "adv schedule-import" },
    h("summary", {}, "Cargar horarios desde PDF, foto o Excel"),
    h("div", { class: "stack stack--tight schedule-import__body" },
      h("p", { class: "hint" }, "PDF, foto JPG/PNG, Excel XLSX/XLS o CSV, hasta 10 MB. El archivo se lee acá, no se sube a ningún servidor. Elegí qué copiar al borrador; después usá Guardar y publicar para confirmarlo."),
      h("label", { class: "field" }, h("span", {}, "Elegí el archivo con nuevos horarios"), input),
      h("button", { class: "btn btn--ghost schedule-import__example", type: "button", onclick: descargarEjemplo }, "Descargar plantilla CSV"),
      panel));
}
