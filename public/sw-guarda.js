// A bordo (guarda): la app abre aunque no haya señal. La pantalla y sus archivos se guardan al usarlos;
// los datos (asientos, pasajeros, ventas) los maneja la app y nunca pasan por acá.
const CACHE = "guarda-v1";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("guarda-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== location.origin) return;
  const shell = (r.mode === "navigate" && u.pathname.startsWith("/guarda")) || /^\/(assets|fonts|img)\//.test(u.pathname) || /\.(png|webmanifest)$/.test(u.pathname);
  if (!shell) return;
  e.respondWith(fetch(r).then((res) => { if (res.ok) { const c = res.clone(); caches.open(CACHE).then((k) => k.put(r, c)); } return res; }).catch(() => caches.match(r).then((m) => m || caches.match("/guarda"))));
});
