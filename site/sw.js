const VERSAO = "garimpo-shell-v4";
const SHELL = ["./", "index.html", "app.css", "app.js", "config.js", "manifest.webmanifest", "icon-192.png", "icon-512.png"];

const desatualizados = new Set(); // clientes que receberam do cache uma cópia já trocada na rede
self.addEventListener("message", e => { if (e.data && e.data.tipo === "perguntar" && desatualizados.has(e.source.id)) e.source.postMessage({ tipo: "nova-versao" }); });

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
    const copia = guardada ? guardada.clone() : null; // o corpo de "guardada" vai para a página
    const rede = fetch(req, { cache: "no-cache" }).then(async r => {
      if (r.ok) {
        const nova = r.clone();
        const p = url.pathname.replace(/^.*\//, "");
        if (guardada && ["", "index.html", "app.js", "app.css", "config.js"].includes(p)) {
          const [antes, depois] = await Promise.all([copia.text(), r.clone().text()]);
          if (antes !== depois) {
            await c.put(req, nova);
            const cid = e.clientId || e.resultingClientId;
            if (cid) desatualizados.add(cid);
            const cs = await self.clients.matchAll({ includeUncontrolled: true, type: "window" });
            for (const cl of cs) cl.postMessage({ tipo: "nova-versao" });
            return r;
          }
        }
        await c.put(req, nova);
      }
      return r;
    }).catch(() => guardada);
    if (guardada) { e.waitUntil(rede); return guardada; }
    return rede;
  }));
});
