import sys
import unittest
from pathlib import Path

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import coletar as c  # noqa: E402

PERFIL = c.Perfil(yaml.safe_load((Path(__file__).resolve().parent.parent / "perfil.yml").read_text(encoding="utf-8")))


class NormalizarUrl(unittest.TestCase):
    def test_medium_remove_query_inteira(self):
        u = "https://Medium.com/snowflake/algo-abc123?source=rss------snowflake-0#frag"
        self.assertEqual(c.normalizar_url(u), "https://medium.com/snowflake/algo-abc123")

    def test_publicacao_hospedada_no_medium(self):
        self.assertEqual(c.normalizar_url("https://towardsdev.com/x-1?gi=abc&source=rss"), "https://towardsdev.com/x-1")

    def test_utm_e_parametros_de_rastreio(self):
        u = "HTTPS://Example.com/Post?id=7&utm_source=x&utm_medium=y&ref=tw&gi=1#topo"
        self.assertEqual(c.normalizar_url(u), "https://example.com/Post?id=7")

    def test_id_estavel(self):
        a = c.id_de(c.normalizar_url("https://a.com/x?utm_campaign=z"))
        self.assertEqual(a, c.id_de("https://a.com/x"))
        self.assertEqual(len(a), 12)


class Penalidades(unittest.TestCase):
    def pen(self, titulo, cats=()):
        g, _, _ = c.calc_tema(titulo, "", list(cats), PERFIL)
        return c.penalidade(titulo, list(cats), g, PERFIL)

    def test_corporativo_por_categoria(self):
        p, w = self.pen("Databricks opens an office in Abu Dhabi", ["Company", "News"])
        self.assertEqual(p, -25)
        self.assertTrue(w.startswith("Anúncio corporativo:"))

    def test_corporativo_por_titulo(self):
        p, w = self.pen("Acme raises $50M to build a data platform")
        self.assertEqual(p, -25)
        self.assertIn("captação", w)

    def test_introdutorio(self):
        p, w = self.pen("What is dbt and why do data engineers need it?")
        self.assertEqual((p, w), (-20, "Introdutório"))
        self.assertEqual(self.pen("Kafka 101")[0], -20)

    def test_fora_do_tema(self):
        self.assertEqual(self.pen("Why we love freedom on the net"), (-15, "Fora dos seus temas"))

    def test_so_a_maior(self):
        p, _ = self.pen("What is a good office party?", ["News"])
        self.assertEqual(p, -25)

    def test_sem_penalidade(self):
        self.assertEqual(self.pen("Scaling Spark pipelines at Netflix"), (0, None))


class Agrupamento(unittest.TestCase):
    def test_trigrama_agrupa(self):
        itens = [
            {"s": "deepmind", "t": "Nano Banana 3 brings precise creative control to your images"},
            {"s": "latent", "t": "[AINews] Nano Banana 3: Editability is All You Need"},
        ]
        self.assertEqual(len(c.agrupar(itens)), 1)

    def test_sem_relacao_nao_agrupa(self):
        itens = [
            {"s": "a", "t": "Migrating our Messages API to Rust"},
            {"s": "b", "t": "How Pinterest budgets AI tools with shared pools"},
        ]
        self.assertEqual(c.agrupar(itens), [])

    def test_mesma_fonte_nao_agrupa(self):
        itens = [
            {"s": "a", "t": "Nano Banana 3 brings precise creative control"},
            {"s": "a", "t": "Nano Banana 3 editability guide"},
        ]
        self.assertEqual(c.agrupar(itens), [])

    def test_jaccard(self):
        self.assertTrue(c.mesmo_assunto(c.tokens("Spark streaming gets faster"), c.tokens("Faster Spark streaming gets")))


