import { runBullpen, BullpenCliError } from "../bullpen/exec.js";
import {
  activityResponseSchema,
  buyResponseSchema,
  sellResponseSchema,
} from "../bullpen/schemas.js";
import { config } from "../config.js";
import { logger, logEvent } from "../logger.js";
import { appendTradeRow } from "../lib/trades-journal.js";
import {
  computeBotSharesToSell,
  getPosition,
  hydrateBotSharesForSell,
  positionKey,
  upsertPosition,
  type PositionsMap,
} from "./state.js";
import { fetchOnchainPositions } from "./reconcile.js";
import type { Position } from "../bullpen/schemas.js";
import type { NormalizedTrade } from "./trades.js";

/**
 * Best-effort parse de fills a partir do JSON do Bullpen.
 * O shape exato varia entre versões — tentamos campos comuns e estruturas aninhadas.
 */
function extractFill(raw: unknown): { sharesFilled: number; fillPriceAvg: number } {
  if (!raw || typeof raw !== "object") return { sharesFilled: 0, fillPriceAvg: 0 };
  const r = raw as Record<string, unknown>;

  // tenta nivel-1: vários nomes comuns
  let sharesFilled =
    asNumber(r.shares_filled) ??
    asNumber(r.filled_shares) ??
    asNumber(r.shares) ??
    asNumber(r.estimated_shares) ??
    asNumber(r.size) ??
    asNumber(r.filled_size) ??
    asNumber(r.matched_shares) ??
    0;

  let fillPriceAvg =
    asNumber(r.average_price) ??
    asNumber(r.avg_price) ??
    asNumber(r.fill_price) ??
    asNumber(r.price) ??
    asNumber(r.fill_price_avg) ??
    asNumber(r.matched_price) ??
    0;

  // tenta agregar de fills[]
  const fills = r.fills ?? r.matches ?? r.executions;
  if (Array.isArray(fills) && fills.length > 0) {
    let totalShares = 0;
    let notional = 0;
    for (const f of fills) {
      if (!f || typeof f !== "object") continue;
      const fo = f as Record<string, unknown>;
      const s = asNumber(fo.size) ?? asNumber(fo.shares) ?? asNumber(fo.amount) ?? 0;
      const p = asNumber(fo.price) ?? asNumber(fo.fill_price) ?? 0;
      totalShares += s;
      notional += s * p;
    }
    if (totalShares > 0) {
      sharesFilled = totalShares;
      fillPriceAvg = notional / totalShares;
    }
  }

  return { sharesFilled, fillPriceAvg };
}

