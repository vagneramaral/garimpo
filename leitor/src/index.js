// Garimpo Leitor: busca o HTML de uma página que já está no items.json do Garimpo.
// O navegador extrai o texto (Defuddle). Este Worker não guarda nada além de cache.
const MAX_BYTES = 5 * 1024 * 1024;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
let listaCache = { ate: 0, set: null };
let ultimaForcada = 0; // limita a releitura forçada a 1 por minuto

function norm(u) {
  try {
    const x = new URL(u);
    if (x.protocol !== "http:" && x.protocol !== "https:") return null;
    x.hash = "";
    let s = x.href;
    if (s.endsWith("/") && x.pathname !== "/") s = s.slice(0, -1);
    if (x.pathname === "/" && !x.search) s = s.replace(/\/$/, "");
    return s;
  } catch { return null; }
}

function cors(origem) {
  return {
    "Access-Control-Allow-Origin": origem,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Expose-Headers": "X-Url-Final, X-Origem",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function json(obj, status, extra) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...(extra || {}) } });
}

async function permitidas(env, forcar) {
  if (!forcar && listaCache.set && Date.now() < listaCache.ate) return listaCache.set;
  // Forçar: a coleta acabou de publicar post novo. A query fura o cache do GitHub Pages.
  const r = forcar
    ? await fetch(env.ITEMS_URL + "?t=" + Date.now(), { cache: "no-store" })
    : await fetch(env.ITEMS_URL, { cf: { cacheTtl: 600 } });
  if (!r.ok) throw new Error("items.json respondeu " + r.status);
  const d = await r.json();
  const set = new Set();
  for (const i of d.itens || []) {
    const a = norm(i.u); if (a) set.add(a);
    for (const c of Array.isArray(i.c) ? i.c : []) {
      const cand = Array.isArray(c) ? c : [c && c.u ? c.u : c];
      for (const x of cand) { if (typeof x === "string" && /^https?:\/\//i.test(x)) { const b = norm(x); if (b) set.add(b); } }
    }
  }
  listaCache = { set, ate: Date.now() + 10 * 60 * 1000 };
  return set;
}

async function lerLimitado(resp) {
  const reader = resp.body.getReader();
  const partes = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) { await reader.cancel(); return null; }
    partes.push(value);
  }
  const buf = new Uint8Array(total); let o = 0;
  for (const p of partes) { buf.set(p, o); o += p.byteLength; }
  return buf;
}

export default {
  async fetch(req, env, ctx) {
    const u = new URL(req.url);
    if (u.pathname !== "/pagina") return json({ erro: "nao encontrado" }, 404);
    if (req.method !== "GET" && req.method !== "OPTIONS") return json({ erro: "metodo nao permitido" }, 405);

    const origem = req.headers.get("Origin") || "";
    const ok = String(env.ORIGENS || "").split(",").map(s => s.trim()).filter(Boolean);
    if (!ok.includes(origem)) return json({ erro: "origem nao permitida" }, 403);
    const h = cors(origem);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });

    const alvo = norm(u.searchParams.get("url") || "");
    if (!alvo) return json({ erro: "url invalida" }, 400, h);
    let lista;
    try { lista = await permitidas(env); } catch (e) { return json({ erro: "lista indisponivel: " + e.message }, 502, h); }
    if (!lista.has(alvo) && Date.now() - ultimaForcada > 60 * 1000) {
      ultimaForcada = Date.now();
      try { lista = await permitidas(env, true); } catch { /* fica a lista anterior */ }
    }
    if (!lista.has(alvo)) return json({ erro: "url fora do Garimpo" }, 403, h);

    const cache = caches.default;
    const chave = new Request("https://garimpo-leitor.cache/" + encodeURIComponent(alvo));
    const guardada = await cache.match(chave);
    if (guardada) {
      const r = new Response(guardada.body, guardada);
      for (const [k, v] of Object.entries(h)) r.headers.set(k, v);
      return r;
    }

    let resp;
    try {
      resp = await fetch(alvo, {
        redirect: "follow",
        signal: AbortSignal.timeout(15000),
        headers: { "User-Agent": UA, "Accept": "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9,pt-BR;q=0.8" },
      });
    } catch (e) { return json({ erro: "falha ao buscar: " + (e && e.name === "TimeoutError" ? "tempo esgotado" : "rede") }, 502, h); }
    if (!resp.ok) {
      // Sites que barram robôs (Medium e domínios do Medium): o feed do blog traz o post inteiro.
      if ([401, 403, 429].includes(resp.status)) {
        const f = await peloFeed(alvo);
        if (f.html) {
          const out = new Response(f.html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "X-Url-Final": f.final, "X-Origem": "feed", "Cache-Control": "public, max-age=21600" } });
          ctx.waitUntil(cache.put(chave, out.clone()));
          return withCors(out, h);
        }
        return json({ erro: "site respondeu " + resp.status + "; feed: " + f.motivo }, 502, h);
      }
      return json({ erro: "site respondeu " + resp.status }, 502, h);
    }
    const tam = Number(resp.headers.get("Content-Length") || 0);
    if (tam > MAX_BYTES) return json({ erro: "pagina maior que 5 MB" }, 502, h);
    const buf = await lerLimitado(resp);
    if (!buf) return json({ erro: "pagina maior que 5 MB" }, 502, h);

    const final = resp.url || alvo;
    const out = new Response(buf, {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8", "X-Url-Final": final, "Cache-Control": "public, max-age=21600" },
    });
    // Corpo em UTF-8 declarado: decodifica conforme o charset de origem.
    const ct = resp.headers.get("Content-Type") || "";
    const m = /charset=([^;]+)/i.exec(ct);
    if (m && !/utf-?8/i.test(m[1])) {
      try { const txt = new TextDecoder(m[1].trim()).decode(buf); const o2 = new Response(txt, out); ctx.waitUntil(cache.put(chave, o2.clone())); return withCors(o2, h); } catch { /* segue em bytes */ }
    }
    ctx.waitUntil(cache.put(chave, out.clone()));
    return withCors(out, h);
  },
};