class PrincipalDoGrupo(unittest.TestCase):
    TIERS = {"fer": {"peso": 22}, "aut": {"peso": 24}}

    def item(self, s, tier, m, d="2026-12-21T00:00:00Z"):
        return {"s": s, "tier": tier, "m": m, "p": 0, "d": d}

    def test_fonte_oficial_vence_nota_maior(self):
        com, ofi = self.item("latent", "aut", 21.5, "2026-12-22T03:18:21Z"), self.item("anthropic-news", "fer", 15.5)
        self.assertIs(c.principal([com, ofi], self.TIERS, {"anthropic-news"}), ofi)

    def test_sem_oficial_vence_a_maior_nota(self):
        a, b = self.item("latent", "aut", 21.5), self.item("openai", "fer", 15.5)
        self.assertIs(c.principal([b, a], self.TIERS, {"anthropic-news"}), a)

    def test_so_a_anthropic_news_e_oficial(self):
        fs = yaml.safe_load((Path(c.__file__).parent / "fontes.yml").read_text(encoding="utf-8"))["fontes"]
        self.assertEqual([f["id"] for f in fs if f.get("oficial")], ["anthropic-news"])


class NotaTema(unittest.TestCase):
    def test_peso_do_titulo_vale_1_5(self):
        _, m_tit, _ = c.calc_tema("dbt for finance", "", [], PERFIL)
        _, m_res, _ = c.calc_tema("Finance notes", "we use dbt every day with warehouse and sql", [], PERFIL)
        # título: tema dad (8) + dbt 10*1,5 = 23; resumo: dad (8) + dbt 10 + sql 4 + (warehouse sem peso) = 22
        self.assertEqual(m_tit, 23.0)
        self.assertEqual(m_res, 22.0)

    def test_limite_35(self):
        _, m, x = c.calc_tema("Semantic layer with dbt and Snowflake for analytics engineering", "", [], PERFIL)
        self.assertEqual(m, 35.0)
        self.assertIn("camada semântica", x)

    def test_interesse_conta_uma_vez(self):
        _, m, x = c.calc_tema("Agents and agentic AI: how an agent works", "", [], PERFIL)
        self.assertEqual(x.count("agentes"), 1)
        self.assertNotIn("agent,", x)

    def test_resumo_tira_autoria_e_foto(self):
        html = ('<h3>To Catch an Uplift</h3><figure><img src="x"><figcaption>Photo by Vitaly Gariev on Unsplash</figcaption></figure>'
                '<p>By <a>Colin Gray</a>, <a>Qianwei Shen</a>, <a>Yan Yang</a></p><h3>Opening Scene</h3><p>The Netflix ads tier is growing.</p>')
        r = c.limpar_resumo(html, "To Catch an Uplift")
        self.assertEqual(r, "Opening Scene The Netflix ads tier is growing.")
        r2 = c.limpar_resumo("<p>Author: Tan Wang | Staff Software Engineer, Agent Platform</p><p>At Pinterest, we budget AI.</p>", None)
        self.assertEqual(r2, "At Pinterest, we budget AI.")
        self.assertEqual(c.limpar_resumo("Photo by Ana on Unsplash How to build a layer.", None), "How to build a layer.")

    def test_sem_tema(self):
        g, m, x = c.calc_tema("Freedom on the net", "", [], PERFIL)
        self.assertEqual((g, m, x), ([], 0.0, "nenhum tema seu"))

    def test_resumo_pede_dois_termos(self):
        g, _, _ = c.calc_tema("Notes", "a pipeline for etl", [], PERFIL)
        self.assertIn("dad", g)
        g2, _, _ = c.calc_tema("Notes", "a pipeline", [], PERFIL)
        self.assertNotIn("dad", g2)


class Resumo(unittest.TestCase):
    def test_limpeza(self):
        r = c.limpar_resumo("<p>Hello &amp; welcome</p> Continue reading on Medium »")
        self.assertEqual(r, "Hello & welcome")

    def test_corte_em_palavra(self):
        r = c.limpar_resumo("palavra " * 100)
        self.assertTrue(r.endswith("…") and len(r) <= 321)


