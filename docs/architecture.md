# Arquitetura — The Oracle Bot

Bot de copy trading na Polymarket via **Bullpen CLI**, com painel web local.

## Processos

```
┌─────────────────────┐         spawn (execa)        ┌─────────────────────┐
│  Dashboard          │ ───────────────────────────▶ │  Bot (tsx)          │
│  src/dashboard/     │                              │  src/bot/index.ts   │
│  Fastify :3000      │                              │  loop 30s           │
└─────┬─────────┬─────┘                              └────┬──────────┬─────┘
      │ HTTP    │ SQL                                 SQL │          │ execa
      ▼         ▼                                         ▼          ▼
  navegador  ┌────────────────┐                 ┌────────────────┐  ┌────────────────┐
  (React +   │  MySQL 8       │ ◀───────────────│  MySQL 8       │  │  Bullpen CLI   │
   HTML/JS)  │  (fonte única) │                 │  (fonte única) │  │  (binário ext.)│
             └────────────────┘                 └────────────────┘  └───────┬────────┘
                                                                            │ HTTPS
                                                                            ▼
                                                                   Polymarket API
                                                                   (data-api, CLOB,
                                                                    trade-service)
```

Os dois processos coordenam via **MySQL** (fonte única de journal, posições, eventos e
snapshots de P&L — cutover DB-only). O único arquivo ainda compartilhado é
`data/copybot.log` (pino multistream, lido pelo dashboard via `/api/log`). Não há IPC
direto. Os arquivos `data/{trades,seen,positions}.json` são **legados** (só backfill).

## Fluxo de um tick (30s)

```
tick(n) ──┬─▶ fetchTopTraders()
          │     try: bullpen polymarket data leaderboard          (timeout 8s)
          │     catch: bullpen polymarket discover traders        (fallback)
          │
          ├─▶ auto-wrap USDC.e→pUSD (se wrapMinUsd>0; pós-redeem ou a cada N ticks)
          │
          ├─▶ for each trader of top 10:
          │     trades = bullpen polymarket activity --address <wallet>
          │     fresh = trades.filter(not seen).sort(ts asc)
          │
          │     if bootstrap (tabela `seen` vazia):
          │       markSeen(all)
          │       seed traderShares from positions
          │       continue
          │
          │     for each trade in fresh:
          │       if shouldSkipTrade(t):                          ─── filtros
          │         log "trade filtrado"; markSeen; continue
          │       if t.side == buy && tickSkipBuysReason:         ─── short-circuit
          │         log "COMPRA pulada"; (não markSeen)
          │         continue
          │       (opt-in) modo balanceado / mercados imediatos ajustam o sizeUsd
          │       handleTradeEvent(ctx, trader, t):
          │         BUY  → bullpen polymarket buy slug outcome <COPY_AMOUNT_USD>
          │         SELL → bullpen polymarket sell slug outcome N (proporcional)
          │       markSeen
          │
          ├─▶ saveSeen / savePositions (MySQL); appendPnlSnapshot()
          │
          ├─▶ a cada 20 ticks:
          │     runRedeemer()       bullpen positions --redeemable → redeem (--on-chain-fallback p/ legados)
          │     runLossSweep()      posições a zero (resolveram perdendo) → grava side:"loss" (−custo)
          │     runFillReconciler() flip de BUYs `unknown` → `filled` quando há evidência on-chain/ledger
          │
          └─▶ maybePruneLogs() (opt-in): poda bot_events (idade) e seen (contagem/trader)

reconciliação ativa: 10s após o boot, depois a cada ~24h (detecta perdas silenciosas)
```

## Decisões de design

### Por que subprocess da CLI, não SDK direto?

O tutorial-fonte (vídeo Sharbel A.) e o pacote knowledge-base do projeto centram em
Bullpen CLI. Subprocess via `execa` mantém o bot atualizado com qualquer evolução
do Bullpen sem tocar no código. Custo: ~22s por compra (overhead de spawn + HTTPS).

### Resiliência: chain de fallback do leaderboard

`fetchTopTraders` tenta primeiro `bullpen polymarket data leaderboard --time-period 7d`
(fiel ao §6.1 do tutorial). Em timeout/falha (8s), cai para `bullpen polymarket discover traders`
com endpoint diferente. Log indica `source: data-leaderboard` ou `source: discover-traders`.
A volta à fonte primária é automática quando o upstream se recupera.

### Filtros pre-buy

Antes de tentar cada trade, dois filtros (config-driven):