function withCors(r, h) {
  const x = new Response(r.body, r);
  for (const [k, v] of Object.entries(h)) x.headers.set(k, v);
  return x;
}

// ---- leitura pelo feed RSS ----
function feedsPara(alvo) {
  const x = new URL(alvo);
  const seg = x.pathname.split("/").filter(Boolean);
  const out = [];
  if (/(^|\.)medium\.com$/i.test(x.hostname) && seg.length >= 2) out.push("https://medium.com/feed/" + seg[0]);
  out.push(x.origin + "/feed");
  return [...new Set(out)];
}

function xmlTag(bloco, nome) {
  const m = new RegExp("<" + nome.replace(":", "\\:") + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + nome.replace(":", "\\:") + ">", "i").exec(bloco);
  if (!m) return "";
  const v = m[1].trim();
  const cd = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(v);
  if (cd) return cd[1];
  return v.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

const escHtml = t => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const caminho = u => { try { return new URL(u).pathname.replace(/\/+$/, ""); } catch { return null; } };

async function peloFeed(alvo) {
  const alvoCaminho = caminho(alvo);
  const motivos = [];
  for (const feed of feedsPara(alvo)) {
    let r;
    try {
      r = await fetch(feed, { redirect: "follow", signal: AbortSignal.timeout(15000), headers: { "User-Agent": UA, "Accept": "application/rss+xml, application/xml, text/xml" } });
    } catch { motivos.push("falha de rede"); continue; }
    if (!r.ok) { motivos.push("respondeu " + r.status); continue; }
    const buf = await lerLimitado(r);
    if (!buf) { motivos.push("maior que 5 MB"); continue; }
    const xml = new TextDecoder("utf-8").decode(buf);
    for (const m of xml.matchAll(/<item\b[\s\S]*?<\/item>/gi)) {
      const it = m[0];
      const link = xmlTag(it, "link").trim();
      if (!link || caminho(link) !== alvoCaminho) continue;
      let corpo = xmlTag(it, "content:encoded") || xmlTag(it, "description");
      if (!corpo) continue;
      corpo = corpo
        .replace(/<img[^>]*\/_\/stat\?[^>]*>/gi, "")
        .replace(/<hr\s*\/?>\s*<p>(?:(?!<p>)[\s\S])*?was originally published in[\s\S]*?<\/p>/i, "");
      const final = link.split("?")[0];
      const titulo = escHtml(xmlTag(it, "title"));
      const autor = escHtml(xmlTag(it, "dc:creator"));
      const d = new Date(xmlTag(it, "pubDate"));
      const pub = isNaN(d) ? "" : d.toISOString();
      const html = '<!doctype html><html><head><meta charset="utf-8"><title>' + titulo + "</title>" +
        (autor ? '<meta name="author" content="' + autor + '">' : "") +
        (pub ? '<meta property="article:published_time" content="' + pub + '">' : "") +
        '<link rel="canonical" href="' + escHtml(final) + '"></head><body><article><h1>' + titulo + "</h1>" + corpo + "</article></body></html>";
      return { html, final };
    }
    motivos.push("post fora do feed");
  }
  return { html: null, motivo: [...new Set(motivos)].join(", ") || "sem feed" };
}
