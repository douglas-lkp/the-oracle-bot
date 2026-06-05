<p align="center">
  <img src="img/the-oracle.avif" width="224" alt=""/>
</p>

<h1 align="center">
  <img src="img/the-oracle-title.svg" alt="THE ORACLE" height="64"/>
</h1>

<p align="center"><em>Polymarket copy-trading bot — 100% local, real trades</em></p>

<p align="center">
  🇧🇷 <a href="README.md">Português</a> | 🇺🇸 <a href="README.en.md">English</a>
</p>

---

A Polymarket **copy-trading** bot via [Bullpen CLI](docs/guides/bullpen-cli.md). It mirrors
the buys and sells of the top weekly traders with a fixed amount, exposing a local web panel for
monitoring and control. Runs **100% locally** — with **real trades**.

`TypeScript` · `Node 20+` · `Fastify (:3000)` · `local-only`

> ⚠️ **Real money every tick.** Starting the bot already fires real trades — it trades on the 1st tick,
> before the first sleep. Treat any change to trading behavior with caution; never "test live"
> casually. See [Critical gotchas](#critical-gotchas-real-money).

---

## The project

The Oracle Bot tracks the best traders of the week on Polymarket and copies each of their operations
automatically, with a fixed amount (default **$1 per trade**). All interaction with Polymarket
goes through the **Bullpen CLI** (subprocess via `execa`), and a local web panel shows wallet,
positions, history and logs in real time — with **Start / Stop** buttons.

**Origin:** inspired by the video *"Full Polymarket Bot Build | Claude Code Tutorial"* (Sharbel A.).
Own architecture: TypeScript + Node 20+, 100% local.

## Prerequisites

- macOS / Linux (Windows untested — would work via WSL2)
- Node.js 20+
- **MySQL 8** — the SINGLE source of state/journal (DB-only cutover). Local via Docker or
  remote via SSH tunnel. Setup in [`docs/guides/mysql-setup.md`](docs/guides/mysql-setup.md).
  The bot runs `SELECT 1` on boot and **exits with an error if the database is unreachable**.

## Setup

### 1. Install the Bullpen CLI

```bash
# macOS (recommended)
brew install BullpenFi/tap/bullpen

# Alternatives: npm i -g @bullpenfi/cli
#               curl -fsSL https://cli.bullpen.fi/install.sh | sh
```

### 2. Authenticate + approvals on Polygon (once)

```bash
bullpen setup            # wizard: config init + login + ERC-1155/USDC approvals (gasless)
bullpen status           # should show "Logged in" and an active wallet
```

### 3. Deposit funds into your Polymarket Deposit Wallet

USDC.e or pUSD on the **Polygon** network — deposit done through the official app at
[app.bullpen.fi](https://app.bullpen.fi). Comfortable minimum: **~$10** (≈ 10 $1 trades).

```bash
bullpen polymarket wallet-audit    # checks balance + addresses
```

### 4. Clone and install the bot

```bash
git clone https://github.com/douglas-lkp/the-oracle-bot.git
cd the-oracle-bot
npm install
cp .env.example .env
chmod 600 .env           # panel warns if .env is world-readable
# edit .env: fill in DB_PASSWORD/MYSQL_ROOT_PASSWORD; tune polling, top N, etc.
```

### 5. Start MySQL and run the migrations

The bot and the dashboard read/write **only to MySQL**. Bring up the database and apply the schema
before anything else (full guide in [`docs/guides/mysql-setup.md`](docs/guides/mysql-setup.md)):

```bash
docker compose -f infra/docker-compose.mysql.yml up -d   # MySQL 8 on 127.0.0.1:3306
npm run db:migrate                                       # applies migrations/*.sql
npm run db:migrate                                       # run twice: should say "Nothing to apply"
```

> Migrations are **idempotent** and **forward-only**. In production they run **only** as an
> explicit, confirmed deploy step — never on bot/dashboard boot.

### 6. Sanity check before starting

```bash
npm run typecheck                # should pass (tsc --noEmit)
npm run build                    # tsc — should pass
npm test                         # tsx --test (node:test); DB tests auto-skip without DB_TEST_URL
bullpen polymarket preflight     # all green
bullpen polymarket positions     # balance + current positions
```

**Build / validation:** validate with `npm run typecheck` + `npm run build` (both `tsc`) and
`npm test`. Tests use Node's native runner via `tsx --test` (no framework), in
`src/**/*.test.ts`: pure decision-logic tests always run; DB integration tests sit
behind `DB_TEST_URL` (isolated database) and **auto-skip** when the env is not set — that's why
`npm test` passes without a local MySQL. `npm run lint` is broken repo-wide (ESLint 9 requires a
non-existent `eslint.config.js`) — it is not a gate. When touching the React bundle of the
Past/Future/Statement tabs (`src/dashboard/frontend/**`), also run `npm run build:frontend`
(esbuild) and **commit the generated artifacts** `src/dashboard/public/v3-bundle.{js,css}` —
the VPS runs via `tsx` (no build step) and receives the prebuilt bundle through `git pull`.

## Migrating from v0.2.0 (file-based) — optional

Only for those who ran the **old file-based version** (`data/*.json`). The
`npm run db:backfill` imports your history into MySQL: it reads the on-chain activity of
**your** wallet (read-only) **and** the legacy files, reconstructs winners/losses/open positions
— including the **losses that generate no on-chain event** (the end of survivorship bias) —
and prints a reconciliation report. It does **not** fire trades; it only reads on-chain and writes
to the local database. Anyone who never ran v0.2.0 can skip this section.

### Assisted path (recommended) — let Claude Code do it

There's an **autonomous runbook** at [`docs/guides/migrar-arquivos-para-db.md`](docs/guides/migrar-arquivos-para-db.md)
written for **Claude Code** to run the migration end to end: it detects the environment,
installs whatever is missing, brings up Docker/MySQL, creates the database, applies the
migrations and runs the backfill (files → DB). The agent does everything idempotent on its
own and **only stops to ask for your confirmation** at 3 points: a secret it can't derive
(e.g. your wallet), the **reconciliation gate** (P&L divergence < $5) before writing, and
the final irreversible `mv`. You sit back and wait.

After the `git pull`, open Claude Code at the repo root and paste this prompt:

```text
Run the guide docs/guides/migrar-arquivos-para-db.md: do the full v0.2.0 (files) → MySQL
migration end to end — install whatever is missing, bring up Docker/MySQL, apply the
migrations and run the backfill. Do everything idempotent on your own and only ask for my
approval at the marked points (non-derivable secret, reconciliation gate < $5, and the
irreversible mv). If any step fails, stop and show me the error.
```

If the old installation lives in another folder, add to the prompt: *"the v0.2.0
installation is at `/old/path`"* — the agent uses that as `DATA_DIR`.

### Manual path

1. In `.env`, fill in `BACKFILL_WALLET` (your wallet) and, optionally, `BACKFILL_APORTE_USD`
   (net on-chain deposits, used only in the report's P&L cross-check).
2. Point the backfill at the **old installation** via `DATA_DIR` (it reads the legacy
   files from there) and run it first in **dry-run** — it writes nothing, just pulls on-chain, reads
   the files and prints the report:
   ```bash
   DATA_DIR=/path/to/old-installation/data npm run db:backfill -- --dry-run
   ```
3. **Validate the reconciliation gate** at the end of the report (RULE 4 of `CLAUDE.md`): the
   **divergence between the two P&L methods must be < $5**, and no low-confidence candidate should
   have been left out without you understanding why. If anything looks off,
   investigate **before** writing.
4. Write for real (without `--dry-run`), pointing at the same old folder:
   ```bash
   DATA_DIR=/path/to/old-installation/data npm run db:backfill
   ```
   The backfill is idempotent (deterministic IDs) — re-running does not duplicate.
5. Check the P&L on the dashboard. When you're satisfied, **rename the old installation**
   to `legacy` — a **manual** operation that is hard to reverse, do it only after validating:
   ```bash
   mv /path/to/old-installation /path/to/old-installation-legacy
   ```

## Running

Recommended mode — brings up the dashboard and controls the bot from the browser:

```bash
# single terminal — dashboard on :3000
npm run dev:theoracle
# → open http://localhost:3000 and click "Iniciar" (Start)
```

The dashboard spawns the bot as a subprocess. Alternative without a panel (pure bot in foreground):

```bash
npm run dev:bot          # logs in data/copybot.log
```

## Architecture & flows

Two independent processes, **no direct IPC** — coordination happens via **MySQL**
(journal, positions, events and P&L snapshots). The only file still shared is
`data/copybot.log` (bot and dashboard log).

```
Browser  ⇄ HTTP/JSON ⇄  Dashboard (src/dashboard, Fastify :3000)
                            │ spawn (execa)          ⇅ SQL
                            ▼                         │
                        Bot (src/bot/index.ts, 30s loop) ⇄ SQL ⇄  MySQL 8
                            │ execa
                            ▼
                        Bullpen CLI  ⇄ HTTPS ⇄  Polymarket (data-api · CLOB · trade-service)
```

**Why a CLI subprocess and not a direct SDK?** The source tutorial and the project's knowledge base
center on the Bullpen CLI. A subprocess via `execa` keeps the bot aligned with any Bullpen
evolution without touching the code. Cost: ~22s per buy (spawn + HTTPS overhead).

### What the bot does — one tick (30s)

1. **Fetch top weekly traders** — `bullpen polymarket data leaderboard` (8s timeout) → fallback
   to *discover traders* if the primary source fails; automatic return when the upstream recovers.
2. **For each trader in the top 10, fetch recent trades** — `bullpen polymarket activity --address
   <wallet>` → filters out already-seen ones (the `seen` table in MySQL) and orders by ascending `ts`.
3. **Idempotent bootstrap (only on the 1st start)** — if the `seen` table is empty, the tick does not
   copy: it only marks the current trades as seen and seeds the positions. Prevents buying hundreds of
   old trades on the first start.
4. **Filter each trade (config-driven)** — age (`MAX_TRADE_AGE_MS`), slug (`SKIP_SLUG_CONTAINS`,
   e.g. `updown-5m`/`updown-15m`) and market duration (`MAX_MARKET_DURATION_DAYS`).
5. **Mirror the trade** — BUY → `bullpen polymarket buy <slug> <outcome> <COPY_AMOUNT_USD>`; SELL →
   sells the equivalent proportion of what it copied. After the fill, `extractFill()` reads
   shares/price; if it comes back 0, it writes the BUY as `unknown` and the **fill-reconciler**
   later promotes it to `filled` when there is on-chain/ledger evidence.
6. **Auto-redeem every 20 ticks** — `positions --redeemable` → `redeem --condition-ids …` redeems
   already-resolved positions. [Legacy markets (CTF V1, USDC.e)](#legacy-markets-ctf-v1) escalate
   automatically to `--on-chain-fallback`; success is confirmed **on-chain**, not by the CLI.
7. **Loss sweep (same cycle as redeem)** — positions that resolved **losing** (expired to zero)
   generate no on-chain event; the bot sweeps those conditions and writes an exit line
   (`side:"loss"`, P&L = −cost). It's what closes the **survivorship bias** (see Gotchas).
8. **Reactive balance short-circuit** — if a buy returns *Insufficient collateral*, the bot skips
   the remaining buys of the same tick; sells continue. The flag resets on the next tick.
9. **Periodic reconciliation** — active sweep (every ~24h) detects silent losses and
   updates position state; optional via `GET/POST /api/reconcile` on the panel.

### How a position is closed

The bot **does not sell on expiry**. A position only leaves the wallet through three paths —
and **all** of them generate an exit line in the journal, including the loss (mandatory
record symmetry; it's what avoids survivorship bias):

- **Mirrored sell** — when the copied trader sells, the bot sells the equivalent proportion
  (`handleSell`, `side:"sell"`). Without a sell from the trader, nothing happens.
- **Auto-redeem** — when the market **resolves winning**, `positions --redeemable` starts
  listing it and the redeemer (every 20 ticks) `redeem`s the winnings (`side:"redeem"`).
- **Loss sweep** — when the market **resolves losing** (expires to zero, no on-chain event),
  the loss sweep writes the exit with `side:"loss"` and P&L = −position cost.

> ⚠️ **Expired ≠ redeemable.** Passing the end date only stops *trading*; **resolution**
> (the UMA oracle nailing down the result on-chain) comes **afterward** — it can take minutes to
> hours. Until it resolves, the position does **not** appear in `--redeemable` and shows as "open"
> in the panel (which counts everything with `botShares > 0`). It's expected behavior, not a bug.
> There's also the redeemer's cadence delay: `REDEEM_EVERY_N_TICKS` (20) × `POLL_INTERVAL_MS`
> (30s) ≈ **10 min** between "became redeemable" and "the bot redeems". To check the real state:
> `bullpen polymarket positions --redeemable` (read-only, does not trade).

#### Legacy markets (CTF V1)

Some old markets are **CTF V1** — they pay out in **USDC.e** (`0x2791…`), not pUSD V2
(`0xC011…`). The default Bullpen flow fails on them (`market not found in Gamma` or
`failed to validate active wallet role`) because the V2 relayer/preflight doesn't know about them.
The redeemer detects those signatures and **escalates** automatically to
`--on-chain-fallback --no-preflight` (direct on-chain route) — the auto-wrap converts USDC.e→pUSD
on the next tick. Success is verified **on-chain** (re-queries `positions --redeemable` 2s
later) because the CLI gives a **false negative** on legacy markets (`payout=0/hard-failure`): it
only checks pUSD/V2 balance and the real payout lands in USDC.e/V1.

**Requirement:** **MATIC** gas on the owner EOA (the on-chain route burns gas). If the EOA drains,
the condition goes to the normal skip-list and stays visible in `data/redeem-skip.json`. Other
(non-legacy) errors do NOT escalate — to avoid burning MATIC for nothing.

### State: MySQL (single source) + a few files in `data/`

All financial state lives in **MySQL** (DB-only cutover). Main tables:

| Table | Content |
|---|---|
| `operations` | journal of ENTRIES and EXITS (the P&L source of truth: buy/sell/redeem/loss) |
| `positions` | current position per `trader::slug::outcome` (shares, average price) |
| `seen` | trades already processed per trader (won't re-copy) |
| `pnl_snapshots` | time series of realized P&L (1 row/cycle) |
| `bot_events` | audit/activity trail (feeds the Activity tab) |
| `markets` · `redeem_skip` · `deposits` · `immediate_state` | market dimension, redeem skip-list, on-chain deposits, immediate-market state |

The files still used in `data/` (at runtime):

| File | Content |
|---|---|
| `copybot.log` | JSON-lines log of the bot and the dashboard (pino multistream) |
| `bot.pid` | pid of the bot process |
| `wallet-snapshot.json` | cache (15s) of the wallet's on-chain state; network-failure-tolerant fallback |

> Files `data/{trades,seen,positions}.json`, `pnl-history.jsonl` and `redeem-skip.json` are
> **legacy** — no longer read/written at runtime; they serve only `npm run db:backfill`.

## Environment variables

All have sensible defaults in `src/config.ts`. Override in `.env` if you want.

| Var | Default | Purpose |
|---|---|---|
| `BULLPEN_BIN` | auto (PATH) | path to the `bullpen` binary |
| `POLL_INTERVAL_MS` | `30000` | tick interval |
| `COPY_AMOUNT_USD` | `1` | amount per buy (USD); adjustable in the panel, with a $5 cap enforced on the server |
| `TOP_N_TRADERS` | `10` | how many traders to monitor |
| `LEADERBOARD_PERIOD` | `7d` | leaderboard period (1d/7d/30d/90d/all) |
| `REDEEM_EVERY_N_TICKS` | `20` | run auto-redeem every N ticks |
| `MAX_TRADE_AGE_MS` | `300000` | discards trades older than this (0 = no filter) |
| `SKIP_SLUG_CONTAINS` | `updown-5m,updown-15m` | substrings that trigger a skip |
| `MAX_MARKET_DURATION_DAYS` | `2` | discards BUYs in markets that expire after N days (0 = no filter) |
| `DATA_DIR` | `./data` | base for files (log, pid, snapshot) |
| `DASHBOARD_PORT` | `3000` | Fastify port |
| `DASHBOARD_HOST` | `127.0.0.1` | panel interface; localhost only by default (API without auth) |
| `DASHBOARD_ALLOWED_ORIGINS` | _empty_ | extra origins (CSV) accepted on POSTs beyond loopback — CSRF defense; fill in if accessing via Tailnet/SSH-tunnel with a custom hostname |
| `LOG_LEVEL` | `info` | pino minimum level |
| `DB_HOST` / `DB_PORT` | `127.0.0.1` / `3306` | MySQL connection (in local dev, point to the database via SSH tunnel) |
| `DB_USER` / `DB_PASSWORD` | `oracle` / _empty_ | app credentials (the password goes only in `.env`) |
| `DB_NAME` | `the_oracle_bot` | database (use `the_oracle_bot_test` for sandbox/tests) |
| `DB_CONNECTION_LIMIT` | `10` | connection pool size |

**Opt-in** groups (all OFF by default, safe defaults) have their own commented blocks
in [`.env.example`](.env.example): log-table **pruning** (`PRUNE_ENABLED`,
`BOT_EVENTS_RETENTION_DAYS`, …), **on-chain deposits/statement** (`DEPOSIT_WALLET`,
`DEPOSITS_SCAN_ENABLED`, …), plus `REDEEM_*` and `WRAP_*`. The **advanced trade**
parameters — balanced mode (`BALANCER_*`) and immediate markets (`IMMEDIATE_MARKETS_*`) —
are configured from the **Jack In** tab of the panel (per-request override on `POST /api/start`).

## Dashboard

Tabbed layout with a temporal metaphor: **Jack In · Past · Present · Future · Statement**
(configuration · trade history · overview/P&L · positions · bank statement). Matrix-style
dark theme. The Present/Future/Statement tabs are **React** (bundle `v3-bundle.js`
generated by esbuild and versioned); the **Jack In** tab is the control panel: *Bet* field
($0.25–$5) and *expiry* (days), advanced trade parameters, and **Start / Stop** buttons
(spawn/kill the process).

Main endpoints (`src/dashboard/server.ts`). All **GET**s are reads; the **POST**s
mutate state and require an `Origin` header on the allowlist (CSRF defense):

| Endpoint | What it returns |
|---|---|
| `GET /api/stats` | journal metrics + on-chain wallet summary + bot status + version |
| `GET /api/pnl-history?window=` | P&L series (windows `1d`/`7d`/`30d`/`ytd`/`all`) |
| `GET /api/positions` | open positions enriched with expiry + category |
| `GET /api/trades?limit=N&statuses=` | operation history from MySQL, filterable by status |
| `GET /api/extrato` | bank statement: deposits (credit) + trade outflows (debit) |
| `GET /api/leaders` | top mirrored traders |
| `GET /api/activity?limit=N` | recent events (from the `bot_events` table) |
| `GET /api/log?limit=N&level=L` | last N lines of `copybot.log` filtered by level |
| `GET /api/status` | `{ running, pid?, startedAt?, uptimeMs?, … }` |
| `GET/POST /api/reconcile` | position reconciliation — GET is dry-run, POST executes |
| `GET /api/operations/failed-count` · `POST /api/operations/purge-failed` | count / cleanup of failed trades |
| `POST /api/start` | spawn the bot; bet clamped to `[0.25, 5]` on the server |
| `POST /api/stop` | SIGTERM + 5s grace + SIGKILL (kill switch; exempt from rate-limit) |

## Troubleshooting

| Symptom | Likely cause | How to fix |
|---|---|---|
| `data leaderboard` timeout at 8s | unstable data-api upstream | nothing — it falls back to *discover traders* automatically |
| `nslookup *.polymarket.com → SERVFAIL` | local DNS blocking (Pi-hole, NextDNS) | switch DNS to `1.1.1.1` or turn on a VPN |
| Buys: *Insufficient collateral* | pUSD cash < $1.02 | `bullpen polymarket wrap N --yes` or deposit via app.bullpen.fi |
| *No sellers available / No orderbook* | resolved or illiquid market | bot logs and moves on; `MAX_TRADE_AGE_MS` covers most |
| Expired position still "open" | market expired but hasn't **resolved** yet (UMA oracle) | expected — only redeems after resolution; see [How a position is closed](#how-a-position-is-closed) |
| Dashboard says "bot stopped" but a zombie exists | dashboard restarted without stopping the bot | `pkill -f "tsx.*src/bot/index"` |

## Critical gotchas (real money)

- **Trades on the 1st tick** — `startLoop` runs `tick(1)` before the first sleep. Starting the bot =
  an immediate real trade.
- **Orphan process = duplicate trades** — `botManager` only tracks the process it spawned itself.
  If the dashboard dies, the child bot becomes an orphan and keeps trading; a new dashboard
  spawns another on top → duplicate trades. Check before starting: `ps aux | grep src/bot/index.ts`.

## Security / responsibility

- The bot **spends real money every tick**. Use a dedicated wallet with a limited balance.
- There are no circuit breakers beyond the slug/age filters and the reactive short-circuit. **You are
  responsible for monitoring and stopping the bot.**
- The bot copies Polymarket farmers and bots — past performance **is no guarantee of profit**.
- The **dashboard API has no authentication**: only expose it on localhost. On a VPS, always behind a
  reverse proxy with auth/TLS.

## Documentation

Full index in [`docs/README.md`](docs/README.md). Highlights:

- [`docs/architecture.md`](docs/architecture.md) — architecture, tick flow, design decisions
- [`docs/security-review.md`](docs/security-review.md) — security scan + pre-VPS checklist
- [`docs/guides/bullpen-cli.md`](docs/guides/bullpen-cli.md) — Bullpen CLI guide
- [`docs/guides/dashboard-stack.md`](docs/guides/dashboard-stack.md) — panel stack

## Author

**Douglas Santos**

## License

[MIT](LICENSE) © 2026 Douglas Santos. Software provided "as is", without warranty. Use **at your own
risk** — this bot moves real money.
