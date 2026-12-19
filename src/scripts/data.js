// Capa de datos de la web. El contenido real vive en la base (se edita desde /admin);
// acá se mezcla con los valores por defecto (src/content/defaults.js) y se expone como "enlaces vivos":
// cuando setContent() reasigna una variable, todos los módulos que la importan ven el valor nuevo.
import { setCityLabel } from "./place-label.js";
import { DEFAULT_CONTENT } from "../content/defaults.js";

export const TZ = "America/Argentina/Jujuy";
export const TRUNK = [
  "San Salvador de Jujuy", "Volcán", "Tumbaya", "Purmamarca", "Maimará", "Tilcara",
  "Huacalera", "Humahuaca", "Tres Cruces", "Abra Pampa", "La Quiaca",
];

// ---- utilidades ----
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
export function mergeContent(base, over) {
  if (!isObj(base) || !isObj(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(over)) out[k] = isObj(base[k]) && isObj(over[k]) ? mergeContent(base[k], over[k]) : over[k] === undefined ? base[k] : over[k];
  return out;
}

// ---- contenido vivo ----
export let CONTENT, SITE, TEXTS, HERO, ROUTES, ORIGINS, DESTINATIONS, GALLERY, BOARD_IMAGE, BOLETERIAS, FAQ, SERVICES, JOURNEY, BUSES, BOOKING;
export let WA_NUMBER, AGENT_ID;

export function setContent(remote) {
  const c = mergeContent(DEFAULT_CONTENT, remote && typeof remote === "object" ? remote : {});
  setCityLabel(c.texts?.horarios?.cityName);
  CONTENT = c;
  SITE = c.site; TEXTS = c.texts; HERO = c.hero; ROUTES = c.routes;
  DESTINATIONS = c.destinations; GALLERY = c.gallery; BOARD_IMAGE = c.boardImage;
  BOLETERIAS = c.boleterias; FAQ = c.faq; SERVICES = c.services; JOURNEY = c.journey; BUSES = c.buses; BOOKING = c.booking;
  WA_NUMBER = c.site.whatsapp; AGENT_ID = c.site.agentId;
  ORIGINS = [...new Set(ROUTES.map((r) => r.from))];
  return c;
}
setContent(null);

// ---- dónde se sube en cada parada ----
// Ubicación del mapa: coordenadas "-23.57, -65.39" o un link de Google Maps (se toman las coordenadas que trae).
// Un link corto (maps.app.goo.gl) no trae coordenadas: se usa tal cual para "Cómo llegar".
export function parseMapRef(v) {
  const s = String(v || "").trim();
  if (!s) return null;
  const m = /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/.exec(s) || /(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})/.exec(s);
  if (m) {
    const lat = Number(m[1]), lng = Number(m[2]);
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng, href: `https://www.google.com/maps/search/?api=1&query=${lat},${lng}` };
  }
  return /^https?:\/\//i.test(s) ? { lat: null, lng: null, href: s } : null;
}
const normName = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\*$/, "").replace(/^terminal\s+/, "").replace(/^jujuy$/, "san salvador de jujuy").trim();
// Lo publicado por la empresa para esa parada: dónde se sube y cómo llegar. Si la parada no tiene nada cargado pero es una
// boletería con dirección, se usa esa dirección. Nunca se inventa un lugar: sin datos, devuelve vacío.
export function stopInfo(name, content = CONTENT) {
  const e = (content?.paradas || []).find((p) => normName(p.name) === normName(name));
  const bol = (content?.boleterias || []).find((b) => normName(b.name) === normName(name));
  const where = String(e?.where || "").trim() || String(bol?.sub || "").trim();
  const ref = parseMapRef(e?.map);
  const href = ref?.href || (where ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${where}, ${name}, Jujuy`)}` : null);
  return { where, href, lat: ref?.lat ?? null, lng: ref?.lng ?? null, exact: !!ref };
}

