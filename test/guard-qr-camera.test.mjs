import test from "node:test";
import assert from "node:assert/strict";
import qrcode from "qrcode-generator";
import { createQrCamera, decodeQrPixels } from "../src/guarda/qr-camera.js";

const value = "https://panamericanoweb.vercel.app/verificar?c=PB-PRUEBA-QR-SINTETICO";
function pixels() {
  const qr = qrcode(0, "M"); qr.addData(value); qr.make();
  const scale = 5, padding = 4, width = (qr.getModuleCount() + 2 * padding) * scale;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let y = 0; y < qr.getModuleCount(); y++) for (let x = 0; x < qr.getModuleCount(); x++) {
    if (!qr.isDark(y, x)) continue;
    for (let j = 0; j < scale; j++) for (let i = 0; i < scale; i++) {
      const k = (((y + padding) * scale + j) * width + (x + padding) * scale + i) * 4;
      data[k] = data[k + 1] = data[k + 2] = 0;
    }
  }
  return { data, width, height: width };
}
const tick = () => new Promise((done) => setImmediate(done));
function fixtures(overrides = {}) {
  let released = 0, errors = 0, active = true, requests = 0, frame = null, cameraArgs;
  const states = [], values = [], image = pixels(), stream = { getTracks: () => [{ stop: () => released++ }] };
  const video = { readyState: 2, videoWidth: image.width, videoHeight: image.height, hidden: true, srcObject: null, play: async () => {}, pause: () => {} };
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: () => {}, getImageData: () => image }) };
  const media = { getUserMedia: async (args) => { requests++; cameraArgs = args; return stream; } };
  const scanner = createQrCamera({ video, canvas, media, Detector: null, onValue: (v) => values.push(v), onState: (s) => states.push(s), onError: () => errors++,
    active: () => active, later: (callback) => { frame = callback; return 1; }, cancel: () => { frame = null; }, ...overrides });
  return { scanner, stream, video, canvas, states, values, setInactive: () => { active = false; },
    get released() { return released; }, get errors() { return errors; }, get requests() { return requests; }, get frame() { return frame; }, get cameraArgs() { return cameraArgs; } };
}
test("QR verdadero generado y decodificado localmente, incluso sin BarcodeDetector", async () => {
  assert.equal(decodeQrPixels(pixels()), value);
  const f = fixtures(); await f.scanner.start();
  assert.deepEqual(f.values, [value]); assert.deepEqual(f.states, ["opening", "scanning", "idle"]);
  assert.equal(f.released, 1); assert.equal(f.video.srcObject, null); assert.equal(f.video.hidden, true); assert.equal(f.canvas.width, 0);
  assert.equal(f.cameraArgs.audio, false); assert.equal(f.cameraArgs.video.facingMode.ideal, "environment");
});
test("Detector nativo puede fallar y el mismo QR se lee con jsQR", async () => {
  const f = fixtures({ Detector: class { async detect() { throw Error("unsupported"); } } });
  await f.scanner.start(); await tick();
  assert.deepEqual(f.values, [value]); assert.equal(f.released, 1); assert.equal(f.errors, 0);
});
test("Lectura nativa también detiene cámara y entrega un solo valor", async () => {
  const f = fixtures({ Detector: class { async detect() { return [{ rawValue: value }]; } } });
  await f.scanner.start(); await tick();
  assert.deepEqual(f.values, [value]); assert.equal(f.released, 1); assert.equal(f.frame, null);
});
test("Permiso pendiente: cancelar y doble toque no dejan cámara abierta", async () => {
  let resolve, calls = 0;
  const f = fixtures({ media: { getUserMedia: () => { calls++; return new Promise((r) => { resolve = r; }); } } });
  const promise = f.scanner.start(); await f.scanner.start(); assert.equal(calls, 1);
  f.scanner.stop(); resolve(f.stream); await promise;
  assert.equal(f.released, 1); assert.equal(f.video.hidden, true); assert.deepEqual(f.values, []); assert.equal(f.scanner.running, false);
});
test("Cambio de viaje/pestaña mientras detecta no procesa el código", async () => {
  let resolve;
  const f = fixtures({ Detector: class { detect() { return new Promise((r) => { resolve = r; }); } } });
  await f.scanner.start(); f.setInactive(); f.scanner.stop(); resolve([{ rawValue: value }]); await tick();
  assert.deepEqual(f.values, []); assert.equal(f.released, 1); assert.equal(f.video.srcObject, null);
});
test("Permiso denegado y fallo al reproducir liberan recursos y dejan ingreso manual", async () => {
  const denied = fixtures({ media: { getUserMedia: async () => { throw Error("denied"); } } });
  await denied.scanner.start(); assert.equal(denied.errors, 1); assert.equal(denied.scanner.running, false);
  const f = fixtures(); f.video.play = async () => { throw Error("play"); }; await f.scanner.start();
  assert.equal(f.errors, 1); assert.equal(f.released, 1); assert.equal(f.scanner.running, false);
});
test("Sin cámara no intenta iniciar; si solo no hay QR permite cerrar", async () => {
  const missing = fixtures({ media: {} }); await missing.scanner.start(); assert.equal(missing.scanner.available, false);
  const f = fixtures(); f.video.readyState = 0; await f.scanner.start(); assert.ok(f.frame);
  f.scanner.stop(); assert.equal(f.frame, null); assert.equal(f.released, 1); assert.deepEqual(f.values, []);
});
