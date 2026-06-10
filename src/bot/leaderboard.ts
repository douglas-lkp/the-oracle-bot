import { runBullpen, BullpenCliError } from "../bullpen/exec.js";
import {
  leaderboardResponseSchema,
  discoverTradersResponseSchema,
  walletStatsResponseSchema,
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
  // Sinais de qualidade da Bullpen (presentes só via data-leaderboard). undefined quando a
  // fonte não os fornece (ex.: fallback discover-traders) → o filtro os trata como "unknown"
  // e NÃO exclui (fail-open). Sharpe é preenchido sob demanda via wallet-stats.
  copyabilityScore?: number;
  copyabilityTier?: string;
  isBot?: boolean;
  isFarmer?: boolean;
  profitFactor?: number;
  riskTier?: string;
  tradingStyle?: string;
  sharpe?: number;
}

const PRIMARY_TIMEOUT_MS = 8_000;
// Fallback explícito e curto: sem isto herdava o READ_TIMEOUT_MS de 60s e, somado aos
// 8s do primário, o tick(1) ficava ~68s travado em fetchTopTraders no boot — fazendo o
// bot parecer "não iniciado". Bullpen lenta → tick falha rápido e tenta no próximo ciclo.
const FALLBACK_TIMEOUT_MS = 8_000;
const WALLET_STATS_TIMEOUT_MS = 8_000;

// Devolve os candidatos JÁ mapeados (até ~topNTraders*3), SEM cortar em top-N — o corte
// final acontece em fetchTopTraders, depois do filtro de qualidade (quando ligado).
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
      copyabilityScore: t.copyability_score,
      copyabilityTier: t.copyability_tier,
      isBot: t.is_bot,
      isFarmer: t.is_farmer,
      profitFactor: t.profit_factor,
      riskTier: t.risk_tier,
      tradingStyle: t.trading_style,
    }));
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
      // sinais de qualidade ausentes nesta fonte → filtro fail-open (não exclui)
    }));
}

export interface QualityFilterConfig {
  excludeBot: boolean;
  excludeFarmer: boolean;
  tierDenylist: string[]; // lowercase
  riskDenylist: string[]; // lowercase
  minCopyabilityScore: number; // <=0 desativa
  minProfitFactor: number; // <=0 desativa
}

/**
 * PURO: decide se um trader passa nos critérios de qualidade BARATOS (sinais que já vêm no
 * payload do leaderboard, sem chamada extra). Fail-open por design: só reprova quando há
 * EVIDÊNCIA positiva de ruim (sinal presente e abaixo do limiar). Sinal ausente (undefined)
 * → aprova — nunca esvazia o universo por falta de dado. O gate de Sharpe é à parte (rico).
 */
export function passesQualityFilter(t: TopTrader, cfg: QualityFilterConfig): boolean {
  if (cfg.excludeBot && t.isBot === true) return false;
  if (cfg.excludeFarmer && t.isFarmer === true) return false;
  if (
    cfg.tierDenylist.length > 0 &&
    t.copyabilityTier &&
    cfg.tierDenylist.includes(t.copyabilityTier.toLowerCase())
  ) {
    return false;
  }
  if (
    cfg.riskDenylist.length > 0 &&
    t.riskTier &&
    cfg.riskDenylist.includes(t.riskTier.toLowerCase())
  ) {
    return false;
  }
  if (
    cfg.minCopyabilityScore > 0 &&
    typeof t.copyabilityScore === "number" &&
    t.copyabilityScore < cfg.minCopyabilityScore
  ) {
    return false;
  }
  if (
    cfg.minProfitFactor > 0 &&
    typeof t.profitFactor === "number" &&
    t.profitFactor < cfg.minProfitFactor
  ) {
    return false;
  }
  return true;
}

function qualityCfgFromConfig(): QualityFilterConfig {
  const csv = (s: string): string[] =>
    s
      .split(",")
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean);
  return {
    excludeBot: config.selectionExcludeBot,
    excludeFarmer: config.selectionExcludeFarmer,
    tierDenylist: csv(config.selectionTierDenylist),
    riskDenylist: csv(config.selectionRiskDenylist),
    minCopyabilityScore: config.selectionMinCopyabilityScore,
    minProfitFactor: config.selectionMinProfitFactor,
  };
}

/**
 * PURO: varre recursivamente o JSON do wallet-stats e devolve o primeiro número finito
 * cuja chave casa o regex. Robusto ao nome/posição exatos do campo (que variam por versão/
 * seção da Bullpen) — usamos /sharpe/i. null se não achar.
 */
