import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { logger } from "../logger.js";

const PID_FILE = path.join(config.dataDir, "bot.pid");
const BOT_LOG_APPEND = config.copybotLog;

// Whitelist explícita de env vars propagadas ao subprocesso do bot. Substitui o
// antigo `...process.env` para que segredos que apareçam no shell do dashboard
// (ex.: BULLPEN_TOKEN definido ad-hoc, AWS_*, GH_TOKEN etc) NÃO sejam herdados
// pelo bot. Itens derivados do consumo em src/config.ts.
const BOT_ENV_WHITELIST = [
  "PATH",
  "HOME",
  "USER",
  "SHELL",
  "TZ",
  "LANG",
  "LC_ALL",
  "NODE_ENV",
  "BULLPEN_BIN",
  "BULLPEN_READ_ONLY",
  "DATA_DIR",
  "POLL_INTERVAL_MS",
  "COPY_AMOUNT_USD",
  "TOP_N_TRADERS",
  "LEADERBOARD_PERIOD",
  "REDEEM_EVERY_N_TICKS",
  "REDEEM_MAX_ATTEMPTS",
  "REDEEM_SKIP_COOLDOWN_MS",
  "REDEEM_SKIP_FILE",
  "WRAP_MIN_USD",
  "WRAP_EVERY_N_TICKS",
  "MAX_TRADE_AGE_MS",
  "SKIP_SLUG_CONTAINS",
  "MAX_MARKET_DURATION_DAYS",
  "TRADES_FILE",
  "TRADES_JSONL_FILE",
  "TRADES_MAX_ROWS",
  "SEEN_STATE_FILE",
  "POSITION_STATE_FILE",
  "COPYBOT_LOG",
  "CATEGORY_ENRICHMENT",
  "LOG_LEVEL",
  "BALANCER_ENABLED",
  "BALANCER_CAP_MARKET_PCT",
  "BALANCER_CAP_TRADER_PCT",
  "BALANCER_CAP_GLOBAL_PCT",
  "BALANCER_STALE_MS",
  "BALANCER_LAYER2_ENABLED",
  "BALANCER_TARGET_REFRESH_EVERY_N_TICKS",
  "IMMEDIATE_MARKETS_ENABLED",
  "IMMEDIATE_MARKETS_PCT_FREE_CASH",
  "IMMEDIATE_MARKETS_TTL_MIN",
  "IMMEDIATE_MARKETS_IDLE_HOURS",
  "LOG_FAILED_TRADES",
  // MySQL é a fonte única (cutover DB-only). Sem estas, o bot-subprocesso não enxerga as
  // credenciais e o ping de boot aborta (src/bot/index.ts).
  "DB_HOST",
  "DB_PORT",
  "DB_USER",
  "DB_PASSWORD",
  "DB_NAME",
  "DB_CONNECTION_LIMIT",
] as const;

function buildBotEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of BOT_ENV_WHITELIST) {
    const v = process.env[key];
    if (v !== undefined) env[key] = v;
  }
  return { ...env, ...extra };
}

export interface BotStartOpts {
  maxMarketDurationDays?: number;
  copyAmountUsd?: number;
  balancerEnabled?: boolean;
  balancerCapMarketPct?: number;
  balancerCapTraderPct?: number;
  balancerCapGlobalPct?: number;
  balancerLayer2Enabled?: boolean;
  immediateMarketsEnabled?: boolean;
  immediateMarketsPctFreeCash?: number;
  immediateMarketsTtlMin?: number;
  immediateMarketsIdleHours?: number;
  logFailedTrades?: boolean;
}

export interface BotExitInfo {
  code: number | null;
  signal: string | null;
  at: number;
  /** Tempo de vida do processo até sair (ms). */
  uptimeMs: number;
  /** Motivo legível em pt-BR, heurístico. */
  reason: string;
}

export interface BotStatus {
  running: boolean;
  pid?: number;
  startedAt?: number;
  uptimeMs?: number;
  maxMarketDurationDays?: number;
  copyAmountUsd?: number;
  balancerEnabled?: boolean;
  balancerCapMarketPct?: number;
  balancerCapTraderPct?: number;
  balancerCapGlobalPct?: number;
  balancerLayer2Enabled?: boolean;
  immediateMarketsEnabled?: boolean;
  immediateMarketsPctFreeCash?: number;
  immediateMarketsTtlMin?: number;
  immediateMarketsIdleHours?: number;
  logFailedTrades?: boolean;
  /** Última saída do processo do bot — para o painel mostrar por que parou. */
  lastExit?: BotExitInfo;
}

