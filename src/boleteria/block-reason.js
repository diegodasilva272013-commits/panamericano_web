import { h } from "../admin/ui.js";

export const QUICK_BLOCK_REASONS = Object.freeze(["ABONO DOCENTE", "BEGUP", "DISCAPACIDAD"]);

export function blockReasonField(draft) {
  let buttons;
  const sync = () => {
    const value = draft.reason.trim().replace(/\s+/g, " ").toUpperCase();
    buttons.forEach((button, i) => button.setAttribute("aria-pressed", String(value === QUICK_BLOCK_REASONS[i])));
  };
  const input = h("input", {
    id: "block-reason", value: draft.reason, maxlength: 200, autocomplete: "off",
    placeholder: "Elegí un motivo o escribí otro",
    "aria-describedby": "block-reason-help",
    oninput: () => { draft.reason = input.value; sync(); },
  });
  buttons = QUICK_BLOCK_REASONS.map((label) => h("button", {
    type: "button", class: "btn btn--ghost",
    onclick: () => { draft.reason = label; input.value = label; sync(); },
  }, label));
  sync();
  return h("div", { class: "block-reason" },
    h("label", { class: "field", for: input.id }, h("span", {}, "Motivo (opcional)"), input),
    h("div", { class: "block-reason__quick", role: "group", "aria-label": "Motivos frecuentes" }, buttons),
    h("p", { class: "hint", id: "block-reason-help" }, "No incluyas nombres, DNI ni datos médicos."));
}
