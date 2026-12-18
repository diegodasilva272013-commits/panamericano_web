import { AGENT_ID } from "./data.js";
import { createMascotRig, mascotPose } from "./mascot-rig.js";
import { createMascotPuppet, greetingPose } from "./mascot-puppet.js";

// La libreria de la llamada pesa bastante: se baja recien al abrir el panel de llamada, no al cargar la pagina.
let sdkPromise;
const sdk = () => (sdkPromise ||= import("@elevenlabs/client").then((m) => m.Conversation));

const $ = (s) => document.querySelector(s);
const root = $("#call");
const statusEl = $("#call-status");
const hintEl = $("#call-hint");
const mainBtn = $("#call-main");
const muteBtn = $("#call-mute");
const face = $("#mascot-face");
const art = $("#mascot-source");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
let trigger = null;
let callRig;
let lastFace = 0, speakingAt = 0;
let alignment = [], alignmentEnd = 0, alignedSpeak = false;
const lipFor = (letter) => {
  if (!letter.trim() || /[,.!?¡¿]/.test(letter)) return .22;
  if (/[bmp]/i.test(letter)) return .18;
  if (/[aoáó]/i.test(letter)) return 1;
  if (/[eéií]/i.test(letter)) return .68;
  if (/[uú]/i.test(letter)) return .54;
  return .43;
};

let loadingPuppet = false;
async function initRig() {
  if (callRig || loadingPuppet || !art?.naturalWidth) return;
  loadingPuppet = true;
  const sheet = new Image();
  sheet.src = "/panamericano-piezas.png";
  try { await sheet.decode(); } catch {}
  try { callRig = createMascotPuppet(face, art, sheet); callRig?.(); } catch {}
  loadingPuppet = false;
  if (callRig) {
    face.hidden = false;
    art.hidden = true;
  }
}

function initLauncherRig() {
  const launcher = $("#voice-mascot");
  if (!launcher) return;
  const bubble = launcher.querySelector(".mascot-bubble");
  const messages = ["¿Precisás una mano?", "¿Querés saber un horario?", "Te ayudo con tu reserva."];
  let currentLine = 0;
  const image = launcher.querySelector("img");
  const canvas = launcher.querySelector("canvas");
  const setup = () => {
    let paint;
    try { paint = createMascotRig(canvas, image, { size: 384 }); } catch {}
    if (!paint) return;
    canvas.hidden = false;
    image.hidden = true;
    let lastTime = 0;
    const started = performance.now();
    function idle(now) {
      requestAnimationFrame(idle);
      if (document.hidden || root.classList.contains("is-open") || now - lastTime < 40) return;
      lastTime = now;
      if (reducedMotion.matches) {
        bubble.classList.remove("is-paused");
        bubble.textContent = messages[0];
        currentLine = 0;
        paint({ mouth: -1 });
        return;
      }
      const elapsed = now - started;
      const cycle = elapsed % 8200;
      const phrase = Math.floor(elapsed / 8200) % messages.length;
      const showing = cycle < 7410;
      bubble.classList.toggle("is-paused", !showing);
      if (phrase !== currentLine) {
        currentLine = phrase;
        bubble.textContent = messages[phrase];
      }
      const pose = mascotPose(elapsed);
      if (cycle > 160 && cycle < 5950) {
        pose.mouth = .13 + .45 * Math.abs(Math.sin(cycle / 94)) * (.6 + .4 * Math.sin(cycle / 211) ** 2);
      }
      paint(pose);
    }
    requestAnimationFrame(idle);
  };
  if (image.complete && image.naturalWidth) setup();
  else image.addEventListener("load", setup, { once: true });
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

/* Mandíbula ligada al volumen de salida; no se infieren fonemas. */
function draw(now = performance.now()) {
  raf = requestAnimationFrame(draw);
  if (now - lastFace < 35) return;
  lastFace = now;
  if (!callRig) return;
  const accessible = reducedMotion.matches;
  const speaking = phase === "live" && mode === "speaking";
  let target = 0;
  if (speaking && convo && !accessible) {
    try { target = Math.max(0, Math.min(1, Number(convo.getOutputVolume()) || 0)); } catch {}
  }
  lvl = accessible || !speaking ? 0 : lvl + (target - lvl) * (target > lvl ? .38 : .24);
  if (accessible || !speaking) { callRig(); return; }
  const t = now - speakingAt;
  const voice = Math.min(1, Math.sqrt(lvl) * 2.8);
  const beat = .48 + .52 * Math.sin(t/43) ** 2;
  const at = Math.max(0, t - 35);
  while(alignment.length > 2 && alignment[1].at < at - 20) alignment.shift();
  const current = alignment[0], next = alignment[1];
  let mouth;
  if (current && at > current.at - 36 && at < current.end + 44) {
    const i = next ? Math.max(0, Math.min(1, (at - next.at + 42) / 65)) : 0;
    mouth = current.open + i * ((next?.open ?? current.open) - current.open);
  }
  callRig(greetingPose(t, voice * beat, mouth));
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
  alignment = []; alignmentEnd = 0; alignedSpeak = false;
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
      if (m === "speaking" && mode !== m) speakingAt = performance.now();
      if (m !== "speaking") { alignment = []; alignmentEnd = 0; alignedSpeak = false; }
      mode = m;
      statusEl.textContent = m === "speaking" ? "Hablando…" : `En llamada · ${fmt(Math.round((Date.now() - t0) / 1000))}`;
    },
    onAudioAlignment: (event) => {
      if (attempt !== attemptId || !event?.chars?.length) return;
      const ch = event.chars, times = event.char_start_times_ms, durations = event.char_durations_ms;
      if (!times?.length || !durations?.length) return;
      const first = Number(times[0]) || 0;
      const offset = !alignedSpeak ? 0 : first >= alignmentEnd - 65 ? 0 : alignmentEnd - first;
      alignedSpeak = true;
      for (let i=0;i<Math.min(ch.length,times.length,durations.length);i++) {
        const at = offset + Number(times[i]);
        const end = at + Math.max(24, Number(durations[i]) || 0);
        if (!Number.isFinite(at) || at > 180000) continue;
        alignment.push({at,end,open:lipFor(ch[i])}); alignmentEnd=Math.max(alignmentEnd,end);
      }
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
  if (art.complete) initRig();
  else art.addEventListener("load", initRig, { once: true });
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
  initLauncherRig();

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