export function findNumberByKey(obj: unknown, re: RegExp): number | null {
  if (!obj || typeof obj !== "object") return null;
  const entries = Object.entries(obj as Record<string, unknown>);
  for (const [k, v] of entries) {
    if (re.test(k) && typeof v === "number" && Number.isFinite(v)) return v;
  }
  for (const [, v] of entries) {
    if (v && typeof v === "object") {
      const found = findNumberByKey(v, re);
      if (found !== null) return found;
    }
  }
  return null;
}

// Cache de Sharpe por wallet — evita uma chamada wallet-stats por trader a cada tick.
// Refresca a cada selectionWalletStatsRefreshEveryNTicks (espelha o padrão do balancer L2).
interface SharpeCacheEntry {
  sharpe: number | null;
  tick: number;
}
const sharpeCache = new Map<string, SharpeCacheEntry>();

async function fetchSharpe(wallet: string): Promise<number | null> {
  try {
    // runBullpen já anexa `--output json` (ver bullpen/exec.ts) — não duplicar aqui.
    const raw = await runBullpen(
      ["polymarket", "wallet-stats", wallet],
      { schema: walletStatsResponseSchema, mutating: false, timeoutMs: WALLET_STATS_TIMEOUT_MS },
    );
    return findNumberByKey(raw, /sharpe/i);
  } catch (err) {
    const reason =
      err instanceof BullpenCliError ? `exit=${err.exitCode}` : String(err);
    logger.warn({ wallet, reason }, "wallet-stats: falha ao obter Sharpe (fail-open, não exclui)");
    return null;
  }
}

/**
 * Enriquecimento RICO: para cada trader, busca o Sharpe (cacheado) e exclui quem tem
 * Sharpe < limiar. Sharpe indisponível (null) → fail-open (mantém). Serial de propósito:
 * a lista é pequena (≤ ~3·topN) e evita rajada de subprocessos contra a Bullpen.
 */
async function enrichAndFilterBySharpe(
  traders: TopTrader[],
  tickN: number,
): Promise<TopTrader[]> {
  const out: TopTrader[] = [];
  for (const t of traders) {
    const wk = t.wallet.toLowerCase();
    const cached = sharpeCache.get(wk);
    let sharpe: number | null;
    if (cached && tickN - cached.tick < config.selectionWalletStatsRefreshEveryNTicks) {
      sharpe = cached.sharpe;
    } else {
      sharpe = await fetchSharpe(t.wallet);
      sharpeCache.set(wk, { sharpe, tick: tickN });
    }
    if (sharpe !== null && sharpe < config.selectionMinSharpe) continue; // exclui só com evidência
    out.push(sharpe !== null ? { ...t, sharpe } : t);
  }
  return out;
}

/**
 * Top N traders. Tenta `data leaderboard` (fidelidade §6.1: 7d, sort=pnl); em falha/timeout,
 * cai para `discover traders` (sem filtro 7d — aproximação). Quando o filtro de qualidade
 * está ON (config.selectionFilterEnabled), aplica os critérios ANTES do corte top-N: sinais
 * baratos do leaderboard + (opcional) Sharpe via wallet-stats. tickN alimenta o cache de Sharpe.
 */
export async function fetchTopTraders(tickN = 0): Promise<TopTrader[]> {
  let candidates: TopTrader[];
  try {
    candidates = await fromDataLeaderboard();
    logger.info(
      { source: "data-leaderboard", count: candidates.length },
      "leaderboard: fonte primária",
    );
  } catch (err) {
    const reason =
      err instanceof BullpenCliError
        ? `exit=${err.exitCode} stderr=${err.stderr.slice(0, 200)}`
        : String(err);
    logger.warn(
      { reason },
      "leaderboard: data leaderboard falhou, caindo para discover traders",
    );
    candidates = await fromDiscoverTraders();
    logger.info(
      { source: "discover-traders", count: candidates.length },
      "leaderboard: fonte alternativa",
    );
  }

  if (!config.selectionFilterEnabled) {
    return candidates.slice(0, config.topNTraders);
  }

  const beforeCheap = candidates.length;
  let kept = candidates.filter((t) => passesQualityFilter(t, qualityCfgFromConfig()));
  const cheapDropped = beforeCheap - kept.length;

  let sharpeDropped = 0;
  if (config.selectionUseWalletStats) {
    const beforeSharpe = kept.length;
    kept = await enrichAndFilterBySharpe(kept, tickN);
    sharpeDropped = beforeSharpe - kept.length;
  }

  const selected = kept.slice(0, config.topNTraders);
  logger.info(
    {
      candidates: beforeCheap,
      cheapDropped,
      sharpeDropped,
      selected: selected.length,
      useWalletStats: config.selectionUseWalletStats,
    },
    "leaderboard: filtro de qualidade aplicado",
  );
  if (selected.length === 0) {
    logger.warn(
      { candidates: beforeCheap },
      "leaderboard: filtro de qualidade esvaziou o universo — nenhum trader a copiar neste ciclo",
    );
  }
  return selected;
}
