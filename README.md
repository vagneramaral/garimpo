# Garimpo

Leitor de feeds no espírito do Google Reader, com curadoria automática de blogs de tecnologia (dados e IA). Um robô do GitHub Actions lê as fontes a cada 3 horas, tira o ruído, agrupa e dá nota a cada post; o site estático (GitHub Pages) só lê o JSON gerado. Lido e favoritos ficam no navegador (localStorage).

Site: https://vagneramaral.github.io/garimpo/

## Como a nota funciona

`nota = fonte + tema + recência + sinal + penalidade` (corte 45; os Destaques são as 10 maiores notas).

- **Fonte** (peso do tipo de blog): engenharia de empresa 26, autor curado 24, fabricante 22, Medium aberto 10.
- **Tema** (até 35): 8 por tema casado (máx. 2) mais o peso dos interesses de `perfil.yml`; interesse no título vale 1,5×.
- **Recência** (até 20): `20 × 0,5^(dias/3)`, calculada no navegador.
- **Sinal** (até 15): mesma história em outra fonte (+7 por fonte, até 14) e pontos no Hacker News (≥10: 5; ≥50: 10; ≥200: 15).
- **Penalidade** (só a maior): anúncio corporativo −25, introdutório −20, fora dos temas −15.

Abaixo do corte, o post vai para "Filtrados", com o motivo.

## Rodar localmente

```bash
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements.txt   # Linux/macOS: .venv/bin/python
.venv/Scripts/python -m unittest
.venv/Scripts/python coletar.py                            # grava site/data/items.json e data/estado.json
.venv/Scripts/python -m http.server 8765 --directory site  # abrir http://localhost:8765
```

No Windows, use `PYTHONIOENCODING=utf-8` e `python -X utf8`.

## Incluir uma fonte

Acrescente uma entrada em `fontes.yml`:

```yaml
- {id: exemplo, nome: "Blog Exemplo", tipo: rss, url: "https://exemplo.com/feed", tier: fer}
```

`tier` é `emp`, `fer`, `aut` ou `med`. Para blog sem RSS, use `tipo: html` com `base`, `padrao_link` (regex do caminho dos artigos), `excluir_slugs` e `descricao_generica`, como em Anthropic News. O raspador lê só artigos ainda não vistos (máx. 15 por rodada) e descarta os sem data.

Fontes sem resposta por 3 rodadas seguidas entram em `data/alertas.txt` e abrem a issue "Fontes sem resposta".

## Estrutura

- `coletar.py`, `fontes.yml`, `perfil.yml`: coleta e pontuação.
- `data/`: estado entre rodadas e alertas.
- `site/`: app (PWA) e `site/data/items.json`.
- `.github/workflows/coleta.yml`: coleta, testes, publicação dos dados e deploy.
