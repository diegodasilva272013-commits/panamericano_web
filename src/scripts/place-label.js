export const DEFAULT_CITY_LABEL = "S.S. DE JUJUY";
let cityLabel = DEFAULT_CITY_LABEL;

// El panel cambia el rótulo; el nombre de la localidad en los datos nunca cambia.
export function setCityLabel(value) {
  const label = typeof value === "string" ? value.trim() : "";
  cityLabel = label && label.length <= 40 ? label : DEFAULT_CITY_LABEL;
}

// Solo presentación. No cambiar el nombre que llevan las rutas, reservas ni registros GPS.
export const placeLabel = (name) => {
  const value = String(name ?? "").trim();
  return /^(?:terminal\s+)?(?:jujuy|san salvador de jujuy|s\.\s*s\.\s+de jujuy)(\*)?$/i.test(value)
    ? cityLabel + (value.endsWith("*") ? "*" : "") : name;
};

export const cityCopy = (value) => String(value ?? "")
  .replace(/\b(?:San Salvador de Jujuy|S\.\s*S\.\s+de Jujuy)\b/gi, () => cityLabel)
  .replace(/\bJujuy(?=\s*(?:→|↔))/gi, () => cityLabel)
  .replace(/(→\s*|↔\s*|\b(?:hacia|pasan por|hasta)\s+)Jujuy\b/gi, (_m, prefix) => prefix + cityLabel);
