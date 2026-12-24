// Boletería: la pantalla abre aunque se corte internet (si el equipo se preparó antes con conexión).
// Se guardan solo la pantalla y sus archivos, al usarlos. Las ventas y los asientos NUNCA pasan por acá:
// sin conexión, las ventas se guardan en el equipo (IndexedDB) y se suben a la base cuando vuelve internet.
const CACHE = "boleteria-v1";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("boleteria-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== location.origin) return;
  const shell = (r.mode === "navigate" && u.pathname.startsWith("/boleteria")) || /^\/(assets|fonts|img)\//.test(u.pathname) || /\.(png|webmanifest)$/.test(u.pathname);
  if (!shell) return;
  e.respondWith(fetch(r).then((res) => { if (res.ok) { const c = res.clone(); caches.open(CACHE).then((k) => k.put(r, c)); } return res; }).catch(() => caches.match(r).then((m) => m || caches.match("/boleteria"))));
});

// Al tocar un aviso de descuento vuelven al mostrador autenticado.
self.addEventListener("notificationclick", e=>{e.notification.close();e.waitUntil(self.clients.matchAll({type:"window",includeUncontrolled:true}).then(async list=>{const client=list.find(c=>new URL(c.url).pathname.startsWith("/boleteria"));if(client)return client.focus();return self.clients.openWindow("/boleteria");}));});

