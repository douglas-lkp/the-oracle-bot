<p align="center">
  <img src="img/the-oracle.avif" width="224" alt=""/>
</p>

<h1 align="center">
  <img src="img/the-oracle-title.svg" alt="THE ORACLE" height="64"/>
</h1>

<p align="center"><em>Bot de copy-trading na Polymarket — 100% local, trades reais</em></p>

<p align="center">
  🇧🇷 <a href="README.md">Português</a> | 🇺🇸 <a href="README.en.md">English</a>
</p>

---

Bot de **copy-trading** na Polymarket via [Bullpen CLI](docs/guides/bullpen-cli.md). Espelha
compras e vendas dos top traders semanais com um valor fixo, expondo um painel web local para
monitoramento e controle. Roda **100% local** — com **trades reais**.

`TypeScript` · `Node 20+` · `Fastify (:3000)` · `local-only`

> ⚠️ **Dinheiro real a cada tick.** Subir o bot já dispara trades reais — ele negocia no 1º tick,
> antes do primeiro sleep. Trate qualquer mudança no comportamento de trade com cautela; nunca
> "teste ao vivo" de forma casual. Veja [Gotchas críticos](#gotchas-críticos-dinheiro-real).

---

## O projeto

The Oracle Bot acompanha os melhores traders da semana na Polymarket e copia cada operação deles
automaticamente, com um valor fixo (default **$1 por trade**). Toda a interação com a Polymarket
passa pela **Bullpen CLI** (subprocess via `execa`), e um painel web local mostra carteira,
posições, histórico e logs em tempo real — com botões de **Iniciar / Parar**.

**Origem:** inspirado no vídeo *"Full Polymarket Bot Build | Claude Code Tutorial"* (Sharbel A.).
Arquitetura própria: TypeScript + Node 20+, 100% local.

## Pré-requisitos

- macOS / Linux (Windows não testado — funcionaria via WSL2)
- Node.js 20+
- **MySQL 8** — fonte ÚNICA de estado/journal (cutover DB-only). Local via Docker ou
  remoto via túnel SSH. Setup em [`docs/guides/mysql-setup.md`](docs/guides/mysql-setup.md).
  O bot faz `SELECT 1` no boot e **sai com erro se o banco estiver inacessível**.

## Setup

### 1. Instalar a Bullpen CLI

```bash
# macOS (recomendado)
brew install BullpenFi/tap/bullpen

# Alternativas: npm i -g @bullpenfi/cli
#               curl -fsSL https://cli.bullpen.fi/install.sh | sh
```

### 2. Autenticar + approvals na Polygon (uma vez)

```bash
bullpen setup            # wizard: config init + login + approvals ERC-1155/USDC (gasless)
bullpen status           # deve mostrar "Logged in" e wallet ativa
```

### 3. Depositar saldo na Deposit Wallet do Polymarket

USDC.e ou pUSD na rede **Polygon** — depósito feito pelo app oficial em
[app.bullpen.fi](https://app.bullpen.fi). Mínimo confortável: **~$10** (≈ 10 trades de $1).

```bash
bullpen polymarket wallet-audit    # confere saldo + endereços
```

### 4. Clonar e instalar o bot

```bash
git clone https://github.com/douglas-lkp/the-oracle-bot.git
cd the-oracle-bot
npm install
cp .env.example .env
chmod 600 .env           # painel avisa se .env estiver world-readable
# edite .env: preencha DB_PASSWORD/MYSQL_ROOT_PASSWORD; ajuste polling, top N, etc.
```

### 5. Subir o MySQL e rodar as migrations

O bot e o dashboard leem/escrevem **só no MySQL**. Suba o banco e aplique o schema antes
de qualquer coisa (guia completo em [`docs/guides/mysql-setup.md`](docs/guides/mysql-setup.md)):

```bash
docker compose -f infra/docker-compose.mysql.yml up -d   # MySQL 8 em 127.0.0.1:3306
npm run db:migrate                                       # aplica migrations/*.sql
npm run db:migrate                                       # rode 2x: deve dizer "Nada a aplicar"
```

> Migrations são **idempotentes** e **forward-only**. Em produção elas rodam **só** como
> passo explícito e confirmado do deploy — nunca no boot do bot/dashboard.

### 6. Sanidade antes de subir

```bash
npm run typecheck                # deve passar (tsc --noEmit)
npm run build                    # tsc — deve passar
npm test                         # tsx --test (node:test); testes de DB se auto-pulam sem DB_TEST_URL
bullpen polymarket preflight     # tudo verde
bullpen polymarket positions     # saldo + posições atuais
```

**Build / validação:** valide com `npm run typecheck` + `npm run build` (ambos `tsc`) e
`npm test`. Os testes usam o runner nativo do Node via `tsx --test` (sem framework), em
`src/**/*.test.ts`: testes puros de lógica de decisão rodam sempre; os de integração de DB
ficam atrás de `DB_TEST_URL` (banco isolado) e se **auto-pulam** quando a env não está
setada — por isso `npm test` passa sem MySQL local. O `npm run lint` está quebrado repo-wide
(ESLint 9 exige `eslint.config.js` inexistente) — não é um gate. Ao mexer no bundle React das
abas Presente/Futuro/Extrato (`src/dashboard/frontend/**`), rode também `npm run build:frontend`
(esbuild) e **commite os artefatos gerados** `src/dashboard/public/v3-bundle.{js,css}` —
a VPS roda via `tsx` (sem build) e recebe o bundle pronto pelo `git pull`.

## Migrando da v0.2.0 (file-based) — opcional

Só para quem rodava a **versão antiga baseada em arquivos** (`data/*.json`). O
`npm run db:backfill` importa seu histórico para o MySQL: lê a atividade on-chain da
**sua** carteira (read-only) **e** os arquivos legados, reconstrói winners/perdas/abertas
— inclusive as **perdas que não geram evento on-chain** (fim do viés de sobrevivência) —
e imprime um relatório de reconciliação. **Não dispara trade**; só lê on-chain e grava no
banco local. Quem nunca rodou a v0.2.0 pode pular esta seção.

### Caminho assistido (recomendado) — deixe o Claude Code fazer

Há um **runbook autônomo** em [`docs/guides/migrar-arquivos-para-db.md`](docs/guides/migrar-arquivos-para-db.md)
escrito para o **Claude Code** executar a migração de ponta a ponta: ele detecta o
ambiente, instala o que faltar, sobe o Docker/MySQL, cria o banco, aplica as migrations e
roda o backfill (arquivos → DB). O agente faz sozinho tudo que é idempotente e **só para
para pedir sua confirmação** em 3 pontos: um segredo que ele não consiga derivar (ex.: sua
carteira), o **gate de reconciliação** (P&L com divergência < $5) antes de gravar, e o
`mv` final irreversível. Você senta e espera.

Depois do `git pull`, abra o Claude Code na raiz do repo e cole este prompt:

```text
Rode o guide docs/guides/migrar-arquivos-para-db.md: faça a migração completa da v0.2.0
(arquivos) para o MySQL de ponta a ponta — instale o que faltar, suba o Docker/MySQL,
aplique as migrations e rode o backfill. Faça sozinho tudo que for idempotente e me peça
aprovação só nos pontos marcados (segredo não-derivável, gate de reconciliação < $5 e o
mv irreversível). Se algum passo falhar, pare e me mostre o erro.
```

Se a instalação antiga estiver em outra pasta, acrescente ao prompt: *"a instalação v0.2.0
está em `/caminho/antigo`"* — o agente usa isso como `DATA_DIR`.

### Caminho manual

1. No `.env`, preencha `BACKFILL_WALLET` (sua carteira) e, opcional, `BACKFILL_APORTE_USD`
   (aporte líquido on-chain, usado só no cross-check de P&L do relatório).
2. Aponte o backfill para a **instalação antiga** via `DATA_DIR` (ele lê os arquivos
   legados de lá) e rode primeiro em **dry-run** — não grava nada, só puxa on-chain, lê os
   arquivos e imprime o relatório:
   ```bash
   DATA_DIR=/caminho/da/instalacao-antiga/data npm run db:backfill -- --dry-run
   ```
3. **Valide o gate de reconciliação** no fim do relatório (REGRA 4 do `CLAUDE.md`): a
   **divergência entre os dois métodos de P&L deve ser < $5**, e nenhum candidato de baixa
   confiança deveria ter ficado de fora sem você entender o porquê. Se algo destoar,
   investigue **antes** de gravar.
4. Grave de verdade (sem `--dry-run`), apontando para a mesma pasta antiga:
   ```bash
   DATA_DIR=/caminho/da/instalacao-antiga/data npm run db:backfill
   ```
   O backfill é idempotente (IDs determinísticos) — re-rodar não duplica.
5. Confira o P&L no dashboard. Quando estiver satisfeito, **renomeie a instalação antiga**
   para `legacy` — operação **manual** e difícil de reverter, faça só após validar:
   ```bash
   mv /caminho/da/instalacao-antiga /caminho/da/instalacao-antiga-legacy
   ```

## Rodar

Modo recomendado — sobe o dashboard e controla o bot pelo navegador:

```bash
# terminal único — dashboard em :3000
npm run dev:theoracle
# → abra http://localhost:3000 e clique "Iniciar"
```

O dashboard spawna o bot como subprocesso. Alternativa sem painel (bot puro em foreground):

```bash
npm run dev:bot          # logs em data/copybot.log
```

## Arquitetura & fluxos

Dois processos independentes, **sem IPC direto** — a coordenação acontece via **MySQL**
(journal, posições, eventos e snapshots de P&L). O único arquivo ainda compartilhado é
`data/copybot.log` (log do bot e do dashboard).

```
Navegador  ⇄ HTTP/JSON ⇄  Dashboard (src/dashboard, Fastify :3000)
                              │ spawn (execa)          ⇅ SQL
                              ▼                         │
                          Bot (src/bot/index.ts, loop 30s) ⇄ SQL ⇄  MySQL 8
                              │ execa
                              ▼
                          Bullpen CLI  ⇄ HTTPS ⇄  Polymarket (data-api · CLOB · trade-service)
```

**Por que subprocess da CLI e não SDK direto?** O tutorial-fonte e a base de conhecimento do
projeto centram na Bullpen CLI. Subprocess via `execa` mantém o bot alinhado a qualquer evolução do
Bullpen sem tocar no código. Custo: ~22s por compra (overhead de spawn + HTTPS).

### O que o bot faz — um tick (30s)

1. **Busca top traders semanais** — `bullpen polymarket data leaderboard` (timeout 8s) → fallback
   *discover traders* se a fonte primária falhar; volta automática quando o upstream se recupera.
2. **Para cada trader do top 10, busca trades recentes** — `bullpen polymarket activity --address
   <wallet>` → filtra os já vistos (tabela `seen` no MySQL) e ordena por `ts` crescente.
3. **Bootstrap idempotente (só no 1º start)** — se a tabela `seen` está vazia, o tick não copia: só
   marca os trades atuais como vistos e semeia as posições. Impede comprar centenas de trades
   antigos no primeiro start.
4. **Filtra cada trade (config-driven)** — idade (`MAX_TRADE_AGE_MS`), slug (`SKIP_SLUG_CONTAINS`,
   ex. `updown-5m`/`updown-15m`) e duração do mercado (`MAX_MARKET_DURATION_DAYS`).
5. **Espelha o trade** — BUY → `bullpen polymarket buy <slug> <outcome> <COPY_AMOUNT_USD>`; SELL →
   vende a proporção equivalente do que copiou. Após o fill, `extractFill()` lê shares/preço; se
   vier 0, grava o BUY como `unknown` e o **fill-reconciler** promove para `filled` depois, quando
   há evidência on-chain/no ledger.
6. **Auto-redeem a cada 20 ticks** — `positions --redeemable` → `redeem --condition-ids …` resgata
   posições já resolvidas. Mercados [legados (CTF V1, USDC.e)](#mercados-legados-ctf-v1) escalam
   automaticamente para `--on-chain-fallback`; sucesso é confirmado **on-chain**, não pelo CLI.
7. **Loss sweep (mesmo ciclo do redeem)** — posições que resolveram **perdendo** (expiraram a zero)
   não geram evento on-chain; o bot varre essas condições e grava uma linha de saída
   (`side:"loss"`, P&L = −custo). É o que fecha o **viés de sobrevivência** (ver Gotchas).
8. **Short-circuit reativo de saldo** — se uma compra retorna *Insufficient collateral*, o bot pula
   as compras seguintes do mesmo tick; sells continuam. A flag reseta no tick seguinte.
9. **Reconciliação periódica** — varredura ativa (a cada ~24h) detecta perdas silenciosas e
   atualiza o estado de posições; opcional via `GET/POST /api/reconcile` no painel.

### Como uma posição é fechada

O bot **não vende por vencimento**. Uma posição só sai da carteira por três caminhos —
e **todos** geram uma linha de saída no journal, inclusive a perda (simetria obrigatória
de registro; é o que evita o viés de sobrevivência):

- **Venda espelhada** — quando o trader copiado vende, o bot vende a proporção equivalente
  (`handleSell`, `side:"sell"`). Sem venda do trader, nada acontece.
- **Auto-redeem** — quando o mercado **resolve ganhando**, `positions --redeemable` passa a
  listá-lo e o resgatador (a cada 20 ticks) faz `redeem` dos ganhos (`side:"redeem"`).
- **Loss sweep** — quando o mercado **resolve perdendo** (expira a zero, sem evento on-chain),
  o loss sweep grava a saída com `side:"loss"` e P&L = −custo da posição.

> ⚠️ **Vencido ≠ resgatável.** Passar da data de fim só encerra a *negociação*; a **resolução**
> (oráculo UMA cravando o resultado on-chain) vem **depois** — pode levar de minutos a horas. Até
> resolver, a posição **não** aparece em `--redeemable` e fica visível como "aberta" no painel (que
> conta tudo com `botShares > 0`). É comportamento esperado, não bug. Há ainda o atraso da cadência
> do resgatador: `REDEEM_EVERY_N_TICKS` (20) × `POLL_INTERVAL_MS` (30s) ≈ **10 min** entre "ficou
> resgatável" e "o bot resgata". Para checar o estado real:
> `bullpen polymarket positions --redeemable` (read-only, não negocia).

#### Mercados legados (CTF V1)

Alguns mercados antigos são **CTF V1** — pagam em **USDC.e** (`0x2791…`), não em pUSD V2
(`0xC011…`). O fluxo padrão do Bullpen falha neles (`market not found in Gamma` ou
`failed to validate active wallet role`) porque o relayer/preflight V2 não os conhece. O
resgatador detecta essas assinaturas e **escala** automaticamente para
`--on-chain-fallback --no-preflight` (rota direta on-chain) — o auto-wrap converte USDC.e→pUSD
no tick seguinte. Sucesso é verificado **on-chain** (re-consulta `positions --redeemable` 2s
depois) porque o CLI dá **falso negativo** em legados (`payout=0/hard-failure`): ele só confere
saldo pUSD/V2 e o pagamento real cai em USDC.e/V1.

**Requisito:** gas **MATIC** na owner EOA (a rota on-chain queima gas). Se a EOA esvaziar, a
condição vai pra skip-list normal e fica visível em `data/redeem-skip.json`. Outros erros
(não-legado) NÃO escalam — pra não queimar MATIC à toa.

### Estado: MySQL (fonte única) + alguns arquivos em `data/`

Todo o estado financeiro vive no **MySQL** (cutover DB-only). Tabelas principais:

| Tabela | Conteúdo |
|---|---|
| `operations` | journal de ENTRADAS e SAÍDAS (fonte de verdade do P&L: buy/sell/redeem/loss) |
| `positions` | posição corrente por `trader::slug::outcome` (shares, preço médio) |
| `seen` | trades já processados por trader (não recopia) |
| `pnl_snapshots` | série temporal de P&L realizado (1 linha/ciclo) |
| `bot_events` | trilha de auditoria/atividade (alimenta a aba Atividade) |
| `markets` · `redeem_skip` · `deposits` · `immediate_state` | dimensão de mercados, skip-list de resgate, aporte on-chain, estado dos mercados imediatos |

Os arquivos ainda usados em `data/` (em runtime):

| Arquivo | Conteúdo |
|---|---|
| `copybot.log` | log JSON-lines do bot e do dashboard (pino multistream) |
| `bot.pid` | pid do processo bot |
| `wallet-snapshot.json` | cache (15s) do estado on-chain da carteira; fallback tolerante a falhas de rede |

> Arquivos `data/{trades,seen,positions}.json`, `pnl-history.jsonl` e `redeem-skip.json` são
> **legados** — não são mais lidos/escritos em runtime; servem apenas ao `npm run db:backfill`.

## Variáveis de ambiente

Todas têm defaults sensatos em `src/config.ts`. Sobrescreva no `.env` se quiser.

| Var | Default | Função |
|---|---|---|
| `BULLPEN_BIN` | auto (PATH) | caminho do binário `bullpen` |
| `POLL_INTERVAL_MS` | `30000` | intervalo do tick |
| `COPY_AMOUNT_USD` | `1` | valor por buy (USD); ajustável no painel, com teto de $5 forçado no servidor |
| `TOP_N_TRADERS` | `10` | quantos traders monitorar |
| `LEADERBOARD_PERIOD` | `7d` | período do leaderboard (1d/7d/30d/90d/all) |
| `REDEEM_EVERY_N_TICKS` | `20` | a cada N ticks roda auto-redeem |
| `MAX_TRADE_AGE_MS` | `300000` | descarta trades mais antigos (0 = sem filtro) |
| `SKIP_SLUG_CONTAINS` | `updown-5m,updown-15m` | substrings que disparam skip |
| `MAX_MARKET_DURATION_DAYS` | `2` | descarta BUYs em mercados que vencem após N dias (0 = sem filtro) |
| `DATA_DIR` | `./data` | base dos arquivos (log, pid, snapshot) |
| `DASHBOARD_PORT` | `3000` | porta do Fastify |
| `DASHBOARD_HOST` | `127.0.0.1` | interface do painel; só localhost por padrão (API sem auth) |
| `DASHBOARD_ALLOWED_ORIGINS` | _vazio_ | origens extras (CSV) aceitas em POSTs além do loopback — defesa CSRF; preencha se acessar via Tailnet/SSH-tunnel com hostname custom |
| `LOG_LEVEL` | `info` | nível mínimo do pino |
| `DB_HOST` / `DB_PORT` | `127.0.0.1` / `3306` | conexão MySQL (em dev local, aponte pro banco via túnel SSH) |
| `DB_USER` / `DB_PASSWORD` | `oracle` / _vazio_ | credenciais do app (a senha vai só no `.env`) |
| `DB_NAME` | `the_oracle_bot` | banco (use `the_oracle_bot_test` para sandbox/testes) |
| `DB_CONNECTION_LIMIT` | `10` | tamanho do pool de conexões |

Grupos **opt-in** (todos OFF por padrão, defaults seguros) têm seus próprios blocos
comentados no [`.env.example`](.env.example): **poda** de tabelas-log (`PRUNE_ENABLED`,
`BOT_EVENTS_RETENTION_DAYS`, …), **aporte on-chain/extrato** (`DEPOSIT_WALLET`,
`DEPOSITS_SCAN_ENABLED`, …), além de `REDEEM_*` e `WRAP_*`. Os parâmetros de **trade
avançado** — modo balanceado (`BALANCER_*`) e mercados imediatos (`IMMEDIATE_MARKETS_*`) —
são configurados pela aba **Jack In** do painel (override por requisição no `POST /api/start`).

## Dashboard

Layout em abas com metáfora temporal: **Jack In · Passado · Presente · Futuro · Extrato**
(configuração · histórico de trades · visão geral/P&L · posições · extrato bancário). Tema
dark estilo Matrix. As abas Presente/Futuro/Extrato são **React** (bundle `v3-bundle.js`
gerado por esbuild e versionado); a aba **Jack In** é o painel de controle: campo *Aposta*
($0,25–$5) e *venc.* (dias), parâmetros de trade avançado, e botões **Iniciar / Parar**
(spawn/kill do processo).

Principais endpoints (`src/dashboard/server.ts`). Todos os **GET** são leitura; os **POST**
mutam estado e exigem header `Origin` na allowlist (defesa CSRF):

| Endpoint | O que retorna |
|---|---|
| `GET /api/stats` | métricas do journal + summary on-chain da wallet + status do bot + versão |
| `GET /api/pnl-history?window=` | série de P&L (janelas `1d`/`7d`/`30d`/`ytd`/`all`) |
| `GET /api/positions` | posições em aberto enriquecidas com vencimento + categoria |
| `GET /api/trades?limit=N&statuses=` | histórico de operações do MySQL, filtrável por status |
| `GET /api/extrato` | extrato bancário: depósitos (crédito) + saídas de trade (débito) |
| `GET /api/leaders` | top traders espelhados |
| `GET /api/activity?limit=N` | eventos recentes (da tabela `bot_events`) |
| `GET /api/log?limit=N&level=L` | últimas N linhas do `copybot.log` filtradas por nível |
| `GET /api/status` | `{ running, pid?, startedAt?, uptimeMs?, … }` |
| `GET/POST /api/reconcile` | reconciliação de posições — GET é dry-run, POST executa |
| `GET /api/operations/failed-count` · `POST /api/operations/purge-failed` | contagem / limpeza de trades falhados |
| `POST /api/start` | spawn do bot; aposta clampada a `[0.25, 5]` no servidor |
| `POST /api/stop` | SIGTERM + grace 5s + SIGKILL (kill switch; isento de rate-limit) |

## Troubleshooting

| Sintoma | Causa provável | Como resolver |
|---|---|---|
| `data leaderboard` timeout em 8s | upstream data-api instável | nada — cai automaticamente em *discover traders* |
| `nslookup *.polymarket.com → SERVFAIL` | DNS local bloqueando (Pi-hole, NextDNS) | trocar DNS para `1.1.1.1` ou ligar VPN |
| Compras: *Insufficient collateral* | cash pUSD < $1.02 | `bullpen polymarket wrap N --yes` ou depositar via app.bullpen.fi |
| *No sellers available / No orderbook* | mercado resolvido ou sem liquidez | bot loga e segue; `MAX_TRADE_AGE_MS` cobre a maioria |
| Posição vencida continua "aberta" | mercado venceu mas ainda **não resolveu** (oráculo UMA) | esperado — só resgata após resolver; ver [Como uma posição é fechada](#como-uma-posição-é-fechada) |
| Dashboard diz "bot parado" mas há zumbi | dashboard reiniciado sem parar o bot | `pkill -f "tsx.*src/bot/index"` |

## Gotchas críticos (dinheiro real)

- **Negocia no 1º tick** — `startLoop` roda `tick(1)` antes do primeiro sleep. Subir o bot = trade
  real imediato.
- **Processo órfão = trades duplicadas** — o `botManager` só rastreia o processo que ele mesmo
  spawnou. Se o dashboard morre, o bot filho vira órfão e continua negociando; um novo dashboard
  sobe outro por cima → trades duplicadas. Cheque antes de subir: `ps aux | grep src/bot/index.ts`.

## Segurança / responsabilidade

- O bot **gasta dinheiro real a cada tick**. Use uma wallet dedicada com saldo limitado.
- Não há circuit breakers além dos filtros de slug/idade e do short-circuit reativo. **Você é
  responsável por monitorar e parar o bot.**
- O bot copia farmers e bots da Polymarket — performance histórica **não é garantia de lucro**.
- A **API do dashboard não tem autenticação**: só exponha em localhost. Em VPS, sempre atrás de
  reverse proxy com auth/TLS.

## Documentação

Índice completo em [`docs/README.md`](docs/README.md). Destaques:

- [`docs/architecture.md`](docs/architecture.md) — arquitetura, fluxo de tick, decisões de design
- [`docs/security-review.md`](docs/security-review.md) — varredura de segurança + checklist pré-VPS
- [`docs/guides/bullpen-cli.md`](docs/guides/bullpen-cli.md) — guia da Bullpen CLI
- [`docs/guides/dashboard-stack.md`](docs/guides/dashboard-stack.md) — stack do painel

## Autor

**Douglas Santos**

## Licença

[MIT](LICENSE) © 2026 Douglas Santos. Software fornecido "as is", sem garantia. Use **por sua conta
e risco** — este bot movimenta dinheiro real.
