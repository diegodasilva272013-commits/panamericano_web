import { AGENT_ID } from "./data.js";

// La libreria de la llamada pesa bastante: se baja recien al abrir el panel de llamada, no al cargar la pagina.
let sdkPromise;
const sdk = () => (sdkPromise ||= import("@elevenlabs/client").then((m) => m.Conversation));

const $ = (s) => document.querySelector(s);
const root = $("#call");
const statusEl = $("#call-status");
const hintEl = $("#call-hint");
const mainBtn = $("#call-main");
const muteBtn = $("#call-mute");
const orb = $("#orb");
const canvas = $("#orb-canvas");
const mascot = $("#voice-mascot");
const dock = $("#dock");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
let trigger = null;
let minimized = false;
let overBooking = false;

function visibility() {
  const blocked = dock.classList.contains("is-away") || dock.classList.contains("is-hidden") ||
    root.classList.contains("is-open") || $("#wa")?.classList.contains("is-open") ||
    document.querySelector("dialog[open], .modal.is-open, [role=dialog][aria-hidden=false]");
  mascot.hidden = Boolean(minimized || overBooking || blocked);
}

function initMascot() {
  const side = $("[data-mascot-side]");
  side.addEventListener("click", () => {
    const left = mascot.classList.toggle("is-left");
    side.setAttribute("aria-label", left ? "Mover el asistente a la derecha" : "Mover el asistente a la izquierda");
  });
  $("[data-mascot-hide]").addEventListener("click", () => {
    minimized = true;
    visibility();
    dock.querySelector("[data-open-call]")?.focus();
  });
  // El acceso «Llamar» del dock sigue disponible y restaura la mascota al cerrar.
  if ("IntersectionObserver" in window && $("#book")) {
    new IntersectionObserver(([entry]) => { overBooking = entry.isIntersecting; visibility(); },
      { rootMargin: "-14% 0px -16% 0px" }).observe($("#book"));
  }
  const watcher = new MutationObserver(visibility);
  for (const el of [dock, root, $("#wa")].filter(Boolean)) watcher.observe(el, { attributes: true, attributeFilter: ["class"] });
  visibility();
}
const ctx = canvas.getContext("2d");

let convo = null;
let phase = "idle"; // idle | ringing | live
let mode = "listening";
let muted = false;
let t0 = 0, tick = 0, raf = 0, lvl = 0;
let audio = null, ringTimer = 0, attemptId = 0;

// El primer mensaje del agente usa {{saludo}}: si no se manda, ElevenLabs corta la llamada apenas conecta.
const saludo = () => {
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "America/Argentina/Jujuy", hour: "2-digit", hour12: false }).format(new Date()));
  return h >= 6 && h < 13 ? "buen día" : h >= 13 && h < 20 ? "buenas tardes" : "buenas noches";
};

const setLabel = (btn, txt) => (btn.querySelector(".ctl__txt").textContent = txt);
const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

/* tono de llamada sintetizado (sin archivos) */
function ringOnce() {
  if (!audio) return;
  const now = audio.currentTime;
  [0, 0.55].forEach((off) => {
    [440, 480].forEach((f) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0, now + off);
      g.gain.linearRampToValueAtTime(0.05, now + off + 0.03);
      g.gain.setValueAtTime(0.05, now + off + 0.38);
      g.gain.linearRampToValueAtTime(0, now + off + 0.42);
      o.connect(g).connect(audio.destination);
      o.start(now + off); o.stop(now + off + 0.45);
    });
  });
}
function startRing() {
  try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch { return; }
  ringOnce(); ringTimer = setInterval(ringOnce, 2200);
}
const stopRing = () => clearInterval(ringTimer);

/* orbe reactivo */
function draw() {
  raf = requestAnimationFrame(draw);
  const w = canvas.width, c = w / 2, time = performance.now() / 1000;
  let target = 0;
  const speaking = phase === "live" && mode === "speaking";
  if (speaking && convo && !reducedMotion.matches) {
    try { target = Math.max(0, Math.min(1, Number(convo.getOutputVolume()) || 0)); } catch {}
  }
  if (reducedMotion.matches || !speaking) lvl = 0;
  else lvl += (target - lvl) * 0.22;
  orb.style.setProperty("--mascot-shift", `${-Math.min(7, lvl * 24)}px`);
  orb.style.setProperty("--mascot-tilt", `${lvl > .012 ? Math.sin(time * 14) * Math.min(2.5, lvl * 18) : 0}deg`);

  ctx.clearRect(0, 0, w, w);
  if (reducedMotion.matches || lvl < .012) return;
  const N = 96, base = w * 0.2;
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2;
    const wob = 0.5 + 0.5 * Math.sin(a * 5 + time * 2.4) * Math.cos(a * 3 - time * 1.7);
    const len = w * (0.02 + lvl * 0.16 * (0.35 + wob));
    const r1 = base + w * 0.06, r2 = r1 + len;
    ctx.strokeStyle = `rgba(244,180,0,${0.35 + 0.65 * Math.min(1, lvl * 3) * (0.5 + wob / 2)})`;
    ctx.lineWidth = 3.2; ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(c + Math.cos(a) * r1, c + Math.sin(a) * r1);
    ctx.lineTo(c + Math.cos(a) * r2, c + Math.sin(a) * r2);
    ctx.stroke();
  }

}

function setPhase(p) {
  phase = p;
  if (p !== "live") mode = "listening";
  root.classList.toggle("is-ringing", p === "ringing");
  root.classList.toggle("is-live", p === "live");
  muteBtn.disabled = p !== "live";
  setLabel(mainBtn, p === "idle" ? "Llamar" : p === "ringing" ? "Cancelar" : "Colgar");
}

