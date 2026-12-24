// Verificación pública de un boleto (lo abre el QR impreso). La base confirma que el código existe, que su firma
// coincide con los datos del boleto y que no fue anulado. Solo muestra iniciales y los últimos números del DNI.
import { placeLabel as short } from "../scripts/place-label.js";
import { loadContent } from "../scripts/content.js";
import { SUPABASE } from "../scripts/config.js";

const $ = (s) => document.querySelector(s);
const input = $("#c"), out = $("#out");
const labelsReady = loadContent(1200);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fDate = (iso) => new Intl.DateTimeFormat("es-AR", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(String(iso).slice(0, 10) + "T12:00:00Z"));
const REASON = { no_existe: "Este código no corresponde a ningún boleto emitido.", firma: "Los datos de este boleto no coinciden con los registrados: puede estar adulterado.", anulado: "Este boleto fue anulado.", formato: "Revisá el código: son 12 letras y números (ABCD-EFGH-JKMN)." };

async function check(code) {
  const c = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const pretty = c.length === 12 ? `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}` : code.toUpperCase();
  input.value = pretty;
  out.className = "vt-out is-wait"; out.innerHTML = "<p>Verificando…</p>";
  let r;
  try {
    const res = await fetch(`${SUPABASE.url}/rest/v1/rpc/ticket_verify`, { method: "POST", headers: { apikey: SUPABASE.anonKey, Authorization: `Bearer ${SUPABASE.anonKey}`, "Content-Type": "application/json" }, body: JSON.stringify({ p_code: pretty }) });
    if (!res.ok) throw new Error(String(res.status));
    r = await res.json();
  } catch { out.className = "vt-out is-bad"; out.innerHTML = "<h2>No se pudo verificar</h2><p>Revisá la conexión y probá de nuevo.</p>"; return; }
  await labelsReady;
  if (!r.valid) { out.className = "vt-out is-bad"; out.innerHTML = `<h2>Boleto no válido</h2><p>${esc(REASON[r.reason] || "No se pudo confirmar este boleto.")}</p>${r.reason === "anulado" ? `<p class="vt-meta">${esc(short(r.from))} → ${esc(short(r.to))} · asiento ${esc(r.seat)}</p>` : ""}`; return; }
  out.className = "vt-out is-ok";
  out.innerHTML = `<h2>Boleto válido</h2>
    <p class="vt-route">${esc(short(r.from))} → ${esc(short(r.to))}</p>
    <dl class="vt-grid"><div><dt>Fecha</dt><dd>${esc(fDate(r.date))}</dd></div><div><dt>Sale</dt><dd>${esc(r.time)} h</dd></div>
    <div><dt>Asiento</dt><dd class="vt-seat">${esc(r.seat)}</dd></div><div><dt>Pasajero</dt><dd>${esc(r.initials || "Sin nombre")}${r.doc ? " · DNI " + esc(r.doc) : ""}</dd></div></dl>
    <p class="vt-meta">Emitido en ${esc(r.boleteria)}</p><p class="vt-meta">Verificación pública: datos personales protegidos. <a href="/guarda">Acceso chofer o guarda</a> para controlar pasajeros con su usuario.</p>`;
}

$("#f").addEventListener("submit", (e) => { e.preventDefault(); if (input.value.trim()) check(input.value.trim()); });
const q = new URLSearchParams(location.search).get("c");
if (q) check(q); else input.focus();

