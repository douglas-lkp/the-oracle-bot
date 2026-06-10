// /api/stats → { KPIS, WALLET, BOT }
//
// O backend não persiste a série histórica de PnL nem o snapshot do tick
// anterior. `pnlRealizedPrev` é mantido client-side via o callback `prev`
// passado pelo usePoll (segundo argumento do adapter).

export function adaptStats(raw, prev) {
  const wallet = raw?.wallet ?? {};
  const totalValue = wallet.totalValue ?? null;
  const cash = wallet.cashBalance ?? null;
  const positionsValue = wallet.walletValue ?? null;
  const unrealized = wallet.unrealizedPnl ?? null;
  const unrealizedPct =
    unrealized != null && totalValue != null && totalValue - unrealized !== 0
      ? unrealized / (totalValue - unrealized)
      : null;

  const realized = typeof raw?.realizedPnl === "number" ? raw.realizedPnl : 0;
  const prevRealized = prev?.kpis?.pnlRealized;

  // Status simples: rodando ou parado. Erros de canal (CLI/snapshot) viram
  // banner separado — não poluem o status pill, que reflete só o loop do bot.
  const status = raw?.botRunning ? "running" : "stopped";

  const kpis = {
    pnlRealized: realized,
    pnlRealizedPrev: Number.isFinite(prevRealized) ? prevRealized : realized,
    winrate: typeof raw?.winRate === "number" ? raw.winRate : null,
    trades: raw?.closedTrades ?? 0,
    wins: raw?.winners ?? 0,
    losses: raw?.losers ?? 0,
    totalNotionalUsd: raw?.totalNotionalUsd ?? null,
    buysFilled: raw?.buysFilled ?? 0,
    marketsBought: raw?.marketsBought ?? 0,
    capitalAtRisk: raw?.capitalAtRisk ?? null,
    pnlTotalUsd: raw?.pnlTotalUsd ?? null,
  };

  const walletOut = {
    total: totalValue,
    cash,
    unrealized,
    unrealizedPct,
    // Realizado segundo a Bullpen (sem taxa de compra) — só para a reconciliação do hero.
    bullpenRealized: typeof wallet.bullpenRealizedPnl === "number" ? wallet.bullpenRealizedPnl : null,
    positionsValue,
    positionsCount: wallet.activePositions ?? null,
    redeemable: wallet.redeemableCount ?? 0,
    lastSnapshot: wallet.updatedAt ? new Date(wallet.updatedAt) : null,
    lastSuccessAt: wallet.lastSuccessAt ?? null,
    stale: !!wallet.stale,
    error: wallet.error ?? null,
    // Sessão da Bullpen expirada → banner vermelho de alerta máximo (faça `bullpen login`).
    authExpired: !!wallet.authExpired,
  };

  const bot = {
    status,
    running: !!raw?.botRunning,
    betSize: raw?.copyAmountUsd ?? null,
    maxExpiry: raw?.maxMarketDurationDays ?? null,
    balancerEnabled: typeof raw?.balancerEnabled === "boolean" ? raw.balancerEnabled : null,
    immediateMarketsEnabled:
      typeof raw?.immediateMarketsEnabled === "boolean" ? raw.immediateMarketsEnabled : null,
    oracleVersion: raw?.version ?? null,
    walletError: wallet.error ?? null,
    walletStale: !!wallet.stale,
  };

  return { kpis, wallet: walletOut, bot, deadlineBuckets: raw?.deadlineBuckets ?? null };
}