async function startCall() {
  const attempt = ++attemptId;
  setPhase("ringing");
  statusEl.textContent = "Llamando…";
  hintEl.textContent = "Conectando con el asistente de Panamericano.";
  startRing();

  try { const permissionStream = await navigator.mediaDevices.getUserMedia({ audio: true }); permissionStream.getTracks().forEach((track) => track.stop()); }
  catch {
    if (attempt !== attemptId) return;
    stopRing(); setPhase("idle");
    statusEl.textContent = "Sin acceso al micrófono";
    hintEl.textContent = "Habilitá el micrófono en tu navegador o escribinos por WhatsApp.";
    return;
  }

  await new Promise((r) => setTimeout(r, 1700));
  if (attempt !== attemptId || phase !== "ringing") return;
  const callbacks = {
    onConnect: () => {
      if (attempt !== attemptId) return;
      stopRing(); setPhase("live");
      t0 = Date.now(); muted = false; muteBtn.setAttribute("aria-pressed", "false"); setLabel(muteBtn, "Silenciar");
      hintEl.textContent = "Hablá con naturalidad: consultá horarios, destinos o reservas.";
      tick = setInterval(() => { if (mode !== "speaking") statusEl.textContent = `En llamada · ${fmt(Math.round((Date.now() - t0) / 1000))}`; }, 500);
    },
    onModeChange: ({ mode: m }) => {
      if (attempt !== attemptId) return;
      mode = m;
      statusEl.textContent = m === "speaking" ? "Hablando…" : `En llamada · ${fmt(Math.round((Date.now() - t0) / 1000))}`;
    },
    onDisconnect: () => { if (attempt === attemptId) endCall(true); },
    onError: () => { if (attempt === attemptId) hintEl.textContent = "Se cortó la conexión. Probá de nuevo o escribinos por WhatsApp."; },
  };
  const tryConnect = (connectionType) => {
    let timer;
    const timeout = new Promise((_, rej) => (timer = setTimeout(() => rej(new Error("timeout")), 12000)));
    const session = sdk().then((Conversation) => Conversation.startSession({ agentId: AGENT_ID, connectionType, dynamicVariables: { saludo: saludo() }, ...callbacks }));
    // si la sesión llega tarde (después del timeout), se descarta
    session.then((c) => { if (attempt !== attemptId || phase === "idle") c.endSession().catch(() => {}); }).catch(() => {});
    return Promise.race([session, timeout]).finally(() => clearTimeout(timer));
  };

  try {
    try { convo = await tryConnect("webrtc"); }
    catch { if (attempt !== attemptId || phase !== "ringing") return; convo = await tryConnect("websocket"); }
  } catch (e) {
    if (attempt !== attemptId) return;
    stopRing(); setPhase("idle"); convo = null;
    statusEl.textContent = "No se pudo conectar";
    hintEl.textContent = "Probá de nuevo en unos segundos o escribinos por WhatsApp.";
  }
}

async function endCall(remote = false) {
  attemptId++; stopRing(); clearInterval(tick);
  const c = convo; convo = null;
  if (c) { try { await c.endSession(); } catch {} }
  if (phase !== "idle") {
    const was = phase;
    setPhase("idle");
    statusEl.textContent = was === "live" ? "Llamada finalizada" : "Llamada cancelada";
    hintEl.textContent = remote ? "Gracias por comunicarte con Panamericano." : "Cuando quieras, volvé a llamar.";
  }
}

export function openCall(origin = document.activeElement) {
  if (root.classList.contains("is-open")) return;
  trigger = origin;
  if (dock.contains(origin)) minimized = false;
  sdk().catch(() => {}); // precarga mientras se muestra el panel
  root.classList.add("is-open"); root.setAttribute("aria-hidden", "false");
  document.getElementById("dock").classList.add("is-hidden");
  cancelAnimationFrame(raf); draw();
  visibility();
  requestAnimationFrame(() => { if (root.classList.contains("is-open")) mainBtn.focus({ preventScroll: true }); });
}
export function closeCall() {
  endCall();
  root.classList.remove("is-open"); root.setAttribute("aria-hidden", "true");
  document.getElementById("dock").classList.remove("is-hidden");
  cancelAnimationFrame(raf);
  visibility();
  const origin = trigger; trigger = null;
  if (!$("#wa")?.classList.contains("is-open") && origin?.isConnected) (origin.closest("[hidden]") ? dock.querySelector("[data-open-call]") : origin)?.focus({ preventScroll: true });
}

export function initVoice() {
  initMascot();
  mainBtn.addEventListener("click", () => (phase === "idle" ? startCall() : endCall()));
  muteBtn.addEventListener("click", () => {
    muted = !muted;
    try { convo?.setMicMuted(muted); } catch {}
    muteBtn.setAttribute("aria-pressed", String(muted));
    setLabel(muteBtn, muted ? "Activar" : "Silenciar");
  });
  document.addEventListener("click", (e) => {
    const origin = e.target.closest("[data-open-call]");
    if (origin) openCall(origin);
    if (e.target.closest("[data-close-call]")) closeCall();
  });
  document.addEventListener("keydown", (e) => {
    if (!root.classList.contains("is-open")) return;
    if (e.key === "Escape") { closeCall(); return; }
    if (e.key !== "Tab") return;
    const controls = [...root.querySelectorAll("button:not(:disabled)")];
    const index = controls.indexOf(document.activeElement);
    if (index === -1 || (e.shiftKey ? index === 0 : index === controls.length - 1)) {
      e.preventDefault();
      (e.shiftKey ? controls.at(-1) : controls[0])?.focus();
    }
  });
  window.addEventListener("pagehide", () => { try { convo?.endSession(); } catch {} });
}
