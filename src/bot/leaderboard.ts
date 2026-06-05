import { runBullpen, BullpenCliError } from "../bullpen/exec.js";
import {
  leaderboardResponseSchema,
  discoverTradersResponseSchema,
} from "../bullpen/schemas.js";
import { config } from "../config.js";
import { logger } from "../logger.js";

export interface TopTrader {
  wallet: string;
  displayName: string | null;
  rank: number;
  pnl7d: number;
  volume7d: number;
  source: "data-leaderboard" | "discover-traders";
}

const PRIMARY_TIMEOUT_MS = 8_000;
// Fallback explícito e curto: sem isto herdava o READ_TIMEOUT_MS de 60s e, somado aos
// 8s do primário, o tick(1) ficava ~68s travado em fetchTopTraders no boot — fazendo o
// bot parecer "não iniciado". Bullpen lenta → tick falha rápido e tenta no próximo ciclo.
const FALLBACK_TIMEOUT_MS = 8_000;

async function fromDataLeaderboard(): Promise<TopTrader[]> {
  const raw = await runBullpen(
    [
      "polymarket",
      "data",
      "leaderboard",
      "--time-period",
      config.leaderboardPeriod,
      "--sort",
      "pnl",
      "--limit",
      String(Math.max(config.topNTraders * 3, 25)),
    ],
    {
      schema: leaderboardResponseSchema,
      mutating: false,
      timeoutMs: PRIMARY_TIMEOUT_MS,
    },
  );

  return raw.leaderboard
    .filter((t) => (t.volume_7d ?? 0) > 0)
    .map((t, idx) => ({
      wallet: t.wallet_address,
      displayName: t.display_name ?? null,
      rank: t.rank ?? idx + 1,
      pnl7d: t.realized_pnl_7d ?? 0,
      volume7d: t.volume_7d ?? 0,
      source: "data-leaderboard" as const,
    }))
    .slice(0, config.topNTraders);
}

const TITLE_PNL_RE = /P&L:\s*\$?(-?[\d.,]+)/i;

function parsePnlFromTitle(title: string | undefined): number {
  if (!title) return 0;
  const m = TITLE_PNL_RE.exec(title);
  if (!m) return 0;
  const n = Number((m[1] ?? "").replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
}

async function fromDiscoverTraders(): Promise<TopTrader[]> {
  const raw = await runBullpen(
    [
      "polymarket",
      "discover",
      "traders",
      "--limit",
      String(Math.max(config.topNTraders * 3, 25)),
    ],
    { schema: discoverTradersResponseSchema, mutating: false, timeoutMs: FALLBACK_TIMEOUT_MS },
  );

  return raw.events
    .filter((e) => (e.volume ?? 0) > 0)
    .map((e, idx) => ({
      wallet: e.id,
      displayName: null,
      rank: idx + 1,
      pnl7d: parsePnlFromTitle(e.title), // aproximação: P&L do título (provavelmente all-time, não 7d)
      volume7d: e.volume ?? 0, // aproximação: volume retornado (provavelmente all-time)
      source: "discover-traders" as const,
    }))
    .slice(0, config.topNTraders);
}

/**
 * Top N traders. Tenta `data leaderboard` (fidelidade §6.1: 7d, sort=pnl);
 * em falha/timeout, cai para `discover traders` (sem filtro 7d — aproximação).
 */
export async function fetchTopTraders(): Promise<TopTrader[]> {
  try {
    const list = await fromDataLeaderboard();
    logger.info(
      { source: "data-leaderboard", count: list.length },
      "leaderboard: fonte primária",
    );
    return list;
  } catch (err) {
    const reason =
      err instanceof BullpenCliError
        ? `exit=${err.exitCode} stderr=${err.stderr.slice(0, 200)}`
        : String(err);
    logger.warn(
      { reason },
      "leaderboard: data leaderboard falhou, caindo para discover traders",
    );
    const list = await fromDiscoverTraders();
    logger.info(
      { source: "discover-traders", count: list.length },
      "leaderboard: fonte alternativa",
    );
    return list;
  }
}
