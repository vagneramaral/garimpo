#!/usr/bin/env python
"""Garimpo: coleta feeds de blogs de tecnologia, pontua e grava site/data/items.json."""
import calendar
import hashlib
import html as htmllib
import json
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qsl, quote, urlencode, urlsplit, urlunsplit

import feedparser
import requests
import warnings

import yaml
from bs4 import BeautifulSoup, MarkupResemblesLocatorWarning

warnings.filterwarnings("ignore", category=MarkupResemblesLocatorWarning)

RAIZ = Path(__file__).resolve().parent
UA = {"User-Agent": "Mozilla/5.0 (compatible; garimpo/1.0)"}
TIMEOUT = 20
JANELA_DIAS = 30
ESTADO_DIAS = 35
CORTE = 45
TOPN = 10
MEIA_VIDA = 3
MAX_NOVOS_HTML = 15
MAX_PAGINAS_RESUMO = 25
GENERICO_MIN_URLS = 3
MAX_HN = 60
HN_CACHE_S = 6 * 3600
RESUMO_MAX = 320

MEDIUM_HOSTS = {
    "towardsdev.com": "Towards Dev",
    "towardsdatascience.com": "Towards Data Science",
    "betterprogramming.pub": "Better Programming",
    "levelup.gitconnected.com": "Level Up Coding",
    "blog.devgenius.io": "Dev Genius",
    "python.plainenglish.io": "Python in Plain English",
    "javascript.plainenglish.io": "JavaScript in Plain English",
    "ai.plainenglish.io": "AI in Plain English",
    "medium.datadriveninvestor.com": "DataDrivenInvestor",
    "pub.towardsai.net": "Towards AI",
    "generativeai.pub": "Generative AI",
    "bootcamp.uxdesign.cc": "UX Collective Bootcamp",
}
PARAMS_LIXO = {"source", "ref", "gi"}
GENERICAS = ("anthropic is an ai safety and research company",)

STOP = set("""a an and are as at be but by for from has have how in into is it its of on or our that the their
this to was we what when where which who why will with you your all can not more new now use using via about
after again also been being both do does each get got had here just like make more most much no off only other
out over own same so some such than then there these they those through too up very were while would
o os um uma uns umas de do da dos das em no na nos nas por para com sem sobre entre e ou mas que como
se ao aos à às pelo pela pelos pelas seu sua seus suas nosso nossa mais menos já foi são ser está estão""".split())

_lock = threading.Lock()


def agora():
    return datetime.now(timezone.utc)


