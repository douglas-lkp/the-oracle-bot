import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { getPool } from "../db/pool.js";
import { runReconciliation } from "./reconcile.js";
import { startLoop } from "./loop.js";

const RECONCILE_INITIAL_DELAY_MS = 10_000;
const RECONCILE_INTERVAL_MS = 24 * 60 * 60 * 1000;

function writePidFile(): string {
  const pidFile = path.join(config.dataDir, "bot.pid");
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(pidFile, String(process.pid), "utf8");
  return pidFile;
}

function removePidFile(pidFile: string): void {
  try {
    fs.unlinkSync(pidFile);
  } catch {
    // ignore
  }
}

async function main() {
  const pidFile = writePidFile();
  logger.info(
    {
      pid: process.pid,
      pidFile,
      pollIntervalMs: config.pollIntervalMs,
      copyAmountUsd: config.copyAmountUsd,
      topN: config.topNTraders,
      leaderboardPeriod: config.leaderboardPeriod,
      maxMarketDurationDays: config.maxMarketDurationDays,
    },
    "iniciando bot",
  );
  logger.info(
    { maxMarketDurationDays: config.maxMarketDurationDays },
    config.maxMarketDurationDays > 0
      ? "filtro de vencimento ativo — BUYs em mercados além desse prazo serão ignorados"
      : "filtro de vencimento desativado (0 dias)",
  );

  // Ping de DB no boot: o MySQL é a fonte ÚNICA de estado/ledger (cutover DB-only). Se
  // estiver fora, falha-rápido com mensagem clara — em vez de subir e cair em loop de
  // ticks quebrados (loadPositions/loadSeen estourariam a cada ciclo). Dinheiro real:
  // não negociar às cegas.
  try {
    await getPool().query("SELECT 1");
    logger.info({ host: config.db.host, db: config.db.name }, "conexão MySQL ok");
  } catch (err) {
    logger.fatal(
      { err: String(err), host: config.db.host, db: config.db.name },
      "MySQL indisponível no boot — abortando (o bot depende do DB como fonte única)",
    );
    removePidFile(pidFile);
    // pino grava no arquivo via sonic-boom assíncrono (sync:false em logger.ts).
    // Chamar process.exit(1) na sequência aborta a stream antes de o fd abrir e
    // estoura "sonic boom is not ready yet", que ESCONDE o fatal acima. Dá flush
    // e adia a saída um tick pra garantir que a causa real seja escrita.
    logger.flush();
    setTimeout(() => process.exit(1), 250);
    return;
  }

  const controller = startLoop();
  let shuttingDown = false;

  // Reconciliação roda fora do path crítico: 10s após o boot (deixa o tick(1)
  // disparar primeiro) e depois a cada 24h. Falha não derruba o bot.
  const reconcileTimers: NodeJS.Timeout[] = [];
  const scheduleReconcile = (delayMs: number) => {
    const t = setTimeout(() => {
      void runReconciliation()
        .catch((err) => logger.error({ err: String(err) }, "reconciliação: erro inesperado"))
        .finally(() => {
          if (!shuttingDown) scheduleReconcile(RECONCILE_INTERVAL_MS);
        });
    }, delayMs);
    reconcileTimers.push(t);
  };
  scheduleReconcile(RECONCILE_INITIAL_DELAY_MS);

  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "encerramento solicitado");
    controller.stop();
    for (const t of reconcileTimers) clearTimeout(t);
    setTimeout(() => {
      removePidFile(pidFile);
      logger.info("bot encerrado");
      process.exit(0);
    }, 1000);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("uncaughtException", (err) => {
    logger.fatal({ err: String(err) }, "exceção não capturada");
    shutdown("uncaughtException");
  });
  process.on("unhandledRejection", (err) => {
    logger.error({ err: String(err) }, "rejeição não tratada");
  });
}

void main();