// Motivo legível da saída do bot. O ping de MySQL no boot aborta com exit(1) em ~1s
// (src/bot/index.ts) — o caso mais comum de "Iniciar não faz nada": o bot sobe e morre
// caladinho. Damos um motivo acionável em vez de só reverter o botão.
function describeExit(
  code: number | null,
  signal: string | null,
  uptimeMs: number,
  stopRequested: boolean,
): string {
  if (stopRequested) return "parado pelo usuário";
  if (signal) return `encerrado por sinal ${signal}`;
  if (code === 0) return "encerrado normalmente";
  if (code === 1 && uptimeMs < 5000) {
    return "abortou no boot (provável MySQL/credenciais indisponíveis — confira o túnel/DB)";
  }
  return `encerrou com código ${code ?? "?"}`;
}

export class BotProcessManager {
  private child: ChildProcess | null = null;
  private startedAt: number | null = null;
  private runtimeOpts: BotStartOpts = {};
  private lastExit: BotExitInfo | null = null;
  /** Marca um stop solicitado pelo usuário, para não rotular saída como crash. */
  private stopRequested = false;

  start(opts: BotStartOpts = {}): { ok: boolean; pid?: number; reason?: string } {
    if (this.isRunning()) {
      return { ok: false, pid: this.child?.pid, reason: "já está rodando" };
    }

    // executa via tsx para dev (sem precisar de build)
    const tsxBin = path.resolve("node_modules/.bin/tsx");
    const entry = path.resolve("src/bot/index.ts");

    fs.mkdirSync(path.dirname(BOT_LOG_APPEND), { recursive: true });
    // bot escreve em copybot.log via pino multistream;
    // stderr captura crashes do tsx; stdout descartado pra não duplicar
    const errOut = fs.openSync(BOT_LOG_APPEND, "a");
    const extraEnv: Record<string, string> = {};
    if (opts.maxMarketDurationDays !== undefined) {
      extraEnv.MAX_MARKET_DURATION_DAYS = String(opts.maxMarketDurationDays);
    }
    if (opts.copyAmountUsd !== undefined) {
      extraEnv.COPY_AMOUNT_USD = String(opts.copyAmountUsd);
    }
    if (opts.balancerEnabled !== undefined) {
      extraEnv.BALANCER_ENABLED = opts.balancerEnabled ? "true" : "false";
    }
    if (opts.balancerCapMarketPct !== undefined) {
      extraEnv.BALANCER_CAP_MARKET_PCT = String(opts.balancerCapMarketPct);
    }
    if (opts.balancerCapTraderPct !== undefined) {
      extraEnv.BALANCER_CAP_TRADER_PCT = String(opts.balancerCapTraderPct);
    }
    if (opts.balancerCapGlobalPct !== undefined) {
      extraEnv.BALANCER_CAP_GLOBAL_PCT = String(opts.balancerCapGlobalPct);
    }
    if (opts.balancerLayer2Enabled !== undefined) {
      extraEnv.BALANCER_LAYER2_ENABLED = opts.balancerLayer2Enabled ? "true" : "false";
    }
    if (opts.immediateMarketsEnabled !== undefined) {
      extraEnv.IMMEDIATE_MARKETS_ENABLED = opts.immediateMarketsEnabled ? "true" : "false";
    }
    if (opts.immediateMarketsPctFreeCash !== undefined) {
      extraEnv.IMMEDIATE_MARKETS_PCT_FREE_CASH = String(opts.immediateMarketsPctFreeCash);
    }
    if (opts.immediateMarketsTtlMin !== undefined) {
      extraEnv.IMMEDIATE_MARKETS_TTL_MIN = String(opts.immediateMarketsTtlMin);
    }
    if (opts.immediateMarketsIdleHours !== undefined) {
      extraEnv.IMMEDIATE_MARKETS_IDLE_HOURS = String(opts.immediateMarketsIdleHours);
    }
    if (opts.logFailedTrades !== undefined) {
      extraEnv.LOG_FAILED_TRADES = opts.logFailedTrades ? "true" : "false";
    }
    const child = spawn(tsxBin, [entry], {
      stdio: ["ignore", "ignore", errOut],
      detached: false,
      env: buildBotEnv(extraEnv),
    });

    this.child = child;
    this.startedAt = Date.now();
    this.runtimeOpts = { ...opts };
    this.lastExit = null;
    this.stopRequested = false;

    child.on("exit", (code, signal) => {
      logger.info({ code, signal }, "processo do bot encerrou");
      const uptimeMs = this.startedAt !== null ? Date.now() - this.startedAt : 0;
      this.lastExit = {
        code,
        signal,
        at: Date.now(),
        uptimeMs,
        reason: describeExit(code, signal, uptimeMs, this.stopRequested),
      };
      this.cleanup();
    });

    logger.info(
      {
        pid: child.pid,
        maxMarketDurationDays: opts.maxMarketDurationDays ?? null,
        copyAmountUsd: opts.copyAmountUsd ?? null,
        balancerEnabled: opts.balancerEnabled ?? null,
      },
      "processo do bot iniciado",
    );
    return { ok: true, pid: child.pid };
  }

