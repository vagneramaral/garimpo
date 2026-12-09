const VERSAO = "garimpo-shell-v3";
const SHELL = ["./", "index.html", "app.css", "app.js", "config.js", "manifest.webmanifest", "icon-192.png", "icon-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(VERSAO).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSAO).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.endsWith("/pagina")) return; // leitor: nunca pelo cache
  if (url.pathname.endsWith("/data/items.json")) {
    // rede primeiro; sem rede, a última cópia
    e.respondWith(fetch(req).then(r => {
      const copia = r.clone();
      caches.open(VERSAO).then(c => c.put("data/items.json", copia));
      return r;
    }).catch(() => caches.match("data/items.json")));
    return;
  }
  // shell: responde do cache e atualiza em segundo plano (a próxima abertura já vem nova)
  e.respondWith(caches.open(VERSAO).then(async c => {
    const guardada = await c.match(req, { ignoreSearch: true });
    const rede = fetch(req).then(r => { if (r.ok) c.put(req, r.clone()); return r; }).catch(() => guardada);
    if (guardada) { e.waitUntil(rede); return guardada; }
    return rede;
  }));
});
