# Documentação — The Oracle Bot

Índice da pasta `docs/`.

## Arquitetura e segurança

- [**architecture.md**](architecture.md) — arquitetura atual: processos, MySQL como fonte única, fluxo de tick, endpoints, decisões de design.
- [**security-review.md**](security-review.md) — varredura de segurança (achados ranqueados + checklist antes de subir numa VPS).
- [**glossario-pt-br.md**](glossario-pt-br.md) — formas canônicas pt-BR para texto de UI/log; o que mantém em inglês.
- [**deploy-prod-prompt.md**](deploy-prod-prompt.md) — prompt auto-contido para deploy de produção na VPS (blast radius mínimo).

## guides/ — Guias de ferramentas e referência rápida

- [Bullpen CLI](guides/bullpen-cli.md) — instalação, autenticação, comandos de markets/trading, AI Agent Skills, integração com este projeto.
- [Dashboard — stack atual](guides/dashboard-stack.md) — resumo técnico do painel (Fastify + React/esbuild, abas, endpoints, paleta).
- [Setup do MySQL](guides/mysql-setup.md) — provisionar o banco (Docker), rodar migrations, túnel SSH para dev local.

## knowledge/ — Base de conhecimento e materiais de pesquisa

- [Conhecimento técnico](knowledge/conhecimento-tecnico.md) — base ampla sobre automação de trading na Polymarket via Bullpen CLI + Claude Code.
- [Vídeo: Full Polymarket Bot Build (Sharbel A.)](knowledge/video-polymarket-bot-build.md) — notas do tutorial-fonte do projeto.

## Convenção

- **guides/** → instruções acionáveis (como usar X).
- **knowledge/** → contexto, teoria, transcrições, decisões.