  // Kill switch SOBERANO: garante zero trades após o clique, independente do que esteja
  // acontecendo (rate limit é isento no server; aqui não dependemos de DB nem Bullpen).
  // Mata o filho rastreado E qualquer bot órfão lido de data/bot.pid (ex.: dashboard
  // reiniciado deixou o bot vivo, ou o tsx spawnou um neto). SIGKILL garante a morte.
  async stop(): Promise<{ ok: boolean; reason?: string }> {
    this.stopRequested = true;
    const trackedPid = this.child?.pid;
    // Lê o bot.pid ANTES de matar o rastreado: matar o filho dispara o handler de exit
    // do start(), que roda cleanup() e apaga o bot.pid. Se o tsx spawnou um neto (o bot
    // real, dono do bot.pid), precisamos do PID capturado aqui para matá-lo na sequência.
    const pidFromFile = this.readPidFile();

    // (a) Filho rastreado: SIGTERM com graça, SIGKILL no estouro, aguarda o exit.
    if (this.isRunning() && this.child) {
      const child = this.child;
      logger.info({ pid: child.pid }, "enviando SIGTERM");
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          if (child.exitCode === null && !child.killed) {
            logger.warn({ pid: child.pid }, "tempo de graça expirou, enviando SIGKILL");
            child.kill("SIGKILL");
          }
        }, 5000);
        child.once("exit", () => {
          clearTimeout(killTimer);
          resolve();
        });
        child.kill("SIGTERM");
      });
    }

    // (b) Órfão via bot.pid: cobre o caso de o dashboard não rastrear o processo vivo
    // (dashboard reiniciado, ou tsx-wrapper cujo neto sobrevive ao kill do pai).
    const orphanKilled = this.killPidIfAlive(pidFromFile, trackedPid);

    this.cleanup();
    return { ok: true, reason: trackedPid || orphanKilled ? undefined : "bot não estava rodando" };
  }

  private readPidFile(): number | null {
    try {
      const pid = Number.parseInt(fs.readFileSync(PID_FILE, "utf8").trim(), 10);
      return Number.isInteger(pid) && pid > 0 ? pid : null;
    } catch {
      return null;
    }
  }

  // Mata `pid` com SIGKILL se estiver vivo e não for o filho já tratado. Retorna true se
  // matou algo. SIGKILL direto: é um kill switch, não negociamos graça com um processo
  // que o dashboard nem rastreia.
  private killPidIfAlive(pid: number | null, trackedPid: number | undefined): boolean {
    if (pid === null || pid === trackedPid) return false;
    try {
      process.kill(pid, 0); // vivo?
    } catch {
      return false; // morto ou inacessível
    }
    try {
      logger.warn({ pid }, "bot órfão detectado via bot.pid — enviando SIGKILL");
      process.kill(pid, "SIGKILL");
      return true;
    } catch (err) {
      logger.error({ pid, err: String(err) }, "falha ao matar bot órfão");
      return false;
    }
  }

  isRunning(): boolean {
    if (!this.child || this.child.exitCode !== null || this.child.killed) return false;
    if (this.child.pid === undefined) return false;
    try {
      process.kill(this.child.pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  status(): BotStatus {
    if (!this.isRunning() || !this.child || this.startedAt === null) {
      return { running: false, lastExit: this.lastExit ?? undefined };
    }
    return {
      running: true,
      pid: this.child.pid,
      startedAt: this.startedAt,
      uptimeMs: Date.now() - this.startedAt,
      maxMarketDurationDays: this.runtimeOpts.maxMarketDurationDays,
      copyAmountUsd: this.runtimeOpts.copyAmountUsd,
      balancerEnabled: this.runtimeOpts.balancerEnabled,
      balancerCapMarketPct: this.runtimeOpts.balancerCapMarketPct,
      balancerCapTraderPct: this.runtimeOpts.balancerCapTraderPct,
      balancerCapGlobalPct: this.runtimeOpts.balancerCapGlobalPct,
      balancerLayer2Enabled: this.runtimeOpts.balancerLayer2Enabled,
      immediateMarketsEnabled: this.runtimeOpts.immediateMarketsEnabled,
      immediateMarketsPctFreeCash: this.runtimeOpts.immediateMarketsPctFreeCash,
      immediateMarketsTtlMin: this.runtimeOpts.immediateMarketsTtlMin,
      immediateMarketsIdleHours: this.runtimeOpts.immediateMarketsIdleHours,
      logFailedTrades: this.runtimeOpts.logFailedTrades,
    };
  }

  private cleanup(): void {
    this.child = null;
    this.startedAt = null;
    this.runtimeOpts = {};
    try {
      fs.unlinkSync(PID_FILE);
    } catch {
      // ignore
    }
  }
}

export const botManager = new BotProcessManager();