- **Idade**: `MAX_TRADE_AGE_MS` (default 5min). Mercados como `updown-5m` já estariam
  resolvidos antes do bot conseguir comprar. Filtro elimina o desperdício.
- **Slug**: `SKIP_SLUG_CONTAINS` (default `updown-5m,updown-15m`). Pula classes
  inteiras de mercados ultra-rápidos.

Trades filtrados são marcados como `seen` (para não reaparecer no próximo tick).

### Short-circuit reativo de saldo

Quando uma compra retorna `Insufficient collateral`, o bot seta `tickSkipBuysReason`.
Compras posteriores no MESMO tick (incluindo outros traders) ficam puladas com
`"COMPRA pulada (short-circuit do tick)"`. Sells continuam normalmente (não consomem
saldo). Flag reseta no próximo tick — bot tenta de novo, auto-recupera quando há
saldo (via depósito ou após uma venda).

### Fallback de fills via activity

Após cada `bullpen polymarket buy/sell`, `extractFill()` tenta extrair shares/preço
de até 7 nomes de campo conhecidos + estruturas aninhadas (`fills[]`, `matches[]`,
`executions[]`). Se mesmo assim shares=0, chamamos
`bullpen polymarket activity --type trade --limit 10` da própria wallet e localizamos
o trade pelo `condition_id` + `side` recente. Activity é a fonte autoritativa.

### Bootstrap idempotente

Se a tabela `seen` está vazia, o tick atual NÃO copia — só marca os trades atuais dos top
10 como vistos e semeia `positions` com `traderShares` das posições já existentes.
Próximo tick em diante: cópia normal. Isso impede o bot de comprar centenas de trades
antigos no primeiro start.

## Estado: MySQL (fonte única)

Cutover DB-only — todo o estado financeiro vive no MySQL. Tabelas (migrations em
`migrations/0001…0004`):

| Tabela | Conteúdo |
|---|---|
| `markets` | dimensão de mercados (slug → título, vencimento, categoria) |
| `operations` | journal de ENTRADAS+SAÍDAS (fonte do P&L): `side` ∈ buy/sell/redeem/expired/loss |
| `positions` | estado corrente por `trader,slug,outcome` (trader_shares, bot_shares, avg_entry_price) |
| `pnl_snapshots` | série temporal append-only de P&L realizado (1 linha/ciclo) |
| `bot_events` | trilha de auditoria/atividade (alimenta `/api/activity`) |
| `seen` | IDs de source-trade já processados, por trader |
| `redeem_skip` | cooldown de condições que falharam o resgate (substitui `redeem-skip.json`) |
| `deposits` · `deposits_scan_state` | aporte on-chain (extrato) + cursor da varredura |
| `immediate_state` | timestamp do último sinal de mercado imediato |

### Arquivos ainda em disco (`data/`)

| Arquivo | Conteúdo | Escrita |
|---|---|---|
| `data/copybot.log` | pino JSON lines (stdout + arquivo) | append |
| `data/bot.pid` | pid do processo bot | write/unlink |
| `data/wallet-snapshot.json` | cache (15s) do estado on-chain da carteira; fallback de rede | tmp+rename atômico |

Os arquivos `data/{trades,seen,positions}.json`, `pnl-history.jsonl` e `redeem-skip.json`
são **legados**: não são lidos/escritos em runtime, apenas pelo `npm run db:backfill`.

## Módulos por arquivo