function asNumber(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function rawSummary(raw: unknown): string {
  try {
    const s = JSON.stringify(raw);
    return s.length > 400 ? s.slice(0, 400) + "..." : s;
  } catch {
    return String(raw);
  }
}

/**
 * Fallback autoritativo: quando o response do `bullpen buy/sell` não permite extrair
 * shares/preço, consultamos a própria activity (--type trade) e pegamos o último trade
 * que bate com o condition_id e side esperados, dentro de uma janela temporal recente.
 */
export async function verifyFillViaActivity(
  conditionId: string,
  side: "BUY" | "SELL",
  sinceMs = 60_000,
): Promise<{ sharesFilled: number; fillPriceAvg: number } | null> {
  let raw;
  try {
    raw = await runBullpen(
      ["polymarket", "activity", "--type", "trade", "--limit", "10"],
      { schema: activityResponseSchema, mutating: false, timeoutMs: 15_000 },
    );
  } catch (err) {
    logger.warn(
      { err: bullpenErrorText(err) },
      "verifyFillViaActivity: falha ao buscar activity própria",
    );
    return null;
  }
  const sinceIso = new Date(Date.now() - sinceMs).toISOString();
  const matches = raw.activities
    .filter((a) => a.condition_id === conditionId && a.side === side)
    .filter((a) => a.timestamp >= sinceIso || a.timestamp.localeCompare(sinceIso) >= 0)
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  const top = matches[0];
  if (!top) return null;
  return { sharesFilled: top.size, fillPriceAvg: top.price };
}

/**
 * Extrai mensagem útil de erro. Bullpen retorna erros em JSON no stdout,
 * não só no stderr — então combinamos os dois.
 */
function bullpenErrorText(err: unknown): string {
  if (err instanceof BullpenCliError) {
    const parts: string[] = [];
    if (err.stderr) parts.push(`stderr: ${err.stderr.trim()}`);
    if (err.stdout) {
      try {
        const j = JSON.parse(err.stdout) as Record<string, unknown>;
        if (typeof j.error === "string") parts.push(`error: ${j.error}`);
        else parts.push(`stdout: ${err.stdout.trim()}`);
      } catch {
        parts.push(`stdout: ${err.stdout.trim()}`);
      }
    }
    if (parts.length === 0) parts.push(err.message);
    return parts.join(" | ");
  }
  return String(err);
}

export interface CopyContext {
  positions: PositionsMap;
  /** Quando preenchido, pula buys restantes do tick atual. Reseta a cada tick. */
  skipBuysReason?: string;
  /**
   * Override de tamanho (USD) para a próxima BUY. Setado pelo balancer (modo
   * balanceado) antes de cada BUY e limpo ao fim do handleBuy. Quando ausente,
   * BUYs usam config.copyAmountUsd — comportamento histórico. SELL não usa.
   */
  overrideBuySizeUsd?: number;
  /**
   * Memo (preenchido sob demanda) das posições ON-CHAIN do tick/trader atual. Usado
   * só pela hidratação de VENDA (handleSell) quando a memória perdeu as shares —
   * carregado no máximo uma vez por ctx (ctx é recriado por trader no loop).
   * `null` = já tentamos buscar e falhou; `undefined` = ainda não buscamos.
   */
  onchainPositions?: Position[] | null;
}

/**
 * Carrega (e memoiza no ctx) as posições on-chain, devolvendo a que casa (slug, outcome).
 * Só chamado quando a VENDA precisa hidratar (memória sem shares) — evita o custo do
 * `bullpen positions` no caminho comum. Falha → memoiza null e devolve null (caller
 * mantém o comportamento histórico de "VENDA ignorada").
 */
async function findOnchainPosition(
  ctx: CopyContext,
  slug: string,
  outcome: string,
): Promise<Position | null> {
  if (ctx.onchainPositions === undefined) {
    try {
      ctx.onchainPositions = await fetchOnchainPositions();
    } catch (err) {
      logger.warn(
        { err: bullpenErrorText(err) },
        "handleSell: falha ao buscar posições on-chain para hidratar venda",
      );
      ctx.onchainPositions = null;
    }
  }
  if (!ctx.onchainPositions) return null;
  return (
    ctx.onchainPositions.find((p) => p.slug === slug && p.outcome === outcome) ?? null
  );
}

/** Σ botShares dos keys do mesmo (slug, outcome), EXCETO o key informado. */
function sumSiblingBotShares(
  positions: PositionsMap,
  selfKey: string,
  slug: string,
  outcome: string,
): number {
  let sum = 0;
  for (const [k, rec] of Object.entries(positions)) {
    if (k === selfKey) continue;
    const parts = k.split("::");
    if (parts.length < 3) continue;
    const kSlug = parts[1]!;
    const kOutcome = parts.slice(2).join("::");
    if (kSlug === slug && kOutcome === outcome) sum += rec.botShares;
  }
  return sum;
}

const INSUFFICIENT_BALANCE_RE = /insufficient (balance|funds|pusd|usdc|collateral)|not enough (pusd|usdc|balance|funds)/i;

export function isInsufficientBalanceError(err: unknown): boolean {
  const text = err instanceof BullpenCliError ? `${err.stderr} ${err.stdout}` : String(err);
  return INSUFFICIENT_BALANCE_RE.test(text);
}

export async function handleBuy(
  ctx: CopyContext,
  trader: string,
  trade: NormalizedTrade,
): Promise<PositionsMap> {
  const key = positionKey(trader, trade.slug, trade.outcome);
  const prev = getPosition(ctx.positions, key);
  const priorTraderShares = prev?.traderShares ?? 0;

  // Sem override (caso comum: balancer OFF), cai no config fixo histórico.
  const effectiveBuyUsd = ctx.overrideBuySizeUsd ?? config.copyAmountUsd;
  const wasOverridden = ctx.overrideBuySizeUsd !== undefined;
  // Consome o override agora — se algo falhar, o próximo BUY não herda esse valor.
  ctx.overrideBuySizeUsd = undefined;

  logEvent(
    "info",
    "buy_attempt",
    {
      trader,
      slug: trade.slug,
      outcome: trade.outcome,
      sourceShares: trade.shares,
      amountUsd: effectiveBuyUsd,
      sizing: wasOverridden ? "balanced" : "fixed",
    },
    "copiando COMPRA",
  );

  try {
    const result = await runBullpen(
      ["polymarket", "buy", trade.slug, trade.outcome, String(effectiveBuyUsd)],
      { schema: buyResponseSchema, mutating: true },
    );
    let { sharesFilled, fillPriceAvg } = extractFill(result);
    let fillSource: "parse" | "activity-fallback" = "parse";

    if (sharesFilled === 0) {
      logger.warn(
        { slug: trade.slug, raw: rawSummary(result) },
        "COMPRA: shares=0 na análise — tentando fallback via activity",
      );
      const verified = await verifyFillViaActivity(trade.conditionId, "BUY");
      if (verified && verified.sharesFilled > 0) {
        sharesFilled = verified.sharesFilled;
        fillPriceAvg = verified.fillPriceAvg;
        fillSource = "activity-fallback";
        logEvent(
          "info",
          "fill_recovered",
          {
            slug: trade.slug,
            shares: sharesFilled,
            price: fillPriceAvg,
            source: fillSource,
          },
          "COMPRA: fill recuperado via activity",
        );
      }
    }

    const prevBotShares = prev?.botShares ?? 0;
    const prevAvg = prev?.avgEntryPrice ?? 0;
    const newBotShares = prevBotShares + sharesFilled;
    const newAvg =
      newBotShares > 0
        ? (prevBotShares * prevAvg + sharesFilled * fillPriceAvg) / newBotShares
        : 0;

    const nextPositions = upsertPosition(ctx.positions, key, {
      traderShares: priorTraderShares + trade.shares,
      botShares: newBotShares,
      avgEntryPrice: newAvg,
    });

    await appendTradeRow({
      id: `${trade.id}::bot`,
      ts: new Date().toISOString(),
      trader,
      market: trade.slug,
      title: trade.title,
      outcome: trade.outcome,
      side: "buy",
      sharesRequested: 0, // tamanho em USD, não em shares
      sharesFilled,
      fillPriceAvg,
      notionalUsd: effectiveBuyUsd,
      status: sharesFilled > 0 ? "filled" : "unknown",
      conditionId: trade.conditionId,
      sourceTradeId: trade.id,
    });

    ctx.positions = nextPositions;
    return nextPositions;
  } catch (err) {
    const errMsg = bullpenErrorText(err);
    logEvent("error", "buy_failed", { err: errMsg, trader, slug: trade.slug }, "COMPRA falhou");
    if (isInsufficientBalanceError(err)) {
      ctx.skipBuysReason = "saldo insuficiente";
      logEvent(
        "warn",
        "insufficient_balance",
        { trader, slug: trade.slug },
        "saldo insuficiente detectado — pulando compras restantes deste ciclo",
      );
    }
    // A falha já foi auditada em bot_events (logEvent acima). Só persiste a linha
    // 'failed' em operations se o usuário optou por isso — esses registros não têm
    // impacto em P&L/KPIs e dominam a tabela (ver config.logFailedTrades).
    if (config.logFailedTrades) {
      await appendTradeRow({
        id: `${trade.id}::bot`,
        ts: new Date().toISOString(),
        trader,
        market: trade.slug,
        title: trade.title,
        outcome: trade.outcome,
        side: "buy",
        sharesRequested: 0,
        sharesFilled: 0,
        fillPriceAvg: 0,
        notionalUsd: effectiveBuyUsd,
        status: "failed",
        error: errMsg.slice(0, 500),
        conditionId: trade.conditionId,
        sourceTradeId: trade.id,
      });
    }
    // ainda assim, refletir o trade do trader em traderShares (para sell ratio)
    return upsertPosition(ctx.positions, key, {
      traderShares: priorTraderShares + trade.shares,
    });
  }
}

export async function handleSell(
  ctx: CopyContext,
  trader: string,
  trade: NormalizedTrade,
): Promise<PositionsMap> {
  const key = positionKey(trader, trade.slug, trade.outcome);
  const prev = getPosition(ctx.positions, key);
  const priorTraderShares = prev?.traderShares ?? 0;
  let botShares = prev?.botShares ?? 0;
  let avgEntry = prev?.avgEntryPrice ?? 0;

  // Copiar a SAÍDA da fonte é o propósito do bot. Quando a memória perdeu as shares
  // (BUY filou 'unknown' e nasceu com botShares=0) mas o bot DETÉM a posição on-chain,
  // hidrata botShares/avgEntry do estado real antes de decidir — senão toda venda copiada
  // abortaria por "bot não tem posição", deixando o capital preso até a resolução.
  if (botShares <= 0) {
    const onchain = await findOnchainPosition(ctx, trade.slug, trade.outcome);
    if (onchain) {
      const hydrated = hydrateBotSharesForSell({
        trackedBotShares: botShares,
        onchainShares: onchain.shares,
        onchainAvgPrice: onchain.avg_price ?? 0,
        siblingTrackedBotShares: sumSiblingBotShares(ctx.positions, key, trade.slug, trade.outcome),
      });
      if (hydrated) {
        botShares = hydrated.botShares;
        avgEntry = hydrated.avgEntryPrice;
        logEvent(
          "info",
          "sell_hydrated",
          { trader, slug: trade.slug, outcome: trade.outcome, botShares, avgEntry, source: "onchain" },
          "VENDA: posição hidratada do on-chain (memória estava 0)",
        );
      }
    }
  }

  const botSharesToSell = computeBotSharesToSell(botShares, priorTraderShares, trade.shares);
  const newTraderShares = Math.max(0, priorTraderShares - trade.shares);

  if (botSharesToSell <= 0) {
    logger.info(
      { trader, slug: trade.slug, botShares, priorTraderShares, sold: trade.shares },
      "VENDA ignorada (bot não tem posição proporcional para vender)",
    );
    return upsertPosition(ctx.positions, key, {
      traderShares: newTraderShares,
    });
  }

  logEvent(
    "info",
    "sell_attempt",
    { trader, slug: trade.slug, outcome: trade.outcome, botSharesToSell },
    "copiando VENDA",
  );

  try {
    const result = await runBullpen(
      ["polymarket", "sell", trade.slug, trade.outcome, String(botSharesToSell)],
      { schema: sellResponseSchema, mutating: true },
    );
    let { sharesFilled, fillPriceAvg } = extractFill(result);
    let fillSource: "parse" | "activity-fallback" = "parse";

    if (sharesFilled === 0) {
      logger.warn(
        { slug: trade.slug, raw: rawSummary(result) },
        "VENDA: shares=0 na análise — tentando fallback via activity",
      );
      const verified = await verifyFillViaActivity(trade.conditionId, "SELL");
      if (verified && verified.sharesFilled > 0) {
        sharesFilled = verified.sharesFilled;
        fillPriceAvg = verified.fillPriceAvg;
        fillSource = "activity-fallback";
        logEvent(
          "info",
          "fill_recovered",
          {
            slug: trade.slug,
            shares: sharesFilled,
            price: fillPriceAvg,
            source: fillSource,
          },
          "VENDA: fill recuperado via activity",
        );
      }
    }
    const realPnl = (fillPriceAvg - avgEntry) * sharesFilled;

    const nextPositions = upsertPosition(ctx.positions, key, {
      traderShares: newTraderShares,
      botShares: Math.max(0, botShares - sharesFilled),
      // Persiste o avgEntry (possivelmente hidratado do on-chain) p/ uma venda parcial
      // futura calcular P&L com a base certa. No caso comum é o mesmo valor de antes.
      avgEntryPrice: avgEntry,
    });

    await appendTradeRow({
      id: `${trade.id}::bot`,
      ts: new Date().toISOString(),
      trader,
      market: trade.slug,
      title: trade.title,
      outcome: trade.outcome,
      side: "sell",
      sharesRequested: botSharesToSell,
      sharesFilled,
      fillPriceAvg,
      notionalUsd: sharesFilled * fillPriceAvg,
      status: sharesFilled >= botSharesToSell ? "filled" : sharesFilled > 0 ? "partial" : "unknown",
      pnlRealizedUsd: realPnl,
      conditionId: trade.conditionId,
      sourceTradeId: trade.id,
    });

    ctx.positions = nextPositions;
    return nextPositions;
  } catch (err) {
    const errMsg = bullpenErrorText(err);
    logEvent("error", "sell_failed", { err: errMsg, trader, slug: trade.slug }, "VENDA falhou");
    // Falha já auditada em bot_events. Só persiste a linha 'failed' em operations se
    // o usuário optou (ver config.logFailedTrades) — sem impacto em P&L/KPIs.
    if (config.logFailedTrades) {
      await appendTradeRow({
        id: `${trade.id}::bot`,
        ts: new Date().toISOString(),
        trader,
        market: trade.slug,
        title: trade.title,
        outcome: trade.outcome,
        side: "sell",
        sharesRequested: botSharesToSell,
        sharesFilled: 0,
        fillPriceAvg: 0,
        notionalUsd: 0,
        status: "failed",
        error: errMsg.slice(0, 500),
        conditionId: trade.conditionId,
        sourceTradeId: trade.id,
      });
    }
    return upsertPosition(ctx.positions, key, {
      traderShares: newTraderShares,
    });
  }
}

export async function handleTradeEvent(
  ctx: CopyContext,
  trader: string,
  trade: NormalizedTrade,
): Promise<PositionsMap> {
  if (trade.side === "buy") return handleBuy(ctx, trader, trade);
  return handleSell(ctx, trader, trade);
}