def iso(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


# ----------------------------------------------------------------- URL

def eh_medium(host):
    host = host.lower()
    return host == "medium.com" or host.endswith(".medium.com") or host in MEDIUM_HOSTS


def normalizar_url(url, forcar_sem_query=False):
    p = urlsplit(url.strip())
    host = (p.hostname or "").lower()
    if p.port and p.port not in (80, 443):
        host = f"{host}:{p.port}"
    scheme = (p.scheme or "https").lower()
    if forcar_sem_query or eh_medium(p.hostname or ""):
        query = ""
    else:
        q = [(k, v) for k, v in parse_qsl(p.query, keep_blank_values=True)
             if not k.lower().startswith("utm_") and k.lower() not in PARAMS_LIXO]
        query = urlencode(q)
    return urlunsplit((scheme, host, p.path, query, ""))


def id_de(url_norm):
    return hashlib.sha1(url_norm.encode("utf-8")).hexdigest()[:12]


# ----------------------------------------------------------------- texto

FOTO_RE = re.compile(r"\b(?:photo|image|imagem|foto)\s+(?:by|de|por)\b[^.]*?\b(?:on|no|em)\s+(?:unsplash|pexels|pixabay)\b", re.I)
AUTOR_RE = re.compile(r"^(?:written\s+)?by\b|^co-?authors?\b|^co-?authored\b|^authors?\s*:|^texto escrito\b|^por\s+[A-ZÀ-Ú]", re.I)
CARGO_RE = re.compile(r"\b(?:engineer|scientist|manager|director|lead|head|architect|analyst|engenheir[oa]|cientista)\b", re.I)
BLOCOS = ["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote"]


def limpar_html(texto, titulo=None):
    """Texto limpo de um trecho HTML. Tira figura e legenda, o título repetido e a linha de autoria do começo."""
    if not texto:
        return ""
    soup = BeautifulSoup(texto, "html.parser")
    for el in soup.find_all(["figure", "figcaption", "img", "script", "style"]):
        el.decompose()
    blocos = [b for b in soup.find_all(BLOCOS) if not b.find_parent(BLOCOS)]
    if blocos:
        partes = []
        tit = (titulo or "").strip().lower().rstrip(".")
        for i, b in enumerate(blocos):
            t = re.sub(r"\s+", " ", htmllib.unescape(b.get_text(" "))).strip()
            if not t:
                continue
            if i < 4 and tit and t.lower().rstrip(".") == tit:
                continue
            if i < 4 and len(t) < 400 and (AUTOR_RE.search(t) or ("|" in t and CARGO_RE.search(t))):
                continue
            partes.append(t)
        s = " ".join(partes)
    else:
        s = htmllib.unescape(soup.get_text(" "))
    s = FOTO_RE.sub("", s)
    return re.sub(r"\s+", " ", s).strip()


def limpar_resumo(texto, titulo=None):
    s = limpar_html(texto, titulo)
    s = re.sub(r"Continue reading on .*?»", "", s, flags=re.I)
    s = re.sub(r"The post .*? appeared first on .*?(?:\.|$)", "", s, flags=re.I)
    s = re.sub(r"\s+", " ", s).strip()
    if len(s) > RESUMO_MAX:
        corte = s[:RESUMO_MAX]
        if " " in corte:
            corte = corte.rsplit(" ", 1)[0]
        s = corte.rstrip(" ,;:.-–—") + "…"
    return s or None


def generica(desc, extras=()):
    d = (desc or "").strip().lower()
    return not d or any(d.startswith(g.lower()) for g in tuple(GENERICAS) + tuple(x for x in extras if x))


# ----------------------------------------------------------------- perfil

def _frase_re(frase):
    partes = re.split(r"[\s\-]+", frase.strip())
    corpo = r"[\s\-]+".join(re.escape(x) for x in partes if x)
    return re.compile(r"(?<!\w)" + corpo + r"(?!\w)", re.I)


class Perfil:
    def __init__(self, d):
        self.temas = {k: {"nome": v["nome"], "res": [_frase_re(p) for p in v["palavras"]]}
                      for k, v in d["temas"].items()}
        # interesse = rótulo -> peso, ou rótulo -> {peso, termos}; cada rótulo conta uma vez só
        self.interesses = []
        for k, v in d["interesses"].items():
            peso, termos = (float(v["peso"]), v.get("termos") or [k]) if isinstance(v, dict) else (float(v), [k])
            self.interesses.append((k, [_frase_re(t) for t in termos], peso))
        pen = d["penalidades"]
        self.pen_corp = pen["corporativo"]
        self.pen_intro = pen["introdutorio"]
        self.pen_fora = pen["fora_do_tema"]
        self.cats_corp = {c.lower() for c in pen["categorias_corporativas"]}
        self.tit_corp = [(re.compile(r, re.I), m) for r, m in pen["titulos_corporativos"]]
        self.intro_ini = [x.lower() for x in pen["introdutorio_inicio"]]
        self.intro_cont = [_frase_re(x) for x in pen["introdutorio_contem"]]


def calc_tema(titulo, resumo, cats, perfil):
    """Devolve (g, m, x): temas casados, nota de tema e texto dos interesses."""
    rest = " ".join([resumo or ""] + list(cats or []))
    g = []
    for tid, t in perfil.temas.items():
        n_t = sum(1 for r in t["res"] if r.search(titulo))
        n_r = sum(1 for r in t["res"] if r.search(rest))
        if n_t >= 1 or n_r >= 2:
            g.append(tid)
    casados = []
    for nome, rxs, peso in perfil.interesses:
            no_tit = any(r.search(titulo) for r in rxs)
            if no_tit or any(r.search(rest) for r in rxs):
                casados.append((nome, peso * (1.5 if no_tit else 1.0)))
    # descarta interesse contido em outro mais forte já casado ("claude" em "claude code")
    def contido(a, b):
        ta, tb = re.split(r"[\s\-]+", a), re.split(r"[\s\-]+", b)
        return a != b and len(ta) < len(tb) and any(tb[i:i + len(ta)] == ta for i in range(len(tb) - len(ta) + 1))
    nomes = [n for n, _ in casados]
    casados = [(n, v) for n, v in casados if not any(contido(n, o) for o in nomes)]
    casados.sort(key=lambda x: -x[1])
    m = min(35.0, 8 * min(2, len(g)) + sum(v for _, v in casados))
    m = round(m, 1)
    if casados:
        x = ", ".join(n for n, _ in casados[:4])
    elif g:
        x = ", ".join(perfil.temas[t]["nome"] for t in g)
    else:
        x = "nenhum tema seu"
    return g, m, x


def penalidade(titulo, cats, g, perfil):
    """Devolve (p, w): a maior penalidade aplicável e o motivo."""
    cand = []
    marc = [c for c in (cats or []) if c.strip().lower() in perfil.cats_corp]
    motivo = None
    if marc:
        motivo = "o feed marca " + " e ".join(dict.fromkeys(marc))
    else:
        for rx, m in perfil.tit_corp:
            if rx.search(titulo):
                motivo = m
                break
    if motivo:
        cand.append((perfil.pen_corp, "Anúncio corporativo: " + motivo))
    tl = titulo.strip().lower()
    if any(tl.startswith(i) for i in perfil.intro_ini) or any(r.search(titulo) for r in perfil.intro_cont):
        cand.append((perfil.pen_intro, "Introdutório"))
    if not g:
        cand.append((perfil.pen_fora, "Fora dos seus temas"))
    if not cand:
        return 0, None
    return min(cand, key=lambda c: c[0])


# ----------------------------------------------------------------- agrupamento

def tokens(titulo):
    t = re.findall(r"[a-z0-9à-ÿ]+", titulo.lower())
    return [x for x in t if x not in STOP]


def _trigramas(tk):
    return {tuple(tk[i:i + 3]) for i in range(len(tk) - 2)}


def mesmo_assunto(ta, tb):
    if _trigramas(ta) & _trigramas(tb):
        return True
    sa, sb = set(ta), set(tb)
    if not sa or not sb:
        return False
    return len(sa & sb) / len(sa | sb) >= 0.6


def agrupar(itens):
    """itens: lista de dicts com 's' (fonte) e 't'. Devolve grupos (listas de índices), só com 2+ fontes."""
    n = len(itens)
    pai = list(range(n))

    def achar(i):
        while pai[i] != i:
            pai[i] = pai[pai[i]]
            i = pai[i]
        return i
    tk = [tokens(i["t"]) for i in itens]
    for i in range(n):
        for j in range(i + 1, n):
            if itens[i]["s"] != itens[j]["s"] and mesmo_assunto(tk[i], tk[j]):
                pai[achar(i)] = achar(j)
    grupos = {}
    for i in range(n):
        grupos.setdefault(achar(i), []).append(i)
    return [g for g in grupos.values() if len({itens[i]["s"] for i in g}) >= 2]


# ----------------------------------------------------------------- rede

def baixar(url, **kw):
    return requests.get(url, headers=UA, timeout=TIMEOUT, **kw)


def meta_desc(soup, extras=(), titulo=None):
    for attrs in ({"property": "og:description"}, {"name": "description"}):
        m = soup.find("meta", attrs=attrs)
        if m and m.get("content") and not generica(m["content"], extras):
            r = limpar_resumo(m["content"], titulo)
            if r:
                return r
    return None


def primeiro_paragrafo(soup, titulo=None, extras=()):
    corpo = soup.find("article") or soup.find("main") or soup
    for p in corpo.find_all("p"):
        t = limpar_html(p.get_text(" "), titulo)
        if len(t) >= 80 and not AUTOR_RE.search(t) and not generica(t, extras):
            return limpar_resumo(t, titulo)
    return None


def resumo_da_pagina(soup, titulo=None, extras=()):
    """og:description, depois meta description, depois o 1º parágrafo do article/main (80+ caracteres)."""
    return meta_desc(soup, extras, titulo) or primeiro_paragrafo(soup, titulo, extras)


def texto_generico(cache, fonte_de_url, minimo=GENERICO_MIN_URLS):
    """Textos que se repetem em `minimo`+ URLs da mesma fonte são descrição genérica do site."""
    conta = {}
    for u, txt in cache.items():
        if txt:
            conta.setdefault((fonte_de_url.get(u), txt), set()).add(u)
    return {k for k, us in conta.items() if k[0] is not None and len(us) >= minimo}


def data_publicacao(texto_ou_soup):
    """Data de publicação: aceita ISO com hora, AAAA-M-D (sem zero) e meta article:published_time."""
    soup = texto_ou_soup if hasattr(texto_ou_soup, "find_all") else BeautifulSoup(texto_ou_soup, "html.parser")
    html = str(soup)
    cand = []
    m = re.search(r'datePublished\\?"\s*:\s*\\?"([^"\\]+)', html)
    if m:
        cand.append(m.group(1))
    meta = soup.find("meta", property="article:published_time")
    if meta and meta.get("content"):
        cand.append(meta["content"])
    cand += [e["data-published-date"] for e in soup.find_all(attrs={"data-published-date": True})]
    cand += [t.get("datetime") for t in soup.find_all("time") if t.get("datetime")]
    m2 = re.search(r'dateTime="([^"]+)"', html)
    if m2:
        cand.append(m2.group(1))
    for c in cand:
        c = c.strip()
        mm = re.fullmatch(r"(\d{4})-(\d{1,2})-(\d{1,2})", c)
        try:
            if mm:
                return datetime(int(mm.group(1)), int(mm.group(2)), int(mm.group(3)), tzinfo=timezone.utc)
            dt = parse_iso(c) if "T" in c else datetime.fromisoformat(c).replace(tzinfo=timezone.utc)
            return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
        except ValueError:
            continue
    return None


def titulo_publicacao_medium(url, autor):
    p = urlsplit(url)
    host = (p.hostname or "").lower()
    if host in MEDIUM_HOSTS:
        return MEDIUM_HOSTS[host]
    partes = [x for x in p.path.split("/") if x]
    if host == "medium.com" and partes:
        if partes[0].startswith("@"):
            return autor or partes[0][1:].replace("-", " ").title()
        return partes[0].replace("-", " ").title()
    if host.endswith(".medium.com"):
        return host[: -len(".medium.com")].replace("-", " ").title()
    return host.removeprefix("www.").split(".")[0].replace("-", " ").title()


def coletar_rss(fonte):
    r = baixar(fonte["url"])
    r.raise_for_status()
    d = feedparser.parse(r.content)
    if not d.entries and d.bozo:
        raise ValueError("feed inválido: " + str(d.bozo_exception)[:80])
    medium_feed = "medium.com/feed" in fonte["url"]
    out = []
    for e in d.entries:
        link = e.get("link")
        titulo = limpar_html(e.get("title", ""))
        if not link or not titulo:
            continue
        data = None
        for k in ("published_parsed", "updated_parsed"):
            if e.get(k):
                data = datetime.fromtimestamp(calendar.timegm(e[k]), timezone.utc)
                break
        corpo = e.get("summary") or (e.get("content") or [{}])[0].get("value") or ""
        out.append({
            "t": titulo, "u": link, "d": data, "r": limpar_resumo(corpo, titulo),
            "cats": [t.get("term", "") for t in e.get("tags", []) if t.get("term")],
            "autor": e.get("author"), "sem_query": medium_feed,
        })
    return out, len(d.entries)


FEEDLY_URL = "https://cloud.feedly.com/v3/streams/contents"


def itens_feedly(dados, palavra_chave=None):
    """Converte a resposta do Feedly na mesma estrutura de coletar_rss."""
    out = []
    for it in dados.get("items") or []:
        alt = it.get("alternate") or []
        link = alt[0].get("href") if alt and isinstance(alt[0], dict) else None
        titulo = limpar_html(it.get("title", ""))
        if not link or not titulo:
            continue
        kws = it.get("keywords") or []
        if palavra_chave and palavra_chave not in kws:
            continue
        data = None
        if isinstance(it.get("published"), (int, float)):
            data = datetime.fromtimestamp(it["published"] / 1000, timezone.utc)
        corpo = (it.get("summary") or it.get("content") or {}).get("content") or ""
        out.append({
            "t": titulo, "u": link, "d": data, "r": limpar_resumo(corpo, titulo),
            "cats": list(kws), "autor": it.get("author"), "sem_query": False,
        })
    return out


def coletar_feedly(fonte):
    url = FEEDLY_URL + "?count=50&streamId=" + quote(fonte["stream"], safe="")
    r = baixar(url)
    r.raise_for_status()
    try:
        dados = r.json()
    except ValueError as ex:
        raise ValueError("JSON inválido do Feedly") from ex
    if not isinstance(dados, dict):
        raise ValueError("resposta inesperada do Feedly")
    return itens_feedly(dados, fonte.get("palavra_chave")), len(dados.get("items") or [])


def _slug_categoria(a, slug, excluir):
    if slug in excluir:
        return True
    txt = a.get_text(" ", strip=True).lower().replace(" ", "-")
    classes = a.get("class") or []
    return txt == slug and len(classes) == 1 and classes[0].endswith("_link")


def ler_artigo_anthropic(url, fonte, contadores):
    r = baixar(url)
    r.raise_for_status()
    with _lock:
        contadores["paginas_anthropic"] += 1
        contadores["paginas"] += 1
    soup = BeautifulSoup(r.text, "html.parser")
    og = soup.find("meta", property="og:title")
    titulo = limpar_html(og["content"]) if og and og.get("content") else limpar_html(soup.title.string if soup.title else "")
    data = data_publicacao(soup)
    resumo = primeiro_paragrafo(soup, None, (fonte.get("descricao_generica") or "",))
    return {"t": titulo, "u": url, "d": data, "r": resumo, "cats": [], "autor": None, "sem_query": False}


def coletar_html(fonte, estado, contadores, vistos_antes):
    r = baixar(fonte["url"])
    r.raise_for_status()
    soup = BeautifulSoup(r.text, "html.parser")
    padrao = re.compile(fonte["padrao_link"])
    excluir = set(fonte.get("excluir_slugs") or [])
    links, cat = [], set()
    for a in soup.find_all("a", href=True):
        h = a["href"].split("#")[0].split("?")[0]
        if h.startswith(fonte["base"]):
            h = h[len(fonte["base"]):]
        if not padrao.match(h):
            continue
        slug = h.rsplit("/", 1)[-1]
        if _slug_categoria(a, slug, excluir):
            cat.add(h)
            continue
        links.append(h)
    links = [h for h in dict.fromkeys(links) if h not in cat]
    total = len(links)
    vistos = estado.setdefault("vistos", {})
    novos = []
    for h in links:
        url = normalizar_url(fonte["base"] + h)
        if id_de(url) not in vistos_antes:
            novos.append(url)
    out = []
    for url in novos[:MAX_NOVOS_HTML]:
        if id_de(url) in vistos_antes:  # salvaguarda: nunca deve ocorrer
            contadores["relidas"] += 1
        try:
            it = ler_artigo_anthropic(url, fonte, contadores)
        except Exception as ex:  # página com erro: tenta de novo na próxima rodada
            print(f"  aviso: {url}: {str(ex)[:80]}", file=sys.stderr)
            continue
        vistos[id_de(url)] = iso(agora())
        if it["d"] is None:
            continue  # artigo sem data é descartado
        out.append(it)
    return out, total


# ----------------------------------------------------------------- pontuação

def nota_base(it, tiers):
    return tiers[it["tier"]]["peso"] + it["m"] + it["p"]


def principal(membros, tiers, oficiais):
    """Card principal do grupo: a fonte oficial (quem anunciou) vem antes de quem comenta; depois, a maior nota."""
    return max(membros, key=lambda x: (x["s"] in oficiais, nota_base(x, tiers), x["d"]))


def consultar_hn(url_norm):
    r = requests.get("https://hn.algolia.com/api/v1/search",
                     params={"query": url_norm, "restrictSearchableAttributes": "url", "tags": "story"},
                     headers=UA, timeout=TIMEOUT)
    r.raise_for_status()
    melhor = None
    for h in r.json().get("hits", []):
        if h.get("url") and normalizar_url(h["url"]) == url_norm:
            if melhor is None or (h.get("points") or 0) > melhor[0]:
                melhor = (h.get("points") or 0, h.get("objectID"))
    return melhor


def pontos_hn(p):
    return 15 if p >= 200 else 10 if p >= 50 else 5 if p >= 10 else 0


# ----------------------------------------------------------------- principal

def carregar_estado():
    f = RAIZ / "data" / "estado.json"
    if f.exists():
        try:
            e = json.loads(f.read_text(encoding="utf-8"))
        except ValueError:
            e = {}
    else:
        e = {}
    e.setdefault("itens", {})
    e.setdefault("hn", {})
    e.setdefault("fontes", {})
    e.setdefault("vistos", {})
    e.setdefault("resumos", {})
    e.setdefault("genericos", [])
    return e


def main():
    t0 = time.time()
    agora_ = agora()
    cfg = yaml.safe_load((RAIZ / "fontes.yml").read_text(encoding="utf-8"))
    perfil_d = yaml.safe_load((RAIZ / "perfil.yml").read_text(encoding="utf-8"))
    perfil = Perfil(perfil_d)
    tiers = cfg["tiers"]
    fontes = cfg["fontes"]
    por_id = {f["id"]: f for f in fontes}
    estado = carregar_estado()
    contadores = {"paginas_resumo": 0, "paginas": 0, "paginas_anthropic": 0, "relidas": 0, "hn": 0}

    # 1) coleta em paralelo
    # snapshot: listagens que repetem URL não dependem de qual thread chega primeiro (a fusão segue o fontes.yml)
    vistos_antes = frozenset(estado["vistos"])

    def tarefa(f):
        try:
            if f["tipo"] == "rss":
                ents, n = coletar_rss(f)
            elif f["tipo"] == "feedly":
                ents, n = coletar_feedly(f)
            else:
                ents, n = coletar_html(f, estado, contadores, vistos_antes)
            return f, ents, n, None
        except Exception as ex:
            return f, [], 0, (type(ex).__name__ + ": " + str(ex))[:140]

    with ThreadPoolExecutor(8) as ex:
        resultados = list(ex.map(tarefa, fontes))

    # 2) normaliza e funde no estado
    novos_ids = set()
    saude = {}
    for f, ents, n, erro in resultados:
        saude[f["id"]] = (erro, n)
        for e in ents:
            url = normalizar_url(e["u"], e.get("sem_query", False))
            iid = id_de(url)
            if iid in estado["itens"]:
                continue
            d = e["d"]
            if d is not None and d < agora_ - timedelta(days=ESTADO_DIAS):
                continue  # fora da janela do estado
            primeira = agora_
            if d is None or d > agora_ + timedelta(days=1):
                d = primeira
            v = None
            if f["tier"] == "med":
                v = titulo_publicacao_medium(url, e.get("autor"))
            estado["itens"][iid] = {
                "id": iid, "s": f["id"], "t": e["t"], "u": url, "d": iso(d), "r": e["r"],
                "cats": e["cats"], "v": v, "primeira_vez": iso(primeira),
            }
            novos_ids.add(iid)

    # 3) resumo pela página para itens RSS sem resumo (mais recentes primeiro, com cache no estado)
    resumos = estado["resumos"]
    fonte_de_url = {v["u"]: v["s"] for v in estado["itens"].values()}
    sem = sorted([v for v in estado["itens"].values()
                  if not v["r"] and v["u"] not in resumos and por_id.get(v["s"], {}).get("tipo") == "rss"],
                 key=lambda v: v["d"], reverse=True)[:MAX_PAGINAS_RESUMO]

    genericos = {tuple(x) for x in estado["genericos"]}
    paragrafos = {}

    def ler_meta(it):
        try:
            r = requests.get(it["u"], headers=UA, timeout=10)
            r.raise_for_status()
            with _lock:
                contadores["paginas"] += 1
                contadores["paginas_resumo"] += 1
            soup = BeautifulSoup(r.text, "html.parser")
            extras = (por_id[it["s"]].get("descricao_generica") or "",)
            m = meta_desc(soup, extras, it["t"])
            par = primeiro_paragrafo(soup, it["t"], extras)
            return it, m, par
        except Exception:
            return it, False, None  # erro de rede: tenta de novo na próxima rodada
    with ThreadPoolExecutor(8) as ex:
        for it, m, par in ex.map(ler_meta, sem):
            if m is False:
                continue
            paragrafos[it["u"]] = par
            resumos[it["u"]] = m or par or ""
            if m and (it["s"], m) in genericos:
                resumos[it["u"]] = par or ""
    novos_gen = texto_generico(resumos, fonte_de_url)
    for k in novos_gen:
        genericos.add(k)
        for u, txt in list(resumos.items()):
            if (fonte_de_url.get(u), txt) == k:
                resumos[u] = paragrafos.get(u) or ""
    estado["genericos"] = sorted(genericos)
    for v in estado["itens"].values():
        if not v["r"] and resumos.get(v["u"]):
            v["r"] = resumos[v["u"]]
    estado["resumos"] = {u: x for u, x in resumos.items() if u in fonte_de_url}

    # 4) poda do estado e janela de 30 dias
    corte_estado = agora_ - timedelta(days=ESTADO_DIAS)
    estado["itens"] = {k: v for k, v in estado["itens"].items() if parse_iso(v["d"]) >= corte_estado}
    estado["vistos"] = {k: v for k, v in estado["vistos"].items() if parse_iso(v) >= agora_ - timedelta(days=60)}
    janela = agora_ - timedelta(days=JANELA_DIAS)
    itens = [dict(v) for v in estado["itens"].values() if parse_iso(v["d"]) >= janela]

    # 5) temas, nota de tema, penalidade
    for it in itens:
        fonte = por_id.get(it["s"])
        if not fonte:
            continue
        it["tier"] = fonte["tier"]
        it["f"] = tiers[fonte["tier"]]["peso"]
        it["g"], it["m"], it["x"] = calc_tema(it["t"], it["r"], it["cats"], perfil)
        it["p"], it["w"] = penalidade(it["t"], it["cats"], it["g"], perfil)
    itens = [i for i in itens if "tier" in i]

    # 6) agrupamento (últimas 72 h, fontes diferentes)
    for it in itens:
        it["k_agr"] = 0
        it["c"] = []
    recentes = [i for i in itens if parse_iso(i["d"]) >= agora_ - timedelta(hours=72)]
    removidos = set()
    oficiais = {f["id"] for f in fontes if f.get("oficial")}
    for grupo in agrupar(recentes):
        membros = [recentes[i] for i in grupo]
        princ = principal(membros, tiers, oficiais)
        outros = [x for x in membros if x is not princ]
        fontes_extra = {x["s"] for x in outros if x["s"] != princ["s"]}
        princ["k_agr"] = min(14, 7 * len(fontes_extra))
        for x in outros:
            removidos.add(x["id"])
            princ["c"].append(["Também em " + por_id[x["s"]]["nome"], x["t"], x["u"]])
    agrupados = len(removidos)
    itens = [i for i in itens if i["id"] not in removidos]

    # 7) Hacker News (itens com até 3 dias, cache de 6 h, máximo de consultas por rodada)
    candidatos = [i for i in itens if parse_iso(i["d"]) >= agora_ - timedelta(days=3)]
    candidatos.sort(key=lambda x: -(nota_base(x, tiers) + x["k_agr"]))
    ts_agora = agora_.timestamp()
    for it in candidatos:
        c = estado["hn"].get(it["u"])
        if not c or ts_agora - c["ts"] >= HN_CACHE_S:
            if contadores["hn"] >= MAX_HN:
                continue
            contadores["hn"] += 1
            try:
                res = consultar_hn(it["u"])
            except Exception:
                continue
            c = {"pontos": res[0] if res else 0, "id": res[1] if res else None, "ts": ts_agora}
            estado["hn"][it["u"]] = c
        if c["pontos"]:
            it["hn"] = {"pontos": c["pontos"], "url": "https://news.ycombinator.com/item?id=" + str(c["id"])}
    estado["hn"] = {u: c for u, c in estado["hn"].items() if ts_agora - c["ts"] < 5 * 86400}
    for it in itens:
        hn = it.get("hn")
        it["k"] = min(15, it["k_agr"] + (pontos_hn(hn["pontos"]) if hn else 0))

    # 8) filtrados (estimativa com a recência de agora)
    def rc(it):
        return 20 * 0.5 ** ((agora_ - parse_iso(it["d"])).total_seconds() / 86400 / MEIA_VIDA)
    filtrados = sum(1 for i in itens if i["f"] + i["m"] + rc(i) + i["k"] + i["p"] < CORTE)

    # 9) saúde das fontes
    alertas = []
    for f in fontes:
        erro, n = saude[f["id"]]
        st = estado["fontes"].setdefault(f["id"], {"vazias_seguidas": 0, "ultimo_ok": None, "erro": None})
        if erro is None and n == 0:
            erro = "0 entradas"
        if erro:
            st["vazias_seguidas"] += 1
            st["erro"] = erro
        else:
            st["vazias_seguidas"] = 0
            st["erro"] = None
            st["ultimo_ok"] = iso(agora_)
        if st["vazias_seguidas"] >= 3:
            alertas.append(f"{f['nome']}: {st['erro']} há {st['vazias_seguidas']} rodadas")
    (RAIZ / "data" / "alertas.txt").write_text("\n".join(alertas) + ("\n" if alertas else ""), encoding="utf-8")

    # 10) saída
    contagem = {}
    ultimo = {}
    for v in estado["itens"].values():
        if parse_iso(v["d"]) >= janela:
            contagem[v["s"]] = contagem.get(v["s"], 0) + 1
        ultimo[v["s"]] = max(ultimo.get(v["s"], ""), v["d"])
    out_fontes = [{
        "id": f["id"], "nome": f["nome"], "tier": f["tier"],
        "ok": estado["fontes"][f["id"]]["erro"] is None,
        "itens": contagem.get(f["id"], 0), "ultimo": ultimo.get(f["id"]),
        "erro": estado["fontes"][f["id"]]["erro"],
    } for f in fontes]
    out_itens = []
    for it in sorted(itens, key=lambda x: x["d"], reverse=True):
        o = {"id": it["id"], "s": it["s"], "t": it["t"], "u": it["u"], "d": it["d"], "r": it["r"],
             "g": it["g"], "m": it["m"], "x": it["x"], "f": it["f"], "k": it["k"], "p": it["p"], "w": it["w"]}
        if it["c"]:
            o["c"] = it["c"]
        if it.get("hn"):
            o["hn"] = it["hn"]
        if it.get("v"):
            o["v"] = it["v"]
        out_itens.append(o)
    saida = {
        "gerado": iso(agora_), "proxima": iso(agora_ + timedelta(hours=3)),
        "corte": CORTE, "topn": TOPN, "meia_vida_dias": MEIA_VIDA,
        "temas": {k: v["nome"] for k, v in perfil_d["temas"].items()},
        "tiers": {k: [v["nome"], v["peso"]] for k, v in tiers.items()},
        "fontes": out_fontes, "itens": out_itens,
    }
    (RAIZ / "site" / "data").mkdir(parents=True, exist_ok=True)
    (RAIZ / "site" / "data" / "items.json").write_text(
        json.dumps(saida, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    estado_out = {"itens": estado["itens"], "hn": estado["hn"], "fontes": estado["fontes"], "vistos": estado["vistos"], "resumos": estado["resumos"], "genericos": estado["genericos"]}
    (RAIZ / "data" / "estado.json").write_text(
        json.dumps(estado_out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    ok = sum(1 for f in out_fontes if f["ok"])
    print(f"fontes: {ok} ok, {len(out_fontes) - ok} com erro, de {len(out_fontes)}")
    for f in out_fontes:
        if not f["ok"]:
            print(f"  ERRO {f['nome']}: {f['erro']}")
    print(f"itens no JSON: {len(out_itens)}")
    print(f"novos: {len([i for i in novos_ids if i in estado['itens'] and parse_iso(estado['itens'][i]['d']) >= janela])}")
    print(f"filtrados (nota estimada < {CORTE}): {filtrados}")
    print(f"agrupados: {agrupados}")
    print(f"consultas HN: {contadores['hn']}")
    print(f"paginas de artigo lidas: {contadores['paginas']} (resumo: {contadores['paginas_resumo']}, Anthropic: {contadores['paginas_anthropic']}, relidas: {contadores['relidas']})")
    print(f"alertas: {len(alertas)} · {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
