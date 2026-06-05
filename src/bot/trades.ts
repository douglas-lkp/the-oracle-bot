import { runBullpen } from "../bullpen/exec.js";
import { activityResponseSchema, positionsResponseSchema } from "../bullpen/schemas.js";

export interface NormalizedTrade {
  id: string;
  ts: string;
  slug: string;
  outcome: string;
  side: "buy" | "sell";
  shares: number;
  notionalUsd: number;
  fillPrice: number;
  conditionId: string;
  title: string | null;
  eventSlug: string | null;
}

export async function fetchTraderTrades(
  wallet: string,
  limit = 25,
): Promise<NormalizedTrade[]> {
  const raw = await runBullpen(
    ["polymarket", "activity", "--address", wallet, "--type", "trade", "--limit", String(limit)],
    { schema: activityResponseSchema, mutating: false },
  );

  return raw.activities.map((a) => ({
    id: a.transaction_hash,
    ts: a.timestamp,
    slug: a.slug,
    outcome: a.outcome,
    side: a.side === "BUY" ? "buy" : "sell",
    shares: a.size,
    notionalUsd: a.usdc_size,
    fillPrice: a.price,
    conditionId: a.condition_id,
    title: a.title ?? null,
    eventSlug: a.event_slug ?? null,
  }));
}

export interface TraderPositionSnapshot {
  slug: string;
  outcome: string;
  shares: number;
  conditionId: string;
  // current_price vem do bullpen como opcional; balancer layer 2 precisa para
  // calcular peso da posição no portfolio (notional = shares × current_price).
  currentPrice?: number;
}

export async function fetchTraderPositions(wallet: string): Promise<TraderPositionSnapshot[]> {
  const raw = await runBullpen(
    ["polymarket", "positions", "--address", wallet],
    { schema: positionsResponseSchema, mutating: false },
  );
  return raw.positions.map((p) => ({
    slug: p.slug,
    outcome: p.outcome,
    shares: p.shares,
    conditionId: p.condition_id,
    currentPrice: p.current_price,
  }));
}
