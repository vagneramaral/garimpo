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
    if (u.pathname === "/sync") return sync(req, env);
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

    // Site que barra robôs e tem cópia no Feedly (uber.com): lê só pelo Feedly, sem buscar o site.
    const soFeedly = (() => { try { return !!FEEDLY_STREAMS[new URL(alvo).hostname]; } catch { return false; } })();
    if (soFeedly) {
      const f = await peloFeedly(alvo);
      if (!f || !f.html) return json({ erro: "post fora do cache do Feedly" }, 502, h);
      const out = new Response(f.html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "X-Url-Final": f.final, "X-Origem": "feedly", "Cache-Control": "public, max-age=21600" } });
      ctx.waitUntil(cache.put(chave, out.clone()));
      return withCors(out, h);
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
      if ([401, 403, 406, 429].includes(resp.status)) {
        const f = (await peloFeedly(alvo)) || await peloFeed(alvo);
        if (f.html) {
          const out = new Response(f.html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "X-Url-Final": f.final, "X-Origem": f.origem || "feed", "Cache-Control": "public, max-age=21600" } });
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

// ---- leitura pelo cache do Feedly (sites que barram robôs, ex.: uber.com) ----
const FEEDLY_STREAMS = { "www.uber.com": "feed/https://rsshub.bestblogs.dev/uber/blog" };
const semBarra = u => String(u).replace(/\/+$/, "");

async function peloFeedly(alvo) {
  let host;
  try { host = new URL(alvo).hostname; } catch { return null; }
  const stream = FEEDLY_STREAMS[host];
  if (!stream) return null;
  try {
    const r = await fetch("https://cloud.feedly.com/v3/streams/contents?count=100&streamId=" + encodeURIComponent(stream), {
      signal: AbortSignal.timeout(15000), headers: { "User-Agent": "Mozilla/5.0 (compatible; garimpo/1.0)" },
    });
    if (!r.ok) return null;
    const d = await r.json();
    const it = (d.items || []).find(x => x.alternate && x.alternate[0] && semBarra(x.alternate[0].href) === semBarra(alvo));
    const corpo = it && it.summary && it.summary.content;
    if (!corpo) return null;
    const titulo = escHtml(it.title || "");
    return {
      html: '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + titulo + "</title></head><body><article><h1>" + titulo + "</h1>" + corpo + "</article></body></html>",
      final: alvo, origem: "feedly",
    };
  } catch { return null; }
}

// ---- sincronia de marcas (lido, favorito, descarte) ----
const SYNC_MAX_MARCAS = 2000;
const SYNC_MAX_BYTES = 1024 * 1024;

function corsSync(origem) {
  return {
    "Access-Control-Allow-Origin": origem,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

async function chaveValida(req, env) {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get("Authorization") || "");
  if (!m || !env.CHAVE_SHA256 || !/^[0-9a-f]{64}$/i.test(env.CHAVE_SHA256)) return false;
  const a = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(m[1])));
  const b = new Uint8Array(32);
  const hex = env.CHAVE_SHA256.toLowerCase();
  for (let i = 0; i < 32; i++) b[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return crypto.subtle.timingSafeEqual(a, b);
}

const cortar = (v, n) => (typeof v === "string" ? v.slice(0, n) : null);
const bit = v => (v === 1 || v === true ? 1 : 0);

function limparMarca(m) {
  if (!m || typeof m !== "object" || typeof m.id !== "string" || !m.id || m.id.length > 200) return null;
  if (typeof m.em !== "number" || !Number.isFinite(m.em) || m.em <= 0) return null;
  const g = Array.isArray(m.g) ? m.g.filter(x => typeof x === "string").slice(0, 10).map(x => x.slice(0, 60)) : [];
  return {
    id: m.id, lido: bit(m.lido), fav: bit(m.fav), descarte: bit(m.descarte), em: Math.floor(m.em),
    t: cortar(m.t, 300), u: cortar(m.u, 2000), s: cortar(m.s, 100), sn: cortar(m.sn, 100), d: cortar(m.d, 40), g: JSON.stringify(g),
  };
}

async function sync(req, env) {
  const origem = req.headers.get("Origin");
  const ok = String(env.ORIGENS || "").split(",").map(s => s.trim()).filter(Boolean);
  if (origem !== null && !ok.includes(origem)) return json({ erro: "origem nao permitida" }, 403);
  const h = origem ? corsSync(origem) : {};
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
  if (req.method !== "POST") return json({ erro: "metodo nao permitido" }, 405, h);
  if (!(await chaveValida(req, env))) return json({ erro: "chave invalida" }, 401, h);

  const txt = await req.text();
  if (new TextEncoder().encode(txt).length > SYNC_MAX_BYTES) return json({ erro: "corpo maior que 1 MB" }, 413, h);
  let corpo;
  try { corpo = JSON.parse(txt); } catch { return json({ erro: "json invalido" }, 400, h); }
  if (!corpo || typeof corpo !== "object") return json({ erro: "corpo invalido" }, 400, h);
  const desde = Number.isFinite(corpo.desde) && corpo.desde > 0 ? Math.floor(corpo.desde) : 0;
  const recebidas = Array.isArray(corpo.marcas) ? corpo.marcas : [];
  if (recebidas.length > SYNC_MAX_MARCAS) return json({ erro: "mais de 2000 marcas" }, 413, h);

  const agora = Date.now();
  const stmts = [];
  for (const bruta of recebidas) {
    const m = limparMarca(bruta);
    if (!m) continue;
    stmts.push(env.DB.prepare(
      "INSERT INTO marcas (id, lido, fav, descarte, em, at, t, u, s, sn, d, g) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12) " +
      "ON CONFLICT(id) DO UPDATE SET lido=excluded.lido, fav=excluded.fav, descarte=excluded.descarte, em=excluded.em, at=excluded.at, " +
      "t=excluded.t, u=excluded.u, s=excluded.s, sn=excluded.sn, d=excluded.d, g=excluded.g WHERE excluded.em > marcas.em"
    ).bind(m.id, m.lido, m.fav, m.descarte, m.em, agora, m.t, m.u, m.s, m.sn, m.d, m.g));
  }
  try {
    if (stmts.length) await env.DB.batch(stmts);
    const r = await env.DB.prepare("SELECT id, lido, fav, descarte, em, at, t, u, s, sn, d, g FROM marcas WHERE at > ?1 ORDER BY at").bind(desde).all();
    const marcas = (r.results || []).map(x => {
      let g = []; try { g = JSON.parse(x.g || "[]"); } catch { /* vazio */ }
      return { ...x, g };
    });
    return json({ agora, marcas }, 200, h);
  } catch (e) {
    return json({ erro: "banco indisponivel" }, 500, h);
  }
}