class ResumoDaPagina(unittest.TestCase):
    PARA = "<p>" + "Um parágrafo longo o bastante para valer como resumo do artigo, com mais de oitenta caracteres. " + "</p>"

    def soup(self, h):
        return c.BeautifulSoup(h, "html.parser")

    def test_og_vence_meta_e_paragrafo(self):
        s = self.soup('<head><meta property="og:description" content="Resumo og"><meta name="description" content="Resumo meta"></head><body><article>' + self.PARA + '</article></body>')
        self.assertEqual(c.resumo_da_pagina(s, "T"), "Resumo og")

    def test_meta_description_vence_paragrafo(self):
        s = self.soup('<head><meta name="description" content="Resumo meta"></head><body><article>' + self.PARA + '</article></body>')
        self.assertEqual(c.resumo_da_pagina(s, "T"), "Resumo meta")

    def test_paragrafo_quando_nao_ha_meta(self):
        s = self.soup('<body><article><p>curto</p>' + self.PARA + '</article></body>')
        self.assertTrue(c.resumo_da_pagina(s, "T").startswith("Um parágrafo longo"))

    def test_pula_linha_de_coautores(self):
        s = self.soup('<article><p>Co-authors: Co-authored by Fulano de Tal, Co-authored by Beltrano da Silva, Co-authored by Ciclano de Souza</p>' + self.PARA + '</article>')
        self.assertTrue(c.resumo_da_pagina(s, "T").startswith("Um parágrafo"))

    def test_sem_nada(self):
        self.assertIsNone(c.resumo_da_pagina(self.soup("<body><p>curto</p></body>"), "T"))

    def test_meta_generica_cai_para_paragrafo(self):
        s = self.soup('<head><meta property="og:description" content="Site padrão"></head><body><main>' + self.PARA + '</main></body>')
        self.assertTrue(c.resumo_da_pagina(s, "T", ("Site padrão",)).startswith("Um parágrafo"))


class DescricaoGenerica(unittest.TestCase):
    def test_extra_vazio_nao_torna_tudo_generico(self):
        self.assertFalse(c.generica("Texto qualquer", ("",)))

    def test_repetida_em_3_urls_da_mesma_fonte(self):
        cache = {"u1": "Texto do site", "u2": "Texto do site", "u3": "Texto do site", "u4": "Único"}
        fonte = {"u1": "a", "u2": "a", "u3": "a", "u4": "a"}
        self.assertEqual(c.texto_generico(cache, fonte), {("a", "Texto do site")})

    def test_2_urls_nao_bastam(self):
        cache = {"u1": "Texto", "u2": "Texto"}
        self.assertEqual(c.texto_generico(cache, {"u1": "a", "u2": "a"}), set())

    def test_fontes_diferentes_nao_somam(self):
        cache = {"u1": "Texto", "u2": "Texto", "u3": "Texto"}
        self.assertEqual(c.texto_generico(cache, {"u1": "a", "u2": "b", "u3": "c"}), set())


class DataPublicacao(unittest.TestCase):
    def test_data_sem_zero_do_linkedin(self):
        h = '<p data-published-date="2026-12-1">December 1, 2026</p>'
        self.assertEqual(c.data_publicacao(h).date().isoformat(), "2026-12-01")

    def test_meta_article_published_time(self):
        h = '<meta property="article:published_time" content="2026-11-20T10:00:00Z">'
        self.assertEqual(c.data_publicacao(h).date().isoformat(), "2026-11-20")

    def test_sem_data(self):
        self.assertIsNone(c.data_publicacao("<p>nada</p>"))


class LinkedinListagem(unittest.TestCase):
    def test_padrao_de_link(self):
        import re
        f = next(x for x in yaml.safe_load((Path(c.__file__).parent / "fontes.yml").read_text(encoding="utf-8"))["fontes"] if x["id"] == "linkedin-eng")
        p = re.compile(f["padrao_link"])
        self.assertTrue(p.match("/blog/engineering/infrastructure/liger-kernel-towards-a-multi-dsl-kernel-library"))
        self.assertFalse(p.match("/blog/engineering/infrastructure"))
        self.assertFalse(p.match("/blog/engineering/a/b/c"))


