# Dashboard — stack atual

Resumo técnico do painel web do The Oracle Bot, pensado para passar como contexto a um agente de design (ex.: Claude Design) que vá propor um redesign visual.

## Servidor

- Node.js ≥20, TypeScript (ESM), executado em dev via `tsx watch`
- Fastify 4 + `@fastify/static` servindo `src/dashboard/public`
- Porta: 3000 (env `DASHBOARD_PORT`)
- Hardening: CSRF por `Origin` allowlist nos POSTs, rate-limit (token bucket), headers
  de segurança (CSP, X-Frame-Options, etc.)
- Frontend React compilado por **esbuild** → `public/v3-bundle.{js,css}` (artefatos
  versionados; a VPS roda via `tsx` sem build). A aba Jack In e o chrome legacy ainda
  usam HTML/JS direto (`public/index.html` + `app.js`)
- Logger: `pino` (logs JSONL em `data/copybot.log`)
- Validação de I/O externo: `zod`

## Fonte de dados

- **MySQL 8** — fonte ÚNICA de journal, posições, eventos e snapshots de P&L (cutover
  DB-only). O dashboard lê via repos em `src/db/*-repo.ts`.
- Bullpen CLI (binário externo, invocado via `execa`) — para o estado on-chain ao vivo:
  `bullpen polymarket positions --output json` etc.
- Snapshot de carteira persistido em `data/wallet-snapshot.json` (cache 15s, fallback
  tolerante a falhas de rede/DNS)

## Endpoints REST

- `GET /api/stats` — KPIs + status do bot + resumo de carteira + versão (1s cache de stats, 15s de wallet)
- `GET /api/pnl-history?window=` — série de P&L (`1d`/`7d`/`30d`/`ytd`/`all`)
- `GET /api/positions` — posições em aberto enriquecidas com vencimento + categoria
- `GET /api/trades?limit=N&statuses=` — histórico de `operations` (MySQL), filtrável por status
- `GET /api/extrato` — extrato bancário (depósitos + saídas de trade)
- `GET /api/leaders` — top traders espelhados
- `GET /api/activity?limit=N` — eventos recentes (tabela `bot_events`)
- `GET /api/log?limit&level` — tail do log Pino
- `GET/POST /api/reconcile` — reconciliação (GET dry-run, POST executa)
- `POST /api/start` / `POST /api/stop` — controle do processo do bot (`process-manager.ts`; POSTs exigem `Origin`)
- `GET /api/status` — estado do bot

## Frontend

- **v3 React** em `src/dashboard/frontend/**` (`.jsx`), compilado por esbuild para
  `public/v3-bundle.{js,css}`. Versões desktop (`DashboardG.jsx`) e mobile (`DashboardM2.jsx`).
- `public/index.html` hospeda os roots React e ainda guarda a aba **Jack In** e o chrome
  legacy (`app.js` + `styles.css`).
- Layout: top nav com **abas** de metáfora temporal — **Jack In** (configuração) ·
  **Passado** (histórico de trades) · **Presente** (visão geral/P&L, default) · **Futuro**
  (posições) · **Extrato** (extrato bancário). A visão Presente tem linha de KPIs, gráfico
  de P&L (janelas 1d/7d/30d/ytd/all), maiores exposições, composição por categoria e
  horizonte de resolução.
- Tema dark estilo **Matrix** (identidade visual em [../design/wordmark-the-oracle.md](../design/wordmark-the-oracle.md))
- Polling (via hook `usePoll`): stats 5s, posições 15s, leaders 30s, atividade 10s
- i18n: pt-BR hardcoded (formas canônicas em [../glossario-pt-br.md](../glossario-pt-br.md))
- Paleta do chrome legacy (`styles.css`):
  - bg `#0b0d10`
  - card `#14181d`
  - border `#232a31`
  - text `#e6edf3`
  - muted `#7d8590`
  - green `#3fb950`
  - red `#f85149`
  - accent `#58a6ff`

## Componentes visuais existentes

- Tiles de KPI (label + valor grande, coloração pos/neg)
- Tabelas densas com tags coloridas (`.tag.buy/.sell/.redeem/.filled/.partial/.failed`)
- Navegação por abas (`.tab`) + sub-tabs nas posições; toolbar de logs (filtro de nível + auto-refresh)
- Banner de erro/warn full-width para estado offline/stale
- Inputs numéricos (Aposta, venc.) travados quando bot rodando (`.locked` = borda dashed + opacity)

## Restrições / coisas a respeitar num redesign

- O front das abas Presente/Futuro/Extrato é **React** compilado por esbuild; mexer no
  source (`frontend/**/*.jsx`, `v3.css`) exige `npm run build:frontend` e **commit dos
  artefatos** `public/v3-bundle.{js,css}` (a VPS roda sem build)
- Estado de "stale data" (banner amarelo) precisa continuar visível — Polymarket cai com frequência
- Mobile responsivo já existe (`DashboardM2.jsx` + grids `auto-fit`)

## Estado atual (v3 React)

O painel atual é o redesign **v3**, em React (`src/dashboard/frontend/**`), tema Matrix,
servido como bundle estático (`public/v3-bundle.{js,css}`). Substituiu o painel vanilla
anterior (preservado no histórico do git). Stack: Fastify + React/esbuild.

### Como subir

```bash
npm run dev:theoracle   # porta 3000 (env DASHBOARD_PORT)
```

Grava o snapshot de carteira em `data/wallet-snapshot.json` (fallback tolerante a falhas de rede).

### Características
- Top nav com **tabs** de metáfora temporal: Jack In · Passado · Presente · Futuro · Extrato
- Visão Presente: KPIs + gráfico de P&L (1d/7d/30d/ytd/all) + maiores exposições + composição por categoria + horizonte de resolução
- Sub-filtros nas posições; aba Extrato com depósitos + saídas de trade
- Endpoints próprios `/api/leaders`, `/api/activity`, `/api/pnl-history`, `/api/extrato` além dos listados acima
