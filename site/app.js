(() => {
"use strict";
const KEY = "garimpo-v1";
const TZ = "America/Sao_Paulo";
const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 17l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8z"/></svg>';
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const url = u => (/^https?:\/\//i.test(u || "") ? u : "#");
const f1 = n => n.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const $ = id => document.getElementById(id);
const NOW = Date.now();

// ---- estado local (lido, favoritos, vault) ----
let ST = { read: {}, star: {}, desc: {}, em: {}, pend: {}, info: {}, sync: { chave: "", desde: 0, ultima: 0, erro: "" }, vault: "OBSIDIAN", leitor: "" };
const objeto = v => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
// Lê o estado gravado. Também roda quando outra aba grava (evento storage), para uma aba antiga não apagar a chave da sincronia.
function lerEstado() { try {
  const s = JSON.parse(localStorage.getItem(KEY) || "null");
  if (s && typeof s === "object") {
    ST.read = s.read && typeof s.read === "object" ? s.read : {};
    ST.star = s.star && typeof s.star === "object" ? s.star : {};
    if (typeof s.vault === "string" && s.vault.trim()) ST.vault = s.vault;
    if (typeof s.leitor === "string") ST.leitor = s.leitor;
    ST.desc = objeto(s.desc); ST.em = objeto(s.em); ST.pend = objeto(s.pend); ST.info = objeto(s.info);
    const y = objeto(s.sync);
    ST.sync = { chave: typeof y.chave === "string" ? y.chave : "", desde: Number(y.desde) || 0, ultima: Number(y.ultima) || 0, erro: typeof y.erro === "string" ? y.erro : "" };
  }
} catch (e) { /* estado corrompido: começa vazio */ } }
lerEstado();
for (const k of Object.keys(ST.read)) if (!(NOW - ST.read[k] < 40 * 864e5)) delete ST.read[k];
for (const k of Object.keys(ST.desc)) if (!(NOW - ST.desc[k] < 120 * 864e5)) delete ST.desc[k];
for (const k of Object.keys(ST.info)) if (!ST.read[k] && !ST.star[k] && !ST.desc[k] && !ST.pend[k]) { delete ST.info[k]; if (!(NOW - (ST.em[k] || 0) < 120 * 864e5)) delete ST.em[k]; }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(ST)); } catch (e) { /* sem armazenamento */ } };
// Ativação: o link traz a chave no fragmento (#sync=...), que não vai a servidor.
let ativou = false;
{
  const m = /^#sync=([A-Za-z0-9_-]{16,128})$/.exec(location.hash);
  if (m) { ST.sync = { chave: m[1], desde: 0, ultima: 0, erro: "" }; ativou = true; try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { /* sem history */ } }
}
save();

const app = $("app"), side = $("side"), list = $("list"), read = $("read");
let D = null, IT = [], FONTE = {}, TEMAS = {}, TIER = {}, CUT = 45, TOPN = 10, HL = 3;
let vis = [], top = new Set(), rank = new Map(), byId = new Map();
const S = { f: ["v", "top"], q: "", sel: null };
let cur = [];