```
src/
├── config.ts                  variáveis de ambiente tipadas
├── logger.ts                  pino → stdout + copybot.log
│
├── bullpen/
│   ├── exec.ts                wrapper subprocess (runBullpen) + BullpenCliError
│   └── schemas.ts             zod schemas para responses da CLI
│
├── bot/
│   ├── index.ts               entrypoint do bot (pid file + signals + ping MySQL)
│   ├── loop.ts                tick() + filtros + cadências (redeem/prune/reconcile)
│   ├── leaderboard.ts         fetchTopTraders + chain de fallback
│   ├── trades.ts              fetchTraderTrades, fetchTraderPositions
│   ├── copier.ts              handleBuy, handleSell, extractFill, isInsufficientBalanceError
│   ├── redeemer.ts            runRedeemer + runLossSweep (a cada 20 ticks)
│   ├── fill-reconciler.ts     runFillReconciler (flip BUY unknown → filled)
│   ├── reconcile.ts           reconciliação ativa (detecta perdas silenciosas)
│   ├── wrapper.ts             auto-wrap USDC.e → pUSD
│   ├── balancer.ts            modo balanceado (caps por mercado/trader/global) — opt-in
│   ├── immediate-markets.ts   reserva p/ mercados de vencimento curto — opt-in
│   └── state.ts               loadSeen/saveSeen, loadPositions/savePositions (via DB)
│
├── db/                        camada MySQL (cutover DB-only)
│   ├── pool.ts · ledger.ts    pool de conexões + transações
│   ├── migrate.ts             aplica migrations/*.sql (forward-only, idempotente)
│   ├── *-repo.ts              repos: operations, positions, seen, markets, pnl,
│   │                          events, deposits, redeem-skip, immediate-state
│   ├── sink.ts                escrita transacional do journal/estado
│   ├── backfill.ts            importa arquivos legados → DB (one-off)
│   └── deposits-scan.ts · reconcile-fills.ts   jobs auxiliares (npm scripts)
│
├── lib/
│   ├── trades-journal.ts      tipos do journal + computeStats
│   ├── extrato.ts             montagem do extrato bancário
│   ├── market-categories.ts · market-dates.ts · pnl-history.ts
│   └── time.ts                sleep, nowIso
│
└── dashboard/
    ├── server.ts              Fastify + endpoints (ver tabela abaixo) + CSRF + rate-limit
    ├── process-manager.ts     spawn/kill do processo bot (whitelist de env)
    ├── frontend/              React (esbuild → public/v3-bundle.{js,css})
    │   ├── main.jsx · DashboardG.jsx · DashboardM2.jsx   desktop + mobile
    │   ├── extrato/           aba Extrato
    │   ├── adapters/ · shared/  fetch/polling + componentes (SVG, format, agregadores)
    └── public/
        ├── index.html         abas Jack In / Passado / Presente / Futuro / Extrato
        ├── v3-bundle.{js,css} bundle React versionado (servido em prod)
        ├── app.js             render legacy (fora das abas React)
        └── styles.css         tema dark, monospace
```

## Endpoints do dashboard

Todos os **GET** são leitura; os **POST** mutam estado e exigem header `Origin` na
allowlist (loopback + `DASHBOARD_ALLOWED_ORIGINS`) — defesa CSRF, senão `403`.

| Endpoint | O que retorna |
|---|---|
| `GET /` | `public/index.html` + bundle React (estáticos via @fastify/static) |
| `GET /api/stats` | métricas do journal + summary on-chain da wallet + status do bot + versão (cache: stats 1s, wallet 15s) |
| `GET /api/pnl-history?window=` | série de P&L (janelas `1d`/`7d`/`30d`/`ytd`/`all`) |
| `GET /api/positions` | posições em aberto enriquecidas com vencimento + categoria |
| `GET /api/trades?limit=N&statuses=` | histórico de `operations` (MySQL), filtrável por status |
| `GET /api/extrato` | extrato bancário (depósitos + saídas de trade, saldo corrente) |
| `GET /api/log?limit=N&level=L` | últimas N linhas do `copybot.log` filtradas por nível |
| `GET /api/leaders` | top traders espelhados (derivado das tabelas `operations`/`positions`) |
| `GET /api/activity?limit=N` | eventos recentes (tabela `bot_events`) |
| `GET /api/status` | `{ running, pid?, startedAt?, uptimeMs?, runtimeOpts?, lastExit? }` |
| `GET/POST /api/reconcile` | reconciliação — `GET` é dry-run, `POST` executa e grava `positions` |
| `GET /api/operations/failed-count` | contagem de trades `failed` |
| `POST /api/operations/purge-failed` | limpa trades `failed` (exige `{ confirm: true }`) |
| `POST /api/start` | spawn do bot; body opcional com overrides (aposta clampada a [0.25, 5] no servidor) |
| `POST /api/stop` | SIGTERM + grace 5s + SIGKILL (kill switch; isento de rate-limit) |

## Troubleshooting comum

- **DNS retornando SERVFAIL pra `*.polymarket.com`**: roteador local bloqueando
  (Pi-hole, NextDNS, etc). Solução: ligar VPN ou trocar DNS do Mac para 1.1.1.1.
- **`data leaderboard` timing out a 8s**: upstream `data-api.polymarket.com` instável.
  Bot cai automaticamente para `discover traders`.
- **`Insufficient collateral`**: cash livre (pUSD) < $1.02. Wrappar USDC.e ou
  depositar via app.bullpen.fi.
- **`No sellers available` / `No orderbook exists`**: mercado resolved ou ainda
  sem liquidez. Bot loga e segue.
- **Dashboard mostra "bot não está rodando" mas há processo zumbi**:
  `pkill -f "tsx.*src/bot/index"`. Acontece se o dashboard for reiniciado sem
  parar o bot antes.
