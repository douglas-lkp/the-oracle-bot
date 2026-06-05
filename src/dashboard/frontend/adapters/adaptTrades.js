// /api/trades → TRADES[]
//
// Backend devolve { trades: TradeJournalRow[] } (mais recente primeiro).
// Mapeamos para o shape do design (BUY/SELL/REDEEM, status filled/...).

export function adaptTrades(raw, _prev, now = Date.now()) {
  const list = Array.isArray(raw?.trades) ? raw.trades : [];
  return list.map((t) => {
    const tsMs = Date.parse(t.ts);
    const ts = Number.isFinite(tsMs) ? new Date(tsMs) : null;
    const sideRaw = (t.side ?? "").toLowerCase();
    const action = sideRaw === "redeem" ? "REDEEM" : sideRaw === "sell" ? "SELL" : "BUY";
    // Backend usa "redeem" como status próprio — design trata como "filled" visual.
    const status = t.status === "redeem" ? "filled" : t.status;
    return {
      id: t.id,
      ts,
      action,
      trader: t.trader || null,
      slug: t.market,
      market: t.title || t.market,
      outcome: t.outcome,
      shares: typeof t.sharesFilled === "number" ? t.sharesFilled : 0,
      price: typeof t.fillPriceAvg === "number" ? t.fillPriceAvg : 0,
      usd: typeof t.notionalUsd === "number" ? t.notionalUsd : 0,
      status,
      reason: t.error ?? null,
      pnl: typeof t.pnlRealizedUsd === "number" ? t.pnlRealizedUsd : null,
      fresh: ts ? now - ts.getTime() < 60_000 : false,
    };
  });
}
