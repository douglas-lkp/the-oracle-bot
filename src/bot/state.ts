import {
  dbReadImmediateSignalMs,
  dbReadPositions,
  dbReadSeen,
  dbSaveImmediateSignalMs,
  dbSavePositions,
  dbSaveSeen,
} from "../db/sink.js";

export type Outcome = "Yes" | "No" | string;

export interface PositionRecord {
  traderShares: number;
  botShares: number;
  avgEntryPrice: number;
  firstSeenAt: string;
  lastUpdatedAt: string;
  /**
   * Set pela reconciliação quando a posição on-chain sumiu (redeem/liquidação
   * que o bot não disparou) e botShares foi zerado. Marker pra distinguir do
   * "fechado por sell normal" no painel.
   */
  closedReconciledAt?: string;
}

export type PositionKey = string;
export type PositionsMap = Record<PositionKey, PositionRecord>;
export type SeenMap = Record<string, string[]>;

export function positionKey(trader: string, slug: string, outcome: string): PositionKey {
  return `${trader.toLowerCase()}::${slug}::${outcome}`;
}

// ---------- Seen (trade IDs por trader) ----------

export async function loadSeen(): Promise<SeenMap> {
  return dbReadSeen();
}

export async function saveSeen(map: SeenMap): Promise<void> {
  // Fonte única no DB (cutover DB-only): erro de gravação propaga, não é mascarado.
  await dbSaveSeen(map);
}

export function hasSeen(map: SeenMap, trader: string, tradeId: string): boolean {
  const key = trader.toLowerCase();
  return !!map[key]?.includes(tradeId);
}

export function markSeen(map: SeenMap, trader: string, tradeId: string): SeenMap {
  const key = trader.toLowerCase();
  const existing = map[key] ?? [];
  if (existing.includes(tradeId)) return map;
  const next = [...existing, tradeId];
  // cap a 500 últimos para não inchar
  const capped = next.length > 500 ? next.slice(next.length - 500) : next;
  return { ...map, [key]: capped };
}

export function isSeenBootstrapEmpty(map: SeenMap): boolean {
  return Object.keys(map).length === 0;
}

// ---------- Mercados imediatos (último sinal) ----------

/** Carrega o timestamp do último sinal imediato (epoch ms), ou null se nunca houve. */
export async function loadImmediateSignalMs(): Promise<number | null> {
  return dbReadImmediateSignalMs();
}

/** Persiste o timestamp do último sinal imediato. Fail-open no sink (derivado, não-dinheiro). */
export async function saveImmediateSignalMs(ms: number): Promise<void> {
  await dbSaveImmediateSignalMs(ms);
}

// ---------- Positions ----------

export async function loadPositions(): Promise<PositionsMap> {
  return dbReadPositions();
}

export async function savePositions(map: PositionsMap): Promise<void> {
  // Fonte única no DB (cutover DB-only): erro de gravação propaga, não é mascarado.
  await dbSavePositions(map);
}

export function getPosition(map: PositionsMap, key: PositionKey): PositionRecord | undefined {
  return map[key];
}

export function upsertPosition(
  map: PositionsMap,
  key: PositionKey,
  patch: Partial<PositionRecord>,
): PositionsMap {
  const now = new Date().toISOString();
  const prev = map[key];
  const next: PositionRecord = {
    traderShares: patch.traderShares ?? prev?.traderShares ?? 0,
    botShares: patch.botShares ?? prev?.botShares ?? 0,
    avgEntryPrice: patch.avgEntryPrice ?? prev?.avgEntryPrice ?? 0,
    firstSeenAt: prev?.firstSeenAt ?? now,
    lastUpdatedAt: now,
  };
  // Se a posição voltou a ter shares (re-open após reconciliação), o marker
  // de fechamento perde sentido — limpa pra não confundir o painel.
  if (next.botShares <= 0 && prev?.closedReconciledAt) {
    next.closedReconciledAt = prev.closedReconciledAt;
  }
  return { ...map, [key]: next };
}

/**
 * Proporção: vende fração equivalente à fração que o trader vendeu.
 * fraction = sharesVendidasPeloTrader / priorTraderShares
 * botSharesToSell = floor(botShares * fraction)
 */
export function computeBotSharesToSell(
  botShares: number,
  priorTraderShares: number,
  sharesSoldByTrader: number,
): number {
  if (priorTraderShares <= 0 || botShares <= 0 || sharesSoldByTrader <= 0) return 0;
  const fraction = Math.min(1, sharesSoldByTrader / priorTraderShares);
  return Math.floor(botShares * fraction);
}
