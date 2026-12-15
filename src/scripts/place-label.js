const CITY = "S.S. DE JUJUY";

// Solo presentación. No cambiar el nombre que llevan las rutas, reservas ni registros GPS.
export const placeLabel = (name) => {
  const value = String(name ?? "").trim();
  return /^(?:terminal\s+)?(?:jujuy|san salvador de jujuy|s\.\s*s\.\s+de jujuy)(\*)?$/i.test(value)
    ? CITY + (value.endsWith("*") ? "*" : "") : name;
};

export const cityCopy = (value) => String(value ?? "")
  .replace(/\bSan Salvador de Jujuy\b/gi, CITY)
  .replace(/\bJujuy(?=\s*(?:→|↔))/gi, CITY)
  .replace(/(→\s*|↔\s*|\b(?:hacia|pasan por|hasta)\s+)Jujuy\b/gi, (_m, prefix) => prefix + CITY);
