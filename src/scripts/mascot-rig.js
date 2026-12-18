// Rig 2D de la ilustración original: transformaciones inversas locales en el mismo plano.
// Coordenadas en el espacio de arte original de 1254 px. Fuera de una región no cambia un píxel.
const ART = 1254;
const smooth = (t) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };
const bump = (t, a, b, c, d) => smooth((t - a) / (b - a)) * smooth((d - t) / (d - c));

export function mascotPose(ms) {
  const t = ((ms % 8200) + 8200) % 8200;
  const thumb = bump(t, 480, 1180, 1680, 2480);
  const point = bump(t, 2760, 3370, 3600, 4310);
  return { thumb: thumb * (.91 + .09 * Math.sin(t / 100)), point, shoulder: (thumb - point) * .74, mouth: -1 };
}

export function createMascotRig(canvas, image, { size = 720 } = {}) {
  if (!canvas || !image.naturalWidth) return null;
  const ctx = canvas.getContext("2d", { alpha: true, willReadFrequently: false });
  if (!ctx) return null;
  canvas.width = canvas.height = size;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, size, size);
  const orig = ctx.getImageData(0, 0, size, size);
  const frame = ctx.createImageData(size, size);
  const pixels = orig.data;
  const out = frame.data;
  const u = size / ART;
  const sample = (at, x, y) => {
    x = Math.max(0, Math.min(size - 1.001, x));
    y = Math.max(0, Math.min(size - 1.001, y));
    const xx = x | 0, yy = y | 0, dx = x - xx, dy = y - yy;
    const a = (yy * size + xx) * 4, b = a + size * 4;
    for (let c = 0; c < 4; c++) {
      out[at + c] = (pixels[a + c] * (1 - dx) + pixels[a + 4 + c] * dx) * (1 - dy)
        + (pixels[b + c] * (1 - dx) + pixels[b + 4 + c] * dx) * dy;
    }
  };
  const regions = [
    // Forearm rotations articulated around individual shoulder/elbow anchors.
    { id: "left", l: 58, r: 526, t: 420, b: 897, px: 385, py: 688,
      weight: (x, y) => smooth((526 - x) / 188) * bump(y, 425, 530, 788, 894) },
    { id: "right", l: 805, r: 1253, t: 413, b: 880, px: 939, py: 723,
      weight: (x, y) => smooth((x - 803) / 205) * smooth((1253 - x) / 67) * bump(y, 413, 485, 797, 878) },
    // Torso response does not reach the cap or planted shoe bottoms.
    { id: "torso", l: 442, r: 809, t: 749, b: 976,
      weight: (x, y) => bump(x, 442, 534, 695, 809) * bump(y, 749, 795, 874, 976) },
    { id: "mouth", l: 482, r: 746, t: 545, b: 741,
      weight: (x, y) => bump(x, 482, 515, 678, 746) * Math.sin((y - 545) * Math.PI / 196) },
  ];
  // Sparse data: only pixels touched by a given local rig are computed at playback.
  for (const q of regions) {
    const pool = [];
    for (let y = Math.ceil(q.t * u); y < Math.floor(q.b * u); y++) {
      for (let x = Math.ceil(q.l * u); x < Math.floor(q.r * u); x++) {
        const w = q.weight(x / u, y / u);
        if (w > .006) pool.push(x, y, w);
      }
    }
    q.data = new Float32Array(pool);
  }
  let signature = "";
  return function paint(pose) {
    const thumb = Math.round((pose.thumb || 0) * 24) / 24;
    const point = Math.round((pose.point || 0) * 24) / 24;
    const shoulder = Math.round((pose.shoulder || 0) * 18) / 18;
    const mouth = pose.mouth < 0 || pose.mouth === undefined ? -1 : Math.round(pose.mouth * 12) / 12;
    const key = [thumb, point, shoulder, mouth].join(":");
    if (signature === key) return;
    out.set(pixels);
    for (const q of regions) {
      const val = q.id === "right" ? thumb : q.id === "left" ? point : q.id === "torso" ? shoulder : 0;
      if (!val && (q.id !== "mouth" || mouth < 0 || mouth >= 1)) continue;
      const n = q.data;
      const theta = q.id === "right" ? -val * .28 : val * .14;
      const stretch = q.id === "right" ? 1 + .025 * val : 1 + .12 * val;
      const offx = q.id === "right" ? 5 * val * u : 25 * val * u;
      const offy = q.id === "right" ? -34 * val * u : -19 * val * u;
      const ct = Math.cos(theta), sn = Math.sin(theta), px = (q.px || 0) * u, py = (q.py || 0) * u;
      for (let i = 0; i < n.length; i += 3) {
        const x = n[i], y = n[i + 1], w = n[i + 2];
        let sx = x, sy = y;
        if (q.id === "torso") { sx -= val * w * 9 * u; sy += val * w * 13 * u; }
        else if (q.id === "mouth") { sy += 30 * u * (1 - mouth) * w; }
        else {
          const dx = (x - px - offx) / stretch, dy = (y - py - offy) / stretch;
          sx += (px + ct * dx + sn * dy - x) * w;
          sy += (py - sn * dx + ct * dy - y) * w;
        }
        sample((y * size + x) * 4, sx, sy);
      }
    }
    ctx.putImageData(frame, 0, 0);
    canvas.dataset.pose = key;
    signature = key;
  };
}
