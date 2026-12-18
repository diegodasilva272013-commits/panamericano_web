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
const face = $("#mascot-face");
const art = $("#mascot-source");
const ctx = face.getContext("2d");
const dockFace = $("#mascot-idle-face");
const dockArt = $("#voice-mascot img");
const dockCtx = dockFace?.getContext("2d");
const bubble = $("#mascot-bubble");
const bubbleCopy = bubble?.querySelector("span");
const dockLines = ["¿Precisás algo?", "¿Querés saber algún horario?", "Te ayudo a reservar.", "Tocame para hablar."];
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
let trigger = null;
const mascotButton = $("#voice-mascot");
let dockStart = 0, dockLastFrame = 0, callLastPose = -1, dockLastPose = -1;
let sprite = null, callPatch = null, dockPatch = null;
const mouth = { x: 188, y: 218, w: 122, h: 108 };
const deformation = new Float32Array(mouth.w * mouth.h);

function initRig() {
  // Un único dibujo. Se deforma la zona de la mandíbula sin tocar la gorra.
  const size = face.width;
  const src = document.createElement("canvas"); src.width = src.height = size;
  const sourceCtx = src.getContext("2d", { willReadFrequently: true });
  if (!sourceCtx || !ctx || !dockCtx) return;
  sourceCtx.drawImage(art, 0, 0, size, size);
  sprite = sourceCtx.getImageData(0, 0, size, size);
  callPatch = ctx.createImageData(mouth.w, mouth.h);
  dockPatch = dockCtx.createImageData(mouth.w, mouth.h);
  for (let y = 0; y < mouth.h; y++) for (let x = 0; x < mouth.w; x++) {
    deformation[y * mouth.w + x] = Math.sin(x / mouth.w * Math.PI) ** 1.4 * Math.sin(y / mouth.h * Math.PI) * .58 * (mouth.y + y - 226);
  }
  ctx.putImageData(sprite, 0, 0);
  dockCtx.putImageData(sprite, 0, 0);
  face.hidden = false;
  art.hidden = true;
  dockFace.hidden = false;
  dockArt.hidden = true;
  paintPose(.24);
  paintDockPose(.24);
}

function deformMouth(context, patch, opened) {
  for (let y = 0; y < mouth.h; y++) for (let x = 0; x < mouth.w; x++) {
    const dest = (y * mouth.w + x) * 4;
    const sy = Math.max(mouth.y, Math.min(mouth.y + mouth.h - 1, mouth.y + y + deformation[dest / 4] * (1 - opened)));
    const row = Math.floor(sy), frac = sy - row;
    const a = (row * sprite.width + mouth.x + x) * 4, b = a + sprite.width * 4;
    for (let c = 0; c < 4; c++) patch.data[dest + c] = sprite.data[a + c] + (sprite.data[b + c] - sprite.data[a + c]) * frac;
  }
  context.putImageData(patch, mouth.x, mouth.y);
}
function paintPose(value) {
  if (!sprite || Math.abs(value - callLastPose) < .012) return;
  deformMouth(ctx, callPatch, value); callLastPose = value;
}
function paintDockPose(value) {
  if (!sprite || Math.abs(value - dockLastPose) < .018) return;
  deformMouth(dockCtx, dockPatch, value); dockLastPose = value;
}
function drawDock(now) {
  requestAnimationFrame(drawDock);
  if (document.hidden || now - dockLastFrame < 29) return;
  dockLastFrame = now;
  const elapsed = Math.max(0, now - dockStart);
  const slot = Math.floor(elapsed / 6100) % dockLines.length;
  const within = elapsed % 6100;
  const open = root.classList.contains("is-open");
  const reduced = reducedMotion.matches;
  const show = !open && (reduced || within < 4400);
  const mime = show && !reduced && within < 2100;
  if (bubble && bubbleCopy) {
    bubble.classList.toggle("is-speaking", show);
    const copy = dockLines[reduced ? 0 : slot];
    if (bubbleCopy.textContent !== copy) bubbleCopy.textContent = copy;
  }
  mascotButton?.classList.toggle("is-miming", mime);
  // Movimientos continuos, con aceleración suave y una pausa al terminar la frase.
  const envelope = Math.max(0, Math.min(1, within / 172, (2060 - within) / 290));
  const a = .53 + .26 * Math.sin(within / 87) + .18 * Math.sin(within / 43 + .5);
  paintDockPose(mime ? .24 + Math.max(0, a) * envelope * .75 : .24);
}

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

/* Mandíbula ligada al volumen de SALIDA real y solo durante speaking.
   Es una visualización de voz, no una sincronización fonética. */
function draw() {
  raf = requestAnimationFrame(draw);
  const accessible = reducedMotion.matches;
  let target = 0;
  const speaking = phase === "live" && mode === "speaking";
  if (speaking && convo && !accessible) {
    try { target = Math.max(0, Math.min(1, Number(convo.getOutputVolume()) || 0)); } catch {}
  }
  lvl = accessible || !speaking ? 0 : lvl + (target - lvl) * (target > lvl ? .38 : .24);
  paintPose(!accessible && speaking ? Math.min(1, .24 + Math.sqrt(lvl) * 1.05) : .24);
  orb.style.setProperty("--mascot-shift", `${-Math.min(4, lvl * 16)}px`);
  orb.style.setProperty("--mascot-tilt", `${lvl > .012 ? Math.sin(performance.now() / 132) * Math.min(1.5, lvl * 10) : 0}deg`);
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
  sdk().catch(() => {}); // precarga mientras se muestra el panel
  root.classList.add("is-open"); root.setAttribute("aria-hidden", "false");
  cancelAnimationFrame(raf); draw();
  requestAnimationFrame(() => { if (root.classList.contains("is-open")) mainBtn.focus({ preventScroll: true }); });
}
export function closeCall() {
  endCall();
  root.classList.remove("is-open"); root.setAttribute("aria-hidden", "true");
  cancelAnimationFrame(raf);
  const origin = trigger; trigger = null;
  if (origin?.isConnected) origin.focus({ preventScroll: true });
}

export function initVoice() {
  dockStart = performance.now();
  drawDock(dockStart);
  if (art.complete && art.naturalWidth) initRig();
  else art.addEventListener("load", initRig, { once: true });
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
