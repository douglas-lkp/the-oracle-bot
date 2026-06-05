import { dbAppendPnlSnapshot, dbReadPnlHistory } from "../db/sink.js";

export interface PnlSnapshot {
  ts: string;
  realizedPnl: number;
}

export type PnlWindow = "1d" | "7d" | "30d" | "ytd" | "all";

/** Append-only no DB (pnl_snapshots). DERIVADO: a gravação é fail-open (ver sink.ts). */
export async function appendPnlSnapshot(s: PnlSnapshot): Promise<void> {
  await dbAppendPnlSnapshot(s);
}

let cache: { at: number; rows: PnlSnapshot[] } | null = null;
const CACHE_TTL_MS = 30_000;

/**
 * Lê a série inteira do MySQL (ordem cronológica; filtro/downsample seguem em JS no
 * dashboard). Cache em memória 30s para amortizar os polls do painel.
 */
export async function readPnlHistory(): Promise<PnlSnapshot[]> {
  const now = Date.now();
  if (cache && now - cache.at < CACHE_TTL_MS) return cache.rows;
  const rows = await dbReadPnlHistory();
  cache = { at: now, rows };
  return rows;
}

export function filterByWindow(history: PnlSnapshot[], window: PnlWindow): PnlSnapshot[] {
  if (window === "all") return history;
  const now = Date.now();
  let cutoff: number;
  if (window === "1d") cutoff = now - 86_400_000;
  else if (window === "7d") cutoff = now - 7 * 86_400_000;
  else if (window === "30d") cutoff = now - 30 * 86_400_000;
  else if (window === "ytd") cutoff = new Date(new Date().getFullYear(), 0, 1).getTime();
  else cutoff = 0;
  return history.filter((s) => new Date(s.ts).getTime() >= cutoff);
}

/**
 * Bucket-average para ~targetPoints. Retorna array flat de realizedPnl (compatível com
 * AreaChart sem refactor). Se há menos pontos que o alvo, devolve todos sem reduzir.
 */
export function downsample(snapshots: PnlSnapshot[], targetPoints: number): number[] {
  if (snapshots.length <= targetPoints) return snapshots.map((s) => s.realizedPnl);
  const out: number[] = [];
  const bucketSize = snapshots.length / targetPoints;
  for (let i = 0; i < targetPoints; i++) {
    const start = Math.floor(i * bucketSize);
    const end = Math.floor((i + 1) * bucketSize);
    let sum = 0;
    for (let j = start; j < end; j++) sum += snapshots[j]!.realizedPnl;
    out.push(sum / (end - start));
  }
  return out;
}
