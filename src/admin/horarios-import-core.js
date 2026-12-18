// El lector no publica ni inventa servicios: prepara cambios para rutas que ya existen.
const MAX_COLUMNS = 48;
const MAX_ROWS = 300;
const MAX_TRIPS = 200;
const SLOT = /^(?:\d{1,2}[:.h]\d{2}|NO(?:\s+ENTRA)?|[—–-])$/i;
const norm = (v) => String(v ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export const normPlace = (v) => /^(?:(?:s s(?: de)?|san salvador ?(?:de)?) )?jujuy$/.test(norm(v)) ? "san salvador de jujuy" : norm(v);
export const parseTime = (v) => {
  if (Number.isFinite(v) && v >= 0 && v < 1) {
    const m = Math.round(v * 1440);
    return m < 1440 ? String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0") : null;
  }
  const m = /^(\d{1,2})[:.h](\d{2})(?::00)?$/i.exec(String(v ?? "").trim());
  return m && +m[1] < 24 && +m[2] < 60 ? m[1].padStart(2, "0") + ":" + m[2] : null;
};
const toMin = (t) => +t.slice(0, 2) * 60 + +t.slice(3);
const noEntra = (v) => /^no(?:\s+entra)?$/i.test(String(v ?? "").trim());
const render = (v) => String(v ?? "").trim();
const blank = (v) => !render(v) || /^[—–-]+$/.test(render(v));
const oneOf = (v, ...vs) => vs.includes(norm(v));
const directional = (s) => /^\s*(?:ida|vuelta)\b/i.test(s);
const snapshot = (r, time) => JSON.stringify([r.from, r.to, r.pre || [], r.stops || [], r.passes?.[time] || {}, r.days?.[time] || ""]);
const pair = (r) => [r.from, r.to].map(normPlace).join("|");
const stopsOf = (r) => [...(r.pre ?? []), ...r.stops ?? []];
const cap = (v) => String(v ?? "").slice(0, 160);
const bounds = (times, origin, route) => {
  let prev = toMin(origin);
  for (const stop of route.stops ?? []) {
    const t = times[stop]; if (!t || t === "no") continue;
    let next = toMin(t); if (next < prev) next += 1440;
    if (next < prev || next - toMin(origin) > 720) return false;
    prev = next;
  }
  prev = toMin(origin);
  for (const stop of [...route.pre ?? []].reverse()) {
    const t = times[stop]; if (!t || t === "no") continue;
    let next = toMin(t); if (next > prev) next -= 1440;
    if (next > prev || toMin(origin) - next > 360) return false;
    prev = next;
  }
  return true;
};

// Agrupa las coordenadas de PDF/OCR. Las celdas vacías se preservan en su propia columna.
export function gridFromPositioned(source, { rowTolerance = 4, columnTolerance = 11 } = {}) {
  const lines = [];
  for (const item of source.filter(i => i.text?.trim() && Number.isFinite(i.x) && Number.isFinite(i.y)).sort((a, b) => a.y - b.y || a.x - b.x)) {
    const line = lines.at(-1);
    if (line && Math.abs(line.y - item.y) <= rowTolerance) line.items.push(item);
    else lines.push({ y: item.y, items: [item] });
  }
  const out = []; let group = [];
  const finish = () => {
    if (!group.length) return;
    // Centro, no borde izquierdo: 1:15 y 23:15 vienen centrados en la misma columna.
    const centers = [];
    for (const cells of group) {
      if (!cells.label) continue;
      for (const item of cells.data) {
        const x = item.x + (item.width || 0) * 0.5;
        if (!centers.some(c => Math.abs(c - x) <= columnTolerance)) centers.push(x);
      }
    }
    centers.sort((a, b) => a - b);
    for (const cells of group) {
      if (!cells.label || !cells.data.length || centers.length < 1) {
        out.push(cells.raw.join(" ").split(/\s{3,}/));
        continue;
      }
      const row = [cells.label, ...centers.map(() => "")];
      for (const item of cells.data) {
        const x = item.x + (item.width || 0) * 0.5;
        const j = centers.findIndex(c => Math.abs(c - x) <= columnTolerance);
        if (j >= 0) row[j + 1] = row[j + 1] ? row[j + 1] + " " + item.text : item.text;
      }
      out.push(row);
    }
    group = [];
  };
  for (const line of lines) {
    const raw = line.items.sort((a, b) => a.x - b.x).map(x => ({ ...x, text: x.text.trim() }));
    const whole = raw.map(x => x.text).join(" ");
    if (directional(whole)) { finish(); out.push([whole]); continue; }
    const tokens = [];
    for (let i = 0; i < raw.length; i++) {
      const a = raw[i], b = raw[i + 1];
      if (a.text.toUpperCase() === "NO" && /^ENTRA$/i.test(b?.text || "")) {
        tokens.push({ ...a, text: "NO ENTRA", width: b.x + b.width - a.x });
        i++;
      } else tokens.push(a);
    }
    const first = tokens.findIndex(x => SLOT.test(x.text));
    if (first <= 0) { group.push({ raw: raw.map(x => x.text), data: [], label: "" }); continue; }
    group.push({ raw: raw.map(x => x.text), label: tokens.slice(0, first).map(x => x.text).join(" "), data: tokens.slice(first) });
  }
  finish();
  return out;
}

export function createImportPreview(sheets, routes) {
  const entries = new Map(), warnings = [], blocked = new Set();
  const issue = (source, msg) => { if (warnings.length < 80) warnings.push({ source, msg }); };
  const unknown = (source, row) => issue(source, "Sin rótulo o sin columnas reconocibles: " + cap(row.filter(x => render(x)).join(" · ")));
  const accept = (route, time, passes, source, note = []) => {
    const key = route.id + "|" + time;
    if (!time || !route.id || !bounds({ ...route.passes?.[time], ...passes }, time, route)) {
      issue(source, "Horas fuera de orden o escala no confirmada."); return;
    }
    const current = entries.get(key);
    if (current) {
      const incompatible = Object.entries(passes).some(([k, v]) => k in current.passes && current.passes[k] !== v);
      if (incompatible) { current.conflict = true; issue(source, "El mismo servicio y hora tienen valores diferentes: " + time); }
      else { Object.assign(current.passes, passes); current.notes.push(...note); }
      return;
    }
    if (entries.size >= MAX_TRIPS) { issue(source, "El archivo supera 200 salidas; dividilo en archivos más pequeños."); return; }
    entries.set(key, { key, routeId: route.id, label: route.from + " → " + route.to, service: route.service, time, passes, source, notes: [...note],
      baseline: snapshot(route, time), recognized: (route.times || []).includes(time), retired: (route.retired || []).includes(time), conflict: false });
  };
  const section = (part, source) => {
    if (!part.length) return;
    const rows = part.map(([label, ...values]) => ({ label: render(label), values, place: normPlace(label) }));
    const options = routes.flatMap((r) => {
      const i = rows.findIndex(row => row.place === normPlace(r.from));
      const j = rows.findIndex(row => row.place === normPlace(r.to));
      if (i < 0 || j <= i || !rows[i].values.some(v => parseTime(v))) return [];
      const allowed = new Set(stopsOf(r).map(normPlace));
      const extrasBefore = rows.slice(0, i).filter(row => row.values.some(v => parseTime(v)) && !allowed.has(row.place)).length;
      if (i > 1) return [];
      return [{ route: r, i, j, score: (j - i) * 3 + rows.filter(row => allowed.has(row.place)).length - extrasBefore }];
    }).sort((a, b) => b.score - a.score);
    const best = options[0];
    if (!best || best.score === options[1]?.score) { issue(source, "No se encontró un único recorrido existente para esta tabla."); return; }
    const { route, i, j } = best, places = new Map(stopsOf(route).map(p => [normPlace(p), p]));
    for (let col = 0; col < Math.min(MAX_COLUMNS, rows[i].values.length); col++) {
      const time = parseTime(rows[i].values[col]);
      if (!time || !parseTime(rows[j].values[col])) {
        if (rows.some(r => !blank(r.values[col]))) issue(source, "Columna " + (col + 2) + " sin salida o llegada válida; no se importa.");
        continue;
      }
      const passes = {}, notes = [];
      let invalid = false;
      for (const [index, row] of rows.entries()) {
        if (index === i) continue;
        const v = row.values[col];
        if (blank(v)) continue;
        const p = places.get(row.place);
        const h = noEntra(v) ? "no" : parseTime(v);
        if (!p || !h) { invalid = true; notes.push("Sin correspondencia: " + row.label + " " + cap(v)); continue; }
        if (passes[p] && passes[p] !== h) { invalid = true; notes.push("Parada duplicada: " + p); }
        passes[p] = h;
      }
      if (invalid) { issue(source, "Salida " + time + ": " + notes.join("; ") + ". No se importa."); continue; }
      accept(route, time, passes, source);
    }
  };
  for (const sheet of sheets) {
    const rows = sheet.rows.slice(0, MAX_ROWS).map(row => row.slice(0, MAX_COLUMNS + 1));
    if (sheet.review) issue(sheet.label, sheet.review);
    if (sheet.rows.length > MAX_ROWS) issue(sheet.label, "Se leyó hasta la fila 300. Dividí el archivo para leer el resto.");
    const heading = rows.findIndex(row => row.some(x => oneOf(x, "origen", "sale desde")) && row.some(x => oneOf(x, "destino", "destino final")) && row.some(x => oneOf(x, "salida", "hora de salida", "hora")));
    if (heading >= 0) {
      const h = rows[heading];
      const ix = (...names) => h.findIndex(c => oneOf(c, ...names));
      const a = ix("origen", "sale desde"), d = ix("destino", "destino final"), t = ix("salida", "hora de salida", "hora");
      const c = ix("parada", "localidad"), ph = ix("hora de paso", "paso", "llegada"), serv = ix("servicio", "ruta"), days = ix("dias", "dias de circulacion", "vigencia");
      rows.slice(heading + 1).forEach((row, index) => {
        if (row.every(blank)) return;
        const source = sheet.label + " · fila " + (heading + index + 2);
        const rs = routes.filter(r => pair(r) === [row[a], row[d]].map(normPlace).join("|") &&
          (serv < 0 || blank(row[serv]) || norm(r.service) === norm(row[serv]) || norm(r.id) === norm(row[serv])));
        const time = parseTime(row[t]);
        if (!time || rs.length !== 1) { unknown(source, row); return; }
        const route = rs[0];
        if (days >= 0 && !blank(row[days]) && !oneOf(row[days], "todos los dias", "diario")) {
          blocked.add(route.id + "|" + time); issue(source, "El archivo indica una vigencia especial; cargala manualmente para no publicar un día incorrecto."); return;
        }
        const passes = {};
        if ((c >= 0 && !blank(row[c])) || (ph >= 0 && !blank(row[ph]))) {
          const stop = stopsOf(route).find(p => normPlace(p) === normPlace(row[c >= 0 ? c : d]));
          const timePass = noEntra(row[ph]) ? "no" : parseTime(row[ph]);
          if (!stop || !timePass) { blocked.add(route.id + "|" + time); issue(source, "La parada o su hora de paso no coinciden; no se importa esta fila."); return; }
          passes[stop] = timePass;
        }
        accept(route, time, passes, source);
      });
      continue;
    }
    let title = "", group = [];
    const finish = () => { section(group, title ? sheet.label + " · " + cap(title) : sheet.label); group = []; };
    for (const row of rows) {
      if (row.every(blank)) continue;
      if (directional(render(row[0])) && row.slice(1).every(blank)) { finish(); title = render(row[0]); continue; }
      if (row.slice(1).some(v => parseTime(v) || noEntra(v)) && !parseTime(row[0]) && !blank(row[0])) {
        group.push(row); continue;
      }
      if (row.some(v => parseTime(v)) || row.length === 1) unknown(sheet.label, row);
    }
    finish();
  }
  const candidates = [...entries.values()].map(e => {
    const route = routes.find(r => r.id === e.routeId);
    const changes = Object.fromEntries(Object.entries(e.passes).filter(([p, v]) => route?.passes?.[e.time]?.[p] !== v));
    if (blocked.has(e.key)) e.conflict = true;
    if (route && !bounds({ ...route.passes?.[e.time], ...e.passes }, e.time, route)) e.conflict = true;
    return { ...e, passes: changes, unchanged: e.recognized && Object.keys(changes).length === 0 };
  });
  return { candidates, warnings };
}

export function applyScheduleImport(routes, candidates, selected, { newDirect = false } = {}) {
  const changes = [];
  for (const e of candidates) {
    if (!selected.has(e.key) || e.conflict || e.retired || e.unchanged) continue;
    const route = routes.find(r => r.id === e.routeId);
    const wasExisting = !!route?.times?.includes(e.time);
    if (!route || !parseTime(e.time) || wasExisting !== e.recognized || (route.retired || []).includes(e.time) || e.baseline !== snapshot(route, e.time)) throw Error("Los horarios cambiaron mientras revisabas. Volvé a cargar el archivo.");
    const allowed = new Set(stopsOf(route));
    if (Object.keys(e.passes).some(p => !allowed.has(p))) throw Error("Cambió la lista de paradas. Volvé a cargar el archivo.");
    if (!bounds({ ...route.passes?.[e.time], ...e.passes }, e.time, route)) throw Error("Las horas de paso ya no son coherentes con el horario actual.");
    changes.push({ e, route, wasExisting });
  }
  // Primero se valida el lote completo, después se toca el borrador.
  for (const { e, route, wasExisting } of changes) {
    if (!wasExisting) {
      route.times = [...new Set([...(route.times || []), e.time])].sort();
      if (newDirect) route.direct = [...new Set([...(route.direct || []), e.time])].sort();
      else {
        route.hide = [...new Set([...(route.hide || []), e.time])].sort();
        route.retired = [...new Set([...(route.retired || []), e.time])].sort();
      }
    }
    if (Object.keys(e.passes).length) {
      route.passes = { ...route.passes, [e.time]: { ...route.passes?.[e.time], ...e.passes } };
    }
  }
  return changes.length;
}
