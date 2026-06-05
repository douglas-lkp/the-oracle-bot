import { categorizeMarket } from "../shared/aggregators.js";

// /api/positions → POSITION[]
//
// Backend devolve { positions: Position[], activeCount, redeemableCount,
// updatedAt, stale, error }. Mapeamos para o shape do design.

export function adaptPositions(raw) {
  const list = Array.isArray(raw?.positions) ? raw.positions : [];
  return {
    items: list.map((p) => {
      const shares = typeof p.shares === "number" ? p.shares : 0;
      const avgPrice = typeof p.avg_price === "number" ? p.avg_price : 0;
      const currentPrice = typeof p.current_price === "number" ? p.current_price : 0;
      const invested = shares * avgPrice;
      const currentValue = shares * currentPrice;
      const pnl = typeof p.unrealized_pnl === "number" ? p.unrealized_pnl : currentValue - invested;
      const expires = p.end_date_iso ? parseEndDate(p.end_date_iso) : null;
      const market = p.market || p.title || p.slug;
      return {
        slug: p.slug,
        market,
        outcome: p.outcome,
        invested,
        shares,
        currentPrice,
        currentValue,
        pnl,
        expires,
        status: p.redeemable ? "redeemable" : "open",
        category: p.category || categorizeMarket(market),
      };
    }),
    activeCount: raw?.activeCount ?? null,
    redeemableCount: raw?.redeemableCount ?? null,
    stale: !!raw?.stale,
    error: raw?.error ?? null,
  };
}

// Backend pode mandar "YYYY-MM-DD" puro (interpretar como fim do dia UTC, igual ao server).
function parseEndDate(iso) {
  const norm = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T23:59:59Z` : iso;
  const d = new Date(norm);
  return Number.isFinite(d.getTime()) ? d : null;
}
