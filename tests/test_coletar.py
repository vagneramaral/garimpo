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


if __name__ == "__main__":
    unittest.main()
