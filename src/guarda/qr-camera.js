// Lee QR localmente, sin enviar imágenes ni abrir enlaces. BarcodeDetector es opcional.
import jsQR from "jsqr";

export function decodeQrPixels(image) {
  return jsQR(image.data, image.width, image.height, { inversionAttempts: "attemptBoth" })?.data || null;
}

export function createQrCamera({ video, canvas, onValue, onState, onError,
  media = globalThis.navigator?.mediaDevices, Detector = globalThis.BarcodeDetector,
  active = () => true, later = globalThis.setTimeout, cancel = globalThis.clearTimeout }) {
  let run = null;
  const available = !!media?.getUserMedia;
  const owns = (r) => run === r && active();
  const release = (stream) => stream?.getTracks().forEach((track) => track.stop());
  function stop() {
    const r = run;
    if (!r) return;
    run = null;
    if (r.timer != null) cancel(r.timer);
    release(r.stream);
    video.pause();
    video.srcObject = null;
    video.hidden = true;
    canvas.width = canvas.height = 0;
    onState("idle");
  }
  async function start() {
    if (!available || run || !active()) return;
    const r = { stream: null, timer: null };
    run = r;
    onState("opening");
    try {
      const stream = await media.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } } });
      if (!owns(r)) { release(stream); if (run === r) stop(); return; }
      r.stream = stream;
      video.srcObject = stream;
      video.hidden = false;
      await video.play();
      if (!owns(r)) { if (run === r) stop(); return; }
      let detector;
      try { if (Detector) detector = new Detector({ formats: ["qr_code"] }); } catch { /* usa jsQR */ }
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx && !detector) throw new Error("No hay lector QR");
      onState("scanning");
      async function frame() {
        if (!owns(r)) { if (run === r) stop(); return; }
        let value = null;
        try {
          if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
            if (detector) {
              try { value = (await detector.detect(video))[0]?.rawValue || null; }
              catch { detector = null; }
            }
            if (!owns(r)) { if (run === r) stop(); return; }
            if (!value && ctx) {
              const scale = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
              const w = Math.max(1, Math.round(video.videoWidth * scale)), h = Math.max(1, Math.round(video.videoHeight * scale));
              if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
              ctx.drawImage(video, 0, 0, w, h);
              value = decodeQrPixels(ctx.getImageData(0, 0, w, h));
            }
          }
        } catch { /* intenta el siguiente cuadro */ }
        if (!owns(r)) { if (run === r) stop(); return; }
        if (value) { stop(); onValue(value); return; }
        r.timer = later(frame, 150);
      }
      void frame();
    } catch {
      if (run === r) { stop(); if (active()) onError(); }
    }
  }
  return { available, start, stop, get running() { return run !== null; } };
}