// ---- consultas de horarios ----
// ¿Esa salida entra en esa parada? Cada servicio tiene una lista de paradas, pero no todos los coches paran en todas:
// en el panel (Horario de paso por salida) se marca con "no" la parada donde un coche NO entra.
export const serves = (r, time, stop) => {
  const v = r.passes?.[time]?.[stop];
  return !(v !== undefined && v !== null && ["", "no", "x", "no entra"].includes(String(v).trim().toLowerCase()));
};
// ¿Esa salida se muestra en la web? Se ve salvo que en el panel la oculten («En la web» destildado, route.hide) o la den
// de baja («Retirada», route.retired). Mostrar es informar: el pasajero ve todas las salidas que la empresa publica.
export const shown = (r, time) => !(r.hide || []).includes(time) && !(r.retired || []).includes(time);
// ¿Esa salida se vende por la web? Tiene que verse y, si la empresa prendió «solo directos» (booking.directOnly), estar marcada
// como directa (route.direct). Las demás se muestran como información («consultar en boletería»). La base controla lo mismo al reservar.
export const forSale = (r, time) => shown(r, time) && (!BOOKING?.directOnly || (r.direct || []).includes(time));
// Con "solo directos" se vende de terminal a terminal: el único destino de un servicio es su última parada.
const pairs = (r) => (r.pairFares && typeof r.pairFares === "object" && Object.keys(r.pairFares).length ? r.pairFares : null);
const pairPrice = (r, from, to) => { const v = Number(pairs(r)?.[from]?.[to]); return Number.isFinite(v) && v > 0 ? v : null; };
// con "solo directos": los tramos con tarifa en la planilla de la empresa (route.pairFares) o, sin planilla, hasta la terminal
export const sellsTo = (r, stop) => !BOOKING?.directOnly || (pairs(r) ? pairPrice(r, r.from, stop) != null : stop === (r.stops || []).at(-1));
// Algunos coches vienen de Perico (antes de San Salvador de Jujuy) o siguen hasta Perico (después): lo informa la empresa en el horario de paso.
export function periEnds(r, time) {
  const v = r.passes?.[time]?.Perico;
  if (!v || !/^\d{1,2}:\d{2}$/.test(String(v))) return null;
  const t = String(v).padStart(5, "0"), origin = r.from === "San Salvador de Jujuy" || r.stops.includes("San Salvador de Jujuy");
  if (!origin) return null;
  // viene de Perico si pasa por Perico antes de la salida de este servicio (en Jujuy); sigue a Perico si el servicio termina en Jujuy
  return r.from === "San Salvador de Jujuy" ? { kind: "viene", time: t } : { kind: "sigue", time: t };
}
// destinos que se reservan desde el origen: los que tienen al menos una salida a la venta que de verdad para ahí
export const destinationsFor = (origin) => [...new Set(ROUTES.filter((r) => r.from === origin).flatMap((r) => r.stops.filter((s) => sellsTo(r, s) && (r.times || []).some((t) => forSale(r, t) && serves(r, t, s)))))];
// orígenes desde donde se reserva por la web
export const bookOrigins = () => ORIGINS.filter((o) => destinationsFor(o).length);

export function search(origin, dest) {
  const out = [];
  ROUTES.filter((r) => r.from === origin && r.stops.includes(dest) && sellsTo(r, dest)).forEach((r) =>
    r.times.forEach((t) => { if (forSale(r, t) && serves(r, t, dest)) out.push({ time: t, service: r.service, days: r.days?.[t], note: r.note, route: r.id, peri: periEnds(r, t) }); })
  );
  return out.sort((a, b) => a.time.localeCompare(b.time));
}

export { placeLabel as short } from "./place-label.js";

// En el cuadro público, el destino final se toma por salida, no del nombre global del servicio.
export const continuesToPerico = (r, time) => r.from === "La Quiaca" && (r.stops || []).includes("San Salvador de Jujuy")
  && /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(String(r.passes?.[time]?.Perico ?? "").trim());
export function publicTerminus(r, time) {
  if (time && continuesToPerico(r, time)) return "Perico";
  if (time && r.from === "La Quiaca" && (r.stops || []).includes("San Salvador de Jujuy")) return "San Salvador de Jujuy";
  return r.to;
}

// ---- reservas ----
// paradas en orden de viaje: 0 = origen del servicio
export const stopsOf = (r) => [r.from, ...(r.stops || [])];
// el coche de un servicio (si no tiene uno elegido o fue borrado, el primero)
export const busFor = (r) => BUSES.find((b) => b.id === r.busId) || BUSES[0];
// asientos reales del plano (sin pasillos)
export const seatsOf = (bus) => (bus?.rows || []).flat().filter((s) => s != null && String(s).trim() !== "").map(String);
const DOWS = ["dom", "lun", "mar", "mie", "jue", "vie", "sab"];
const noAcc = (x) => String(x).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
// ¿el texto de días ("mar · jue", "lun a vie", vacío = todos) incluye la fecha ISO?
export function runsOn(txt, iso) {
  const t = noAcc(txt || ""); if (!t.trim()) return true;
  const set = new Set(DOWS.filter((d) => new RegExp("(^|[^a-z])" + d).test(t)));
  for (const m of t.matchAll(/(^|[^a-z])(dom|lun|mar|mie|jue|vie|sab)[a-z]*\s*a\s*(dom|lun|mar|mie|jue|vie|sab)/g)) { let i = DOWS.indexOf(m[2]); const j = DOWS.indexOf(m[3]); for (let k = 0; k < 7; k++) { set.add(DOWS[i]); if (i === j) break; i = (i + 1) % 7; } }
  if (!set.size) return true;
  return set.has(DOWS[new Date(iso + "T12:00:00").getDay()]);
}
// precio entre dos paradas: la tarifa de cada parada es lo que cuesta desde el origen del servicio
export function fareBetween(r, from, to) {
  const f = r.fares || {}, st = stopsOf(r);
  const p = pairPrice(r, st[from], st[to]); if (p != null) return p; // tarifa del tramo publicada (planilla)
  const a = from === 0 ? 0 : f[st[from]], b = f[st[to]];
  return typeof a === "number" && typeof b === "number" && b > a ? b - a : null;
}