class AnthropicListagens(unittest.TestCase):
    FONTES = ("anthropic-news", "anthropic-research")

    def fonte(self, fid):
        d = yaml.safe_load((Path(c.__file__).parent / "fontes.yml").read_text(encoding="utf-8"))
        return next(x for x in d["fontes"] if x["id"] == fid)

    def test_padrao_e_exclusoes(self):
        import re
        aceita = ["/claude-opus-5-6-and-sonnet-5-6", "/conjectures", "/news/ipo-close",
                  "/research/aligning-claude", "/institute/scaling-agents"]
        fora_do_padrao = ["/", "/research/team/alignment", "/claude/opus"]
        excluidos = ["/news", "/search", "/science", "/research", "/engineering", "/institute",
                     "/press-kit", "/news/announcements"]
        for fid in self.FONTES:
            f = self.fonte(fid)
            p, excluir = re.compile(f["padrao_link"]), set(f["excluir_slugs"])
            for h in aceita:
                self.assertTrue(p.match(h) and h.rsplit("/", 1)[-1] not in excluir, (fid, h))
            for h in fora_do_padrao:
                self.assertFalse(p.match(h), (fid, h))
            for h in excluidos:
                self.assertTrue(p.match(h), (fid, h))
                self.assertIn(h.rsplit("/", 1)[-1], excluir, (fid, h))

    def test_url_em_duas_fontes_usa_o_snapshot_de_vistos(self):
        class R:
            text = '<a href="/novo-post">Novo post</a><a href="/ja-visto">Visto</a>'

            def raise_for_status(self):
                pass
        lidas = []

        def ler(url, fonte, contadores):
            lidas.append(url)
            return {"t": "x", "u": url, "d": c.agora()}
        base = "https://www.anthropic.com"
        visto = c.id_de(c.normalizar_url(base + "/ja-visto"))
        estado = {"vistos": {visto: c.iso(c.agora())}}
        antes = frozenset(estado["vistos"])
        contadores = {"relidas": 0}
        orig = c.baixar, c.ler_artigo_anthropic
        c.baixar, c.ler_artigo_anthropic = lambda *a, **k: R(), ler
        try:
            saidas = [c.coletar_html(self.fonte(fid), estado, contadores, antes)[0] for fid in self.FONTES]
        finally:
            c.baixar, c.ler_artigo_anthropic = orig
        for out in saidas:
            self.assertEqual([i["u"] for i in out], [base + "/novo-post"])
        self.assertEqual(lidas, [base + "/novo-post"] * 2)
        self.assertEqual(contadores["relidas"], 0)
        self.assertIn(c.id_de(base + "/novo-post"), estado["vistos"])


class Feedly(unittest.TestCase):
    DADOS = {"items": [
        {"id": "a", "title": "Velox &amp; <b>Uber</b>", "published": 1765200000000,
         "alternate": [{"href": "https://www.uber.com/us/en/blog/velox-at-uber/"}],
         "summary": {"content": "<p>" + "Texto longo do artigo. " * 60 + "</p>"},
         "keywords": ["Engineering", "Backend"], "author": "Fulano"},
        {"id": "b", "title": "Anúncio", "published": 1765200000000,
         "alternate": [{"href": "https://www.uber.com/us/en/blog/anuncio/"}],
         "summary": {"content": "<p>x</p>"}, "keywords": ["Product"]},
        {"id": "c", "title": "Sem link", "summary": {"content": "x"}},
    ]}

    def test_mapeia_item(self):
        out = c.itens_feedly(self.DADOS)
        self.assertEqual(len(out), 2)
        e = out[0]
        self.assertEqual(e["u"], "https://www.uber.com/us/en/blog/velox-at-uber/")
        self.assertEqual(e["t"], "Velox & Uber")
        self.assertEqual(e["d"].isoformat(), "2025-12-08T13:20:00+00:00")
        self.assertLessEqual(len(e["r"]), c.RESUMO_MAX + 5)
        self.assertNotIn("<", e["r"])
        self.assertEqual(e["cats"], ["Engineering", "Backend"])

    def test_palavra_chave(self):
        out = c.itens_feedly(self.DADOS, "Engineering")
        self.assertEqual([e["t"] for e in out], ["Velox & Uber"])

    def test_erro_http(self):
        class R:
            def raise_for_status(self):
                raise c.requests.HTTPError("403")
        orig = c.baixar
        c.baixar = lambda *a, **k: R()
        try:
            with self.assertRaises(c.requests.HTTPError):
                c.coletar_feedly({"stream": "feed/https://x/y"})
        finally:
            c.baixar = orig

    def test_json_invalido(self):
        class R:
            def raise_for_status(self):
                pass

            def json(self):
                raise ValueError("x")
        orig = c.baixar
        c.baixar = lambda *a, **k: R()
        try:
            with self.assertRaises(ValueError):
                c.coletar_feedly({"stream": "feed/https://x/y"})
        finally:
            c.baixar = orig


if __name__ == "__main__":
    unittest.main()
