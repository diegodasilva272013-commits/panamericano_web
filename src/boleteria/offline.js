// Boletería sin internet: guardado local persistente en ESTE equipo y perfil del navegador (IndexedDB).
// Cada venta hecha sin conexión se guarda y se vuelve a leer ANTES de mostrar éxito o imprimir. Sobrevive a cerrar el
// navegador o reiniciar la PC (mismo equipo y mismo perfil). Borrar los datos del sitio, cambiar de perfil o perder el
// equipo puede dejar ventas sin conciliar: la pantalla lo advierte.
const DB = "pm-boleteria-offline", VER = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    if (typeof indexedDB === "undefined") { rej(new Error("Este navegador no tiene guardado local.")); return; }
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains("kv")) d.createObjectStore("kv");
      if (!d.objectStoreNames.contains("sales")) d.createObjectStore("sales", { keyPath: "id" });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error || new Error("No se pudo abrir el guardado local."));
  });
  dbp.catch(() => { dbp = null; });
  return dbp;
}
const done = (tx) => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = tx.onabort = () => rej(tx.error || new Error("No se pudo guardar.")); });
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export async function kvGet(key) { const d = await open(); return req(d.transaction("kv").objectStore("kv").get(key)); }
export async function kvSet(key, val) { const d = await open(); const tx = d.transaction("kv", "readwrite"); tx.objectStore("kv").put(val, key); await done(tx); }

// ¿Se puede confiar en el guardado local? Escribe, lee, borra y pide al navegador que no lo borre solo.
export async function checkStorage() {
  const out = { ok: false, persisted: false, reason: "" };
  try {
    const probe = { at: Date.now(), r: Math.random() };
    await kvSet("__prueba", probe);
    const back = await kvGet("__prueba");
    if (!back || back.r !== probe.r) { out.reason = "El guardado local no devolvió lo guardado."; return out; }
    const d = await open(); const tx = d.transaction("kv", "readwrite"); tx.objectStore("kv").delete("__prueba"); await done(tx);
    out.ok = true;
    if (navigator.storage?.persist) out.persisted = (await navigator.storage.persisted?.()) || (await navigator.storage.persist());
    if (!out.persisted) out.reason = "El navegador no garantiza conservar los datos si se queda sin espacio. Conviene usar Chrome o Edge con el sitio instalado.";
  } catch (e) { out.reason = String(e?.message || e); }
  return out;
}

// Guarda una venta y devuelve su número local (OF-<equipo>-<n>), único entre equipos (el equipo tiene su propio identificador).
// Primero se guarda y se relee; recién después la pantalla puede mostrar éxito o imprimir.
export async function addSale(sale, devShort) {
  const d = await open();
  const tx = d.transaction(["kv", "sales"], "readwrite");
  const kv = tx.objectStore("kv"), st = tx.objectStore("sales");
  const n = (await req(kv.get("seq"))) || 0;
  const rec = { ...sale, local_ref: `OF-${devShort}-${String(n + 1).padStart(4, "0")}`, state: "pendiente", saved_at: new Date().toISOString() };
  kv.put(n + 1, "seq");
  st.add(rec);
  await done(tx);
  const back = await req((await open()).transaction("sales").objectStore("sales").get(rec.id));
  if (!back || back.local_ref !== rec.local_ref) throw new Error("La venta no quedó guardada en el equipo. No la entregues: probá de nuevo.");
  return back;
}
export async function allSales() { const d = await open(); return req(d.transaction("sales").objectStore("sales").getAll()); }
export async function updateSale(id, patch) {
  const d = await open(); const tx = d.transaction("sales", "readwrite"); const st = tx.objectStore("sales");
  const cur = await req(st.get(id)); if (cur) st.put({ ...cur, ...patch }); await done(tx);
}