// ---- datas ----
function rel(ts) {
  const ms = NOW - ts, h = ms / 36e5;
  if (h < 1) return "há " + Math.max(1, Math.round(ms / 6e4)) + " min";
  if (h < 24) return "há " + Math.floor(h) + " h";
  if (h < 48) return "ontem";
  const d = Math.floor(h / 24);
  if (d < 7) return "há " + d + " dias";
  return new Date(ts).toLocaleDateString("pt-BR", { timeZone: TZ, day: "numeric", month: "short" }).replace(".", "");
}
const full = ts => new Date(ts).toLocaleString("pt-BR", { timeZone: TZ, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const hhmm = ts => new Date(ts).toLocaleTimeString("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const diaSP = ts => new Date(ts).toLocaleDateString("sv-SE", { timeZone: TZ });
const cls = sc => (sc >= 60 ? "hi" : sc >= CUT ? "md" : "lo");

// ---- dados ----
function iniciais(nome) {
  const w = nome.replace(/\(.*?\)/g, " ").split(/\s+/).filter(Boolean);
  return ((w[0] || "?")[0] + (w[1] ? w[1][0] : "")).toUpperCase();
}
function nomeFonte(i) { return i.stub ? i.sn : (FONTE[i.s] ? FONTE[i.s].nome : i.s); }
function rotulo(i) { return i.v ? i.v + " via Medium" : nomeFonte(i); }
function tierDe(i) { return i.stub ? "med" : (FONTE[i.s] ? FONTE[i.s].tier : "med"); }
function trios(c) { return !c ? [] : (typeof c[0] === "string" ? [c] : c); }

function preparar(d) {
  D = d; CUT = d.corte; TOPN = d.topn; HL = d.meia_vida_dias; TEMAS = d.temas; TIER = d.tiers;
  FONTE = {}; for (const f of d.fontes) FONTE[f.id] = f;
  IT = d.itens;
  for (const i of IT) {
    i.ts = Date.parse(i.d);
    i.k = i.k || 0; i.p = i.p || 0; i.g = i.g || [];
    i.rc = 20 * Math.pow(0.5, Math.max(0, (NOW - i.ts) / 864e5) / HL);
    i.sb = i.f + i.m + i.rc + i.k + i.p;
  }
  byId = new Map(IT.map(i => [i.id, i]));
  calcular();
}
// ---- aprendizado: favoritos e descartes dos últimos 120 dias ----
const PARADAS = new Set(("this that with from have will your what when where which their there about would could should these those into than then them they were been being also just more most much many some such only over very after before while because between through during against without within other another each every both onto upon para como mais mas por uma uns umas dos das nos nas que com sem sobre entre ate apos desde isso essa esse esta este aqui ali tambem ainda muito muita muitos muitas pelo pela pelos pelas seu sua seus suas nosso nossa quando onde qual quais quem porque foram sido ser estao tem tinha pode podem deve devem fazer feito novo nova novos novas").split(" "));
const termosDe = t => {
  const out = new Set();
  for (const w of String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").match(/[a-z]+/g) || []) if (w.length >= 4 && !PARADAS.has(w)) out.add(w);
  return [...out];
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
let APR = null;
function aprender() {
  const fs = {}, fF = {}, fD = {}, ts = {}, tw = {};
  let n = 0;
  for (const id of new Set([...Object.keys(ST.star), ...Object.keys(ST.desc)])) {
    const inf = ST.info[id] || {};
    const quando = ST.em[id] || ST.desc[id] || 0;
    if (!(Date.now() - quando < 120 * 864e5)) continue;
    const sg = ST.desc[id] ? -1 : 1;
    n++;
    if (inf.s) { fs[inf.s] = (fs[inf.s] || 0) + sg; const q = sg > 0 ? fF : fD; q[inf.s] = (q[inf.s] || 0) + 1; }
    for (const g of Array.isArray(inf.g) ? inf.g : []) ts[g] = (ts[g] || 0) + sg;
    for (const w of termosDe(inf.t)) tw[w] = (tw[w] || 0) + sg;
  }
  if (n < 3) return null;
  return { n, de(i) {
    const f = clamp(4 * (fs[i.s] || 0), -8, 8);
    let t = 0; for (const g of i.g || []) t += clamp(2 * (ts[g] || 0), -4, 4);
    t = clamp(t, -4, 4);
    let w = 0, melhor = null;
    for (const x of termosDe(i.t)) { const v = tw[x] || 0; w += v; if (v && (!melhor || Math.abs(v) > Math.abs(tw[melhor]))) melhor = x; }
    w = clamp(w, -4, 4);
    const ap = clamp(f + t + w, -10, 10);
    let motivo = "Sem sinal seu para este post.";
    const m = Math.max(Math.abs(f), Math.abs(t), Math.abs(w));
    if (m) {
      if (Math.abs(f) === m) {
        const a = fF[i.s] || 0, b = fD[i.s] || 0, pl = k => k + (k === 1 ? " post" : " posts");
        motivo = a && b ? "Você favoritou " + pl(a) + " e descartou " + pl(b) + " desta fonte." : a ? "Você favoritou " + pl(a) + " desta fonte." : "Você descartou " + pl(b) + " desta fonte.";
      } else if (Math.abs(t) === m) {
        const g = (i.g || []).slice().sort((x, y) => Math.abs(ts[y] || 0) - Math.abs(ts[x] || 0))[0];
        motivo = (t > 0 ? "Você favoritou mais posts do tema " : "Você descartou mais posts do tema ") + (TEMAS[g] || g) + ".";
      } else motivo = "Títulos com “" + melhor + (w > 0 ? "” aparecem nos seus favoritos." : "” aparecem nos seus descartes.");
    }
    return { ap, motivo };
  } };
}
function calcular() {
  APR = aprender();
  for (const i of IT) {
    const r = APR ? APR.de(i) : null;
    i.ap = r ? r.ap : null; i.apm = r ? r.motivo : "";
    i.sc = i.sb + (i.ap || 0);
  }
  vis = IT.filter(i => i.sc >= CUT && !ST.desc[i.id]).sort((a, b) => b.sc - a.sc);
  top = new Set(vis.slice(0, TOPN).map(i => i.id));
  rank = new Map(vis.map((i, n) => [i.id, n + 1]));
}
function stubs() {
  const out = [];
  for (const id of Object.keys(ST.star)) {
    if (byId.has(id)) continue;
    const m = ST.star[id] || {};
    out.push({ id, stub: true, t: m.t || "(sem título)", u: m.u || "#", sn: m.s || "Favorito", d: m.d, ts: Date.parse(m.d) || 0, g: [], r: null, sc: null });
  }
  return out;
}
const getItem = id => byId.get(id) || stubs().find(x => x.id === id);

function pool() {
  const [k, v] = S.f;
  let a;
  if (k === "v" && v === "top") a = vis.filter(i => top.has(i.id));
  else if (k === "v" && v === "all") a = vis.slice().sort((x, y) => y.ts - x.ts);
  else if (k === "v" && v === "star") a = IT.filter(i => ST.star[i.id]).concat(stubs()).sort((x, y) => y.ts - x.ts);
  else if (k === "v" && v === "cut") a = IT.filter(i => ST.desc[i.id] || i.sc < CUT).sort((x, y) => y.sc - x.sc);
  else if (k === "t") a = vis.filter(i => i.g.includes(v));
  else a = IT.filter(i => i.s === v && !ST.desc[i.id]).sort((x, y) => y.ts - x.ts);
  const q = S.q.trim().toLowerCase();
  if (q) a = a.filter(i => ((i.t || "") + " " + (i.r || "") + " " + rotulo(i)).toLowerCase().includes(q));
  return a;
}
const un = a => a.filter(i => !ST.read[i.id]).length;

// ---- desenho ----
function nv(k, v, label, count) {
  const on = S.f[0] === k && S.f[1] === v;
  return '<button class="nv' + (on ? " on" : "") + '" data-k="' + k + '" data-v="' + esc(v) + '" type="button"><span>' + esc(label) + "</span><b>" + (count || "") + "</b></button>";
}
function drawSide() {
  const views = [["top", "Destaques", un(vis.filter(i => top.has(i.id)))], ["all", "Tudo", un(vis)], ["star", "Favoritos", Object.keys(ST.star).length], ["cut", "Filtrados", IT.filter(i => ST.desc[i.id] || i.sc < CUT).length]];
  let h = '<div class="gv">' + views.map(x => nv("v", x[0], x[1], x[2])).join("") + '</div><h4>Temas</h4><div class="gt">' + Object.entries(TEMAS).map(([k, n]) => nv("t", k, n, un(vis.filter(i => i.g.includes(k))))).join("") + '</div><h4>Fontes</h4><div class="gs">';
  const comItens = D.fontes.filter(f => IT.some(i => i.s === f.id)).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  h += comItens.map(f => nv("s", f.id, f.nome, un(IT.filter(i => i.s === f.id && i.sc >= CUT && !ST.desc[i.id])))).join("") + "</div>";
  side.innerHTML = h;
}
function titulo() {
  const [k, v] = S.f;
  if (k === "v") return { top: "Destaques: as " + TOPN + " maiores notas", all: "Tudo acima da linha, por data", star: "Favoritos", cut: "Filtrados: abaixo da linha de corte" }[v];
  if (k === "t") return TEMAS[v];
  return FONTE[v] ? FONTE[v].nome : v;
}
function drawList() {
  cur = pool();
  let h = '<div class="lhead"><span>' + esc(titulo()) + "</span><span>" + cur.length + (cur.length === 1 ? " post" : " posts") + "</span></div>";
  if (!cur.length) h += '<p class="empty">' + (S.q ? "Nada com “" + esc(S.q) + "” nesta seção." : S.f[1] === "star" ? "Nenhum favorito ainda. Use s ou a estrela." : "Nenhum post aqui.") + "</p>";
  const cut = S.f[0] === "v" && S.f[1] === "cut";
  h += cur.map(i => {
    const u = !ST.read[i.id], fv = !!ST.star[i.id];
    const sn = cut ? (ST.desc[i.id] ? "Descartado" : (i.w || i.r || "Abaixo da nota de corte.")) : (i.r || (i.stub ? "Saiu da janela de 30 dias." : "Sem trecho no feed."));
    const nc = trios(i.c).length;
    return '<div class="row' + (u ? " un" : "") + (i.id === S.sel ? " sel" : "") + '" data-id="' + esc(i.id) + '"><button class="rb" type="button" data-open="' + esc(i.id) + '"><span class="bdg t-' + tierDe(i) + '">' + esc(i.v ? "M" : iniciais(nomeFonte(i))) + '</span><span><span class="meta">' + esc(rotulo(i)) + " · " + rel(i.ts) + (nc ? " · +" + nc + " agrupado" + (nc > 1 ? "s" : "") : "") + '</span><span class="ti">' + esc(i.t) + '</span><span class="sn">' + esc(sn) + '</span></span></button><div class="rs"><span class="sc ' + (i.stub ? "lo" : cls(i.sc)) + '" title="Nota">' + (i.stub ? "—" : f1(i.sc)) + '</span><button class="stb' + (fv ? " on" : "") + '" type="button" data-star="' + esc(i.id) + '" aria-label="' + (fv ? "Tirar dos favoritos" : "Favoritar") + '" aria-pressed="' + fv + '">' + STAR + "</button></div></div>";
  }).join("");
  list.innerHTML = h;
}
function bar(label, val, max, txt, neg) {
  const w = Math.min(100, Math.abs(val) / max * 100);
  return '<div class="br' + (neg ? " neg" : "") + '"><span>' + label + '</span><span class="trk"><i style="width:' + w.toFixed(1) + '%"></i></span><span class="v">' + (neg && val ? "−" + f1(-val) : f1(val)) + "</span><small>" + txt + "</small></div>";
}
function hnPts(p) { return p >= 200 ? 15 : p >= 50 ? 10 : p >= 10 ? 5 : 0; }
function drawRead() {
  const i = S.sel && getItem(S.sel);
  if (!i) { read.innerHTML = '<p class="empty">Escolha um post na lista.</p>'; return; }
  const fv = !!ST.star[i.id], lido = !!ST.read[i.id];
  let h = '<button class="btn back" type="button" data-back="1">← Lista</button>';
  h += '<p class="m2">' + esc(rotulo(i)) + (i.stub ? "" : " · " + esc(TIER[tierDe(i)] ? TIER[tierDe(i)][0] : "")) + (i.ts ? " · " + esc(full(i.ts)) : "") + "</p><h2>" + esc(i.t) + "</h2>";
  if (!i.stub) h += '<div class="chips">' + (i.g.length ? i.g.map(g => '<span class="chip">' + esc(TEMAS[g] || g) + "</span>").join("") : '<span class="chip">Sem tema</span>') + "</div>";
  h += i.r ? '<p class="sum">' + esc(i.r) + "</p>" : '<p class="sum nx">' + (i.stub ? "Este favorito saiu da janela de 30 dias; só o título e o link foram guardados." : "O feed e a página não trazem trecho.") + "</p>";
  h += '<div class="acts"><a class="btn pri" href="' + esc(url(i.u)) + '" target="_blank" rel="noopener" id="orig">Abrir original</a><button class="btn' + (fv ? " on" : "") + '" type="button" data-star="' + esc(i.id) + '" aria-pressed="' + fv + '">' + STAR + (fv ? "Favorito" : "Favoritar") + '</button><button class="btn" id="obsA" type="button" data-obs="' + esc(i.id) + '">Enviar ao Obsidian</button><button class="btn" type="button" data-copy="' + esc(i.id) + '">Copiar nota</button><button class="btn" type="button" data-unread="' + esc(i.id) + '">' + (lido ? "Marcar não lido" : "Marcar lido") + "</button>" + (i.stub ? "" : '<button class="btn" type="button" data-desc="' + esc(i.id) + '">' + (ST.desc[i.id] ? "Voltar a mostrar" : "Não me interessa") + "</button>") + "</div>";
  if (!i.stub) {
    const tk = tierDe(i), rk = rank.get(i.id);
    h += '<div class="why"><h3>Por que está aqui</h3><div class="bars">';
    h += bar("Fonte", i.f, 30, esc((TIER[tk] ? TIER[tk][0] : tk) + " pesa " + i.f + " de 30."));
    h += bar("Tema", i.m, 35, esc("Casa com o seu perfil: " + i.x + "."));
    h += bar("Recência", i.rc, 20, esc("Meia-vida de " + HL + " dias; publicado " + rel(i.ts) + "."));
    h += bar("Sinal", i.k, 15, sinalTxt(i));
    h += bar("Penalidade", i.p, 30, esc(i.p ? i.w : "Sem penalidade."), true);
    if (i.ap !== null && i.ap !== undefined) h += bar("Aprendido " + (i.ap > 0 ? "+" : i.ap < 0 ? "−" : "") + Math.abs(i.ap), i.ap, 10, esc(i.apm), i.ap < 0);
    h += '</div><p class="tot">Nota <b>' + f1(i.sc) + "</b> de 100 · linha de corte " + CUT + " · " + (rk ? rk + "º de " + vis.length + " na coleta" + (top.has(i.id) ? ", nos Destaques" : "") : ST.desc[i.id] ? "descartado, em Filtrados" : "abaixo da linha, em Filtrados") + "</p>";
    for (const c of trios(i.c)) h += '<p class="note">' + esc(c[0]) + ': <a href="' + esc(url(c[2])) + '" target="_blank" rel="noopener">' + esc(c[1]) + "</a></p>";
    h += "</div>";
  }
  read.innerHTML = h;
  read.scrollTop = 0;
}
function sinalTxt(i) {
  const partes = [];
  const c = trios(i.c);
  if (c.length) partes.push(esc("Agrupamento: a mesma história saiu em " + c.length + (c.length > 1 ? " outras fontes" : " outra fonte") + "."));
  if (i.hn) partes.push('Hacker News: <a href="' + esc(url(i.hn.url)) + '" target="_blank" rel="noopener">' + esc(i.hn.pontos) + " pontos</a>.");
  return partes.length ? partes.join(" ") : "Sem sinal extra: nenhuma outra fonte nem o Hacker News.";
}

function draw() { drawSide(); drawList(); drawRead(); }
function drawStat() {
  const g = Date.parse(D.gerado), p = Date.parse(D.proxima);
  const dia = diaSP(g) === diaSP(NOW) ? "" : new Date(g).toLocaleDateString("pt-BR", { timeZone: TZ, day: "2-digit", month: "2-digit" }) + " ";
  $("hora").textContent = "Coletado " + (dia ? "em " + dia : "") + "às " + hhmm(g) + " · próxima por volta de " + hhmm(p);
}

// ---- ações ----
function open(id, narrow) {
  S.sel = id; if (!ST.read[id]) { ST.read[id] = Date.now(); tocar([id]); } else save(); draw();
  if (narrow && matchMedia("(max-width:900px)").matches) app.classList.add("reading");
  const r = list.querySelector('.row[data-id="' + CSS.escape(id) + '"]');
  if (r) r.scrollIntoView({ block: "nearest" });
}
function toggleStar(id) {
  if (ST.star[id]) delete ST.star[id];
  else { const i = getItem(id); if (i) { ST.star[id] = { t: i.t, u: i.u, s: nomeFonte(i), d: i.d }; delete ST.desc[id]; } }
  tocar([id]); draw();
}
function toggleRead(id) { if (ST.read[id]) delete ST.read[id]; else ST.read[id] = Date.now(); tocar([id]); draw(); }
function descartar(id) {
  const i = getItem(id); if (!i || i.stub) return;
  if (ST.desc[id]) {
    delete ST.desc[id]; tocar([id]); calcular(); draw();
    aviso("O post volta a aparecer.", null);
    return;
  }
  const ant = { lido: ST.read[id], fav: ST.star[id] };
  const ix = cur.findIndex(x => x.id === id), t = Date.now();
  ST.desc[id] = t; ST.read[id] = t; delete ST.star[id];
  tocar([id]); calcular();
  const prox = pool(); if (S.sel === id) S.sel = (prox[Math.min(ix, prox.length - 1)] || {}).id || null;
  draw();
  aviso("Post descartado: ele vai para Filtrados.", () => {
    delete ST.desc[id]; if (ant.lido) ST.read[id] = ant.lido; else delete ST.read[id]; if (ant.fav) ST.star[id] = ant.fav;
    tocar([id]); calcular(); S.sel = id; draw();
  });
}

// ---- Obsidian ----
function nomeArquivo(t) {
  let s = String(t).replace(/[\\/:*?"<>|#^\[\]]/g, " ").replace(/\s+/g, " ").trim();
  if (s.length > 120) s = s.slice(0, 120).trim();
  return s || "Sem título";
}
const hojeLocal = () => { const h = new Date(); return h.getFullYear() + "-" + String(h.getMonth() + 1).padStart(2, "0") + "-" + String(h.getDate()).padStart(2, "0"); };
const yq = t => '"' + String(t ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\s*\n\s*/g, " ") + '"';
function cabecalho(i, meta) {
  const hoje = hojeLocal();
  const dia = v => { const t = Date.parse(v || ""); return isNaN(t) ? "" : diaSP(t); };
  const pub = dia(meta.published) || (i.d ? diaSP(Date.parse(i.d)) : hoje);
  let autores = String(meta.author || "").split(/\s*,\s*|\s+and\s+/i).map(a => a.trim()).filter(Boolean);
  if (!autores.length) autores = [i.v || nomeFonte(i)];
  return "---\ntitle: " + yq(i.t) + "\nsource: " + yq(i.u) + "\nauthor:\n" + autores.map(a => "  - " + yq("[[" + a.replace(/[\[\]|]/g, "") + "]]")).join("\n") + "\npublished: " + pub + "\ncreated: " + hoje + "\ndescription: " + yq(i.r || meta.description || "") + '\ntags:\n  - "clippings"\nlido: false\n---\n';
}
// nota só com o resumo (reserva quando o texto não vem)
function nota(i) {
  return cabecalho(i, {}) + (i.r ? i.r + "\n\n" : "") + "[Abrir original](" + i.u + ")\n";
}
const leitorUrl = () => String(ST.leitor || (window.GARIMPO_CONFIG && window.GARIMPO_CONFIG.leitor) || "").trim().replace(/\/+$/, "");
let defuddlePronto = null;
function carregarDefuddle() {
  if (window.Defuddle) return Promise.resolve();
  if (!defuddlePronto) defuddlePronto = new Promise((ok, no) => {
    const sc = document.createElement("script");
    sc.src = "vendor/defuddle-0.19.13.full.js";
    sc.onload = () => (window.Defuddle ? ok() : no(new Error("extrator não carregou")));
    sc.onerror = () => { defuddlePronto = null; no(new Error("extrator indisponível")); };
    document.head.appendChild(sc);
  });
  return defuddlePronto;
}
// Lê a página pelo Worker e devolve a nota completa. Lança Error com o motivo da falha.
async function notaCompleta(i) {
  const base = leitorUrl();
  if (!base) throw new Error("leitor não configurado");
  let r;
  try { r = await fetch(base + "/pagina?url=" + encodeURIComponent(i.u)); }
  catch (e) { throw new Error("leitor fora do ar"); }
  if (!r.ok) {
    let m = "leitor respondeu " + r.status;
    try { const j = await r.json(); if (j && j.erro) m = j.erro; } catch (e) { /* sem corpo */ }
    throw new Error(m);
  }
  const final = r.headers.get("X-Url-Final") || i.u;
  const origem = r.headers.get("X-Origem") || "pagina";
  const html = await r.text();
  await carregarDefuddle();
  const doc = new DOMParser().parseFromString(html, "text/html");
  const bs = doc.createElement("base"); bs.href = final; doc.head.prepend(bs);
  let res;
  try { res = new window.Defuddle(doc, { markdown: true, url: final }).parse(); }
  catch (e) { throw new Error("extração falhou"); }
  const md = String((res && res.content) || "").trim();
  if (!md) throw new Error("extração vazia");
  return { texto: cabecalho(i, res) + md + "\n", chars: md.length, origem };
}
// Monta a nota; nunca lança. aviso != "" quando caiu para o resumo ou veio curto.
async function montarNota(i) {
  try {
    const n = await notaCompleta(i);
    let aviso = "";
    if (n.chars < 1500 && (n.origem === "feed" || /(^|\.)medium\.com$/i.test(new URL(i.u).hostname))) aviso = "O texto veio curto: pode ser post só para membros.";
    return { texto: n.texto, aviso, completa: true };
  } catch (e) {
    return { texto: nota(i), aviso: "Não consegui ler a página (" + e.message + "). Enviei só o resumo; para o texto inteiro, abra o original e use o Web Clipper.", completa: false };
  }
}
function obsUrl(i) {
  return "obsidian://new?vault=" + encodeURIComponent(ST.vault || "OBSIDIAN") + "&file=" + encodeURIComponent("Clippings/" + nomeArquivo(i.t)) + "&clipboard";
}
// Copia a nota (completa se possível). No mesmo gesto do clique, para o navegador aceitar a cópia assíncrona.
async function copiarNota(i) {
  let res = null;
  const prom = montarNota(i).then(r => { res = r; return r; });
  if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": prom.then(r => new Blob([r.texto], { type: "text/plain" })) })]);
  } else {
    await prom;
    await navigator.clipboard.writeText(res.texto);
  }
  return res || await prom;
}
async function acao(btn, i, abrir) {
  const rot = btn.dataset.rot || btn.textContent;
  btn.dataset.rot = rot; btn.disabled = true; btn.textContent = "Lendo a página…";
  try {
    const r = await copiarNota(i);
    if (abrir) { const u = obsUrl(i); window.garimpoUltimaUrl = u; location.href = u; }
    aviso(r.aviso || (abrir ? "Nota enviada ao Obsidian." : "Nota copiada."), null);
  } catch (e) { aviso("Não foi possível copiar a nota.", null); }
  btn.disabled = false; btn.textContent = rot;
}
window.garimpoMontarNota = id => { const i = byId.get(id); return i ? montarNota(i).then(r => ({ ...r, url: obsUrl(i) })) : Promise.reject(new Error("item inexistente")); };

// ---- diálogos e aviso ----
const dlgs = ["dlgF", "dlgC"];
const algumAberto = () => dlgs.some(d => !$(d).hidden);
const fechar = () => dlgs.forEach(d => { $(d).hidden = true; });
function abrirFontes() {
  const ok = D.fontes.filter(f => f.ok).length;
  $("dlgFP").textContent = ok + " de " + D.fontes.length + " fontes responderam na última coleta.";
  $("ftb").innerHTML = D.fontes.slice().sort((a, b) => (a.ok - b.ok) || a.nome.localeCompare(b.nome, "pt-BR")).map(f => '<tr><td><b>' + esc(f.nome) + "</b>" + (f.erro ? '<span class="url">' + esc(f.erro) + "</span>" : "") + '</td><td><span class="pill ' + (f.ok ? "p-ok" : "p-no") + '">' + (f.ok ? "ok" : "erro") + '</span></td><td class="num">' + esc(f.itens) + "</td><td>" + (f.ultimo ? esc(rel(Date.parse(f.ultimo))) : "—") + "</td></tr>").join("");
  $("dlgF").hidden = false; $("dlgFX").focus();
}
let toastTimer = null, desfazer = null;
function aviso(txt, undo, rotulo) {
  $("toastT").textContent = txt; $("toastU").textContent = rotulo || "Desfazer"; $("toastU").hidden = !undo; desfazer = undo; $("toast").hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $("toast").hidden = true; desfazer = null; }, 6000);
}
function marcarLista() {
  const ids = cur.filter(i => !ST.read[i.id]).map(i => i.id);
  if (!ids.length) { aviso("Nada a marcar: tudo aqui já está lido.", null); return; }
  const t = Date.now();
  for (const id of ids) ST.read[id] = t;
  tocar(ids); draw();
  aviso(ids.length + (ids.length === 1 ? " post marcado como lido." : " posts marcados como lidos."), () => { for (const id of ids) delete ST.read[id]; tocar(ids); draw(); });
}

// ---- sincronia entre aparelhos ----
const infoDe = i => (i.stub ? Object.assign({ t: i.t, u: i.u, sn: i.sn, d: i.d, g: [] }, ST.info[i.id] || {}) : { t: i.t, u: i.u, s: i.s, sn: nomeFonte(i), d: i.d, g: i.g || [] });
function tocar(ids) {
  const t = Date.now();
  for (const id of ids) {
    ST.em[id] = t; ST.pend[id] = 1;
    const i = getItem(id); if (i) ST.info[id] = infoDe(i);
  }
  save(); agendar();
}
const SY = { timer: null, busy: false };
function agendar() { if (!ST.sync.chave) return; clearTimeout(SY.timer); SY.timer = setTimeout(() => sincronizar(), 2000); }
function marcaDe(id) {
  const f = ST.info[id] || {}, st = ST.star[id] || {};
  return { id, lido: ST.read[id] ? 1 : 0, fav: ST.star[id] ? 1 : 0, descarte: ST.desc[id] ? 1 : 0, em: ST.em[id] || Date.now(),
    t: f.t || st.t || null, u: f.u || st.u || null, s: f.s || null, sn: f.sn || st.s || null, d: f.d || st.d || null, g: Array.isArray(f.g) ? f.g.slice(0, 10) : [] };
}
function empurrarTudo() {
  for (const id of new Set([...Object.keys(ST.read), ...Object.keys(ST.star), ...Object.keys(ST.desc)])) {
    if (!ST.em[id]) ST.em[id] = ST.desc[id] || ST.read[id] || Date.now();
    ST.pend[id] = 1;
    if (!ST.info[id]) { const i = getItem(id); if (i) ST.info[id] = infoDe(i); }
  }
  save();
}
function mesclar(marcas) {
  let mudou = false;
  for (const m of marcas) {
    if (!m || typeof m.id !== "string") continue;
    const loc = ST.em[m.id];
    if (loc && !(m.em > loc)) continue;
    if (m.lido) ST.read[m.id] = m.em; else delete ST.read[m.id];
    if (m.fav) ST.star[m.id] = { t: m.t || "", u: m.u || "", s: m.sn || "", d: m.d || "" }; else delete ST.star[m.id];
    if (m.descarte) ST.desc[m.id] = m.em; else delete ST.desc[m.id];
    ST.em[m.id] = m.em; delete ST.pend[m.id];
    ST.info[m.id] = { t: m.t || "", u: m.u || "", s: m.s || "", sn: m.sn || "", d: m.d || "", g: Array.isArray(m.g) ? m.g : [] };
    mudou = true;
  }
  return mudou;
}
async function sincronizar() {
  if (!ST.sync.chave || SY.busy) return;
  const base = leitorUrl();
  if (!base) { ST.sync.erro = "endereço do leitor em branco"; save(); drawSync(); return; }
  SY.busy = true; clearTimeout(SY.timer);
  const ids = Object.keys(ST.pend).slice(0, 2000);
  const env = {}; for (const id of ids) env[id] = ST.em[id];
  let sobra = false;
  try {
    const r = await fetch(base + "/sync", { method: "POST", headers: { "Content-Type": "application/json", "Authorization": "Bearer " + ST.sync.chave }, body: JSON.stringify({ desde: ST.sync.desde ? Math.max(0, ST.sync.desde - 300000) : 0, marcas: ids.map(marcaDe) }) });
    if (r.status === 401) throw new Error("chave recusada");
    if (r.status === 403) throw new Error("origem recusada");
    if (!r.ok) throw new Error("HTTP " + r.status);
    const d = await r.json();
    for (const id of ids) if (ST.em[id] === env[id]) delete ST.pend[id];
    const mudou = mesclar(Array.isArray(d.marcas) ? d.marcas : []);
    ST.sync.desde = Number(d.agora) || ST.sync.desde; ST.sync.ultima = Date.now(); ST.sync.erro = "";
    sobra = Object.keys(ST.pend).length > 0;
    save();
    if (mudou && D) { calcular(); if (S.sel && !getItem(S.sel)) S.sel = null; draw(); }
  } catch (e) {
    ST.sync.erro = e && e.message && !/fetch|network|load failed/i.test(e.message) ? e.message : "sem conexão"; save();
  }
  SY.busy = false; drawSync();
  if (sobra) agendar();
}
function drawSync() {
  const el = $("syncE"); if (!el) return;
  const ligada = !!ST.sync.chave;
  el.textContent = !ligada ? "Desligada: abra o link de ativação" : ST.sync.erro ? "Erro: " + ST.sync.erro : ST.sync.ultima ? "Ligada · última às " + hhmm(ST.sync.ultima) : "Ligada · ainda não sincronizou";
  $("syncB").hidden = !ligada; $("syncX").hidden = !ligada;
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") sincronizar(); });
// Janela que volta ao foco ou à rede também sincroniza; o "desde" relê 5 min para não perder marca gravada em outro aparelho no mesmo instante.
addEventListener("focus", () => sincronizar());
addEventListener("storage", e => {
  if (e.key !== KEY) return;
  lerEstado();
  if (D) { calcular(); if (S.sel && !getItem(S.sel)) S.sel = null; draw(); }
  drawSync();
});
addEventListener("online", () => sincronizar());
setInterval(() => { if (document.visibilityState === "visible") sincronizar(); }, 120000);

// ---- eventos ----
side.addEventListener("click", e => {
  const b = e.target.closest(".nv"); if (!b) return;
  S.f = [b.dataset.k, b.dataset.v]; app.classList.remove("reading");
  const a = pool(); if (a.length && !a.some(i => i.id === S.sel)) S.sel = a[0].id;
  draw(); list.scrollTop = 0;
});
list.addEventListener("click", e => {
  const s = e.target.closest("[data-star]"); if (s) { toggleStar(s.dataset.star); return; }
  const o = e.target.closest("[data-open]"); if (o) open(o.dataset.open, true);
});
read.addEventListener("click", e => {
  const t = e.target.closest("button,a"); if (!t) return;
  if (t.id === "orig") { if (S.sel && !ST.read[S.sel]) { ST.read[S.sel] = Date.now(); tocar([S.sel]); setTimeout(draw, 0); } return; }
  if (t.dataset.back) { app.classList.remove("reading"); return; }
  if (t.dataset.star) { toggleStar(t.dataset.star); return; }
  if (t.dataset.unread) { toggleRead(t.dataset.unread); return; }
  if (t.dataset.desc) { descartar(t.dataset.desc); return; }
  if (t.dataset.copy) { const i = getItem(t.dataset.copy); if (i) acao(t, i, false); return; }
  if (t.dataset.obs) { const i = getItem(t.dataset.obs); if (i) acao(t, i, true); }
});
$("q").addEventListener("input", e => { S.q = e.target.value; drawList(); });
$("fontesB").addEventListener("click", () => { if (D) abrirFontes(); });
$("cfgB").addEventListener("click", () => { $("vault").value = ST.vault; $("leitor").value = ST.leitor || ""; $("leitor").placeholder = (window.GARIMPO_CONFIG && window.GARIMPO_CONFIG.leitor) || ""; drawSync(); $("dlgC").hidden = false; $("vault").focus(); });
$("syncB").addEventListener("click", () => { sincronizar(); });
$("syncX").addEventListener("click", () => { ST.sync = { chave: "", desde: 0, ultima: 0, erro: "" }; clearTimeout(SY.timer); save(); drawSync(); });
$("vault").addEventListener("input", e => { ST.vault = e.target.value.trim() || "OBSIDIAN"; save(); drawRead(); });
$("leitor").addEventListener("input", e => { ST.leitor = e.target.value.trim(); save(); });
$("dlgFX").addEventListener("click", fechar);
$("dlgCX").addEventListener("click", fechar);
for (const d of dlgs) $(d).addEventListener("click", e => { if (e.target.id === d) fechar(); });
$("toastU").addEventListener("click", () => { if (desfazer) desfazer(); desfazer = null; $("toast").hidden = true; clearTimeout(toastTimer); });

document.addEventListener("keydown", e => {
  if (algumAberto()) { if (e.key === "Escape") fechar(); return; }
  const tg = e.target.tagName;
  if (tg === "INPUT" || tg === "TEXTAREA") { if (e.key === "Escape") e.target.blur(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey || !D) return;
  const ix = cur.findIndex(i => i.id === S.sel);
  if (e.key === "j" || e.key === "k") {
    if (!cur.length) return; e.preventDefault();
    const n = e.key === "j" ? Math.min(cur.length - 1, ix + 1) : Math.max(0, ix < 0 ? 0 : ix - 1);
    open(cur[n].id, false);
  } else if (e.key === "s" && S.sel) toggleStar(S.sel);
  else if (e.key === "m" && S.sel) toggleRead(S.sel);
  else if (e.key === "x" && S.sel) descartar(S.sel);
  else if (e.key === "v") { const a = $("orig"); if (a) a.click(); }
  else if (e.key === "o" || (e.key === "Enter" && tg !== "BUTTON" && tg !== "A")) { if (S.sel) { e.preventDefault(); app.classList.add("reading"); } }
  else if (e.key === "/") { e.preventDefault(); $("q").focus(); }
  else if (e.key === "A") { e.preventDefault(); marcarLista(); }
  else if (e.key === "Escape") app.classList.remove("reading");
});

// ---- carga ----
async function carregar() {
  list.innerHTML = '<p class="loading">Carregando os posts…</p>';
  try {
    const r = await fetch("data/items.json", { cache: "no-cache" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    preparar(await r.json());
  } catch (err) {
    list.innerHTML = '<p class="err">Não foi possível carregar os posts (' + esc(err.message) + ').</p><p class="empty"><button class="btn" id="retry" type="button">Tentar de novo</button></p>';
    $("hora").textContent = "Sem dados";
    $("retry").addEventListener("click", carregar);
    return;
  }
  drawStat();
  if (ativou) { empurrarTudo(); aviso("Sincronia ligada neste aparelho.", null); }
  const a = pool(); S.sel = a.length ? a[0].id : null;
  draw(); drawSync();
  sincronizar();
}
carregar();
let versaoAvisada = false;
if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", e => {
  if (!e.data || e.data.tipo !== "nova-versao" || versaoAvisada) return;
  versaoAvisada = true;
  aviso("Versão nova do Garimpo.", () => location.reload(), "Atualizar");
});
if ("serviceWorker" in navigator) navigator.serviceWorker.ready.then(reg => {
  // a mensagem do SW pode sair antes de este script ouvir: pergunta de novo depois de a rede responder
  for (const ms of [0, 2500]) setTimeout(() => { if (reg.active) reg.active.postMessage({ tipo: "perguntar" }); }, ms);
});
})();
