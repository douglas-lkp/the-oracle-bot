/**
 * Reconciliação entre `data/positions.json` (estado local rastreado pelo bot)
 * e o estado real on-chain via `bullpen polymarket positions`.
 *
 * Motivação: o bot só muta positions.json em resposta a trades que ele mesmo
 * dispara. Redeem automático, liquidação NEG_RISK ou venda manual passam
 * despercebidos — `botShares > 0` fica para sempre no local mesmo sem posição
 * real. O painel conta isso como "1 mercado", inflando exposição.
 *
 * Esta função é PURA: recebe (positions locais + positions on-chain), retorna
 * o diff classificado em 3 casos e o mapa final aplicado. Nada de I/O —
 * caller decide se persiste.
 */

import { runBullpen, BullpenCliError } from "../bullpen/exec.js";
import { positionsResponseSchema, type Position } from "../bullpen/schemas.js";
import { logger } from "../logger.js";
import { loadPositions, savePositions } from "./state.js";
import type { PositionKey, PositionsMap } from "./state.js";

export interface CaseAEntry {
  /** Chave local que foi fechada. */
  key: PositionKey;
  /** Snapshot de botShares/avgEntryPrice antes do fechamento — útil pro log. */
  prevBotShares: number;
  prevAvgPrice: number;
}

export interface CaseBEntry {
  key: PositionKey;
  prevBotShares: number;
  newBotShares: number;
  prevAvgPrice: number;
  newAvgPrice: number;
}

export interface CaseCEntry {
  key: PositionKey;
  conditionId: string;
  slug: string;
  outcome: string;
  shares: number;
  avgPrice: number;
}

export interface ReconcileDiff {
  /** Locais com botShares > 0 cuja posição on-chain sumiu (redeem/liquidação). */
  caseA: CaseAEntry[];
  /** Locais cujos botShares agregados divergem do on-chain — ajustados pro real. */
  caseB: CaseBEntry[];
  /** Posições on-chain sem registro local — bucket "unattributed". */
  caseC: CaseCEntry[];
  summary: {
    closed: number;
    adjusted: number;
    manualDetected: number;
  };
}

export interface ReconcileResult {
  applied: PositionsMap;
  diff: ReconcileDiff;
}

const UNATTRIBUTED_PREFIX = "unattributed";

function marketKey(slug: string, outcome: string): string {
  return `${slug}::${outcome}`;
}

function unattributedKey(conditionId: string, outcome: string): PositionKey {
  return `${UNATTRIBUTED_PREFIX}::${conditionId}::${outcome}`;
}

/**
 * Compara `local` (positions.json) com `onchain` (Bullpen positions). Retorna
 * o diff classificado e o mapa final ajustado.
 *
 * Match é por (slug, outcome) — o local fragmenta por trader (`${trader}::...`)
 * mas a wallet on-chain só conhece o agregado. Quando vários traders compartilham
 * o mesmo mercado, Case B escala os botShares de cada entrada proporcionalmente.
 *
 * `now` é injetado pra tornar a função testável determinística.
 */
export function reconcile(
  local: PositionsMap,
  onchain: Position[],
  now: string = new Date().toISOString(),
): ReconcileResult {
  // Indexa local por (slug, outcome) — agregando botShares e mantendo as
  // chaves originais pra escalar proporcionalmente em Case B.
  const localByMarket = new Map<string, { totalBotShares: number; keys: PositionKey[] }>();
  for (const [key, rec] of Object.entries(local)) {
    // chave canônica: `${trader}::${slug}::${outcome}` — outcomes podem conter
    // `::` em teoria? slugs não, mas pra robustez extraímos por split.
    const parts = key.split("::");
    if (parts.length < 3) continue;
    const slug = parts[1]!;
    const outcome = parts.slice(2).join("::");
    const mk = marketKey(slug, outcome);
    const cur = localByMarket.get(mk) ?? { totalBotShares: 0, keys: [] };
    cur.totalBotShares += rec.botShares;
    cur.keys.push(key);
    localByMarket.set(mk, cur);
  }

  const onchainByMarket = new Map<string, Position>();
  for (const p of onchain) {
    onchainByMarket.set(marketKey(p.slug, p.outcome), p);
  }

  const diff: ReconcileDiff = {
    caseA: [],
    caseB: [],
    caseC: [],
    summary: { closed: 0, adjusted: 0, manualDetected: 0 },
  };

  const next: PositionsMap = { ...local };

  // Case A — locais (com botShares > 0) cuja posição on-chain sumiu.
  for (const [mk, agg] of localByMarket) {
    if (onchainByMarket.has(mk)) continue;
    for (const k of agg.keys) {
      const rec = next[k]!;
      if (rec.botShares <= 0) continue;
      diff.caseA.push({
        key: k,
        prevBotShares: rec.botShares,
        prevAvgPrice: rec.avgEntryPrice,
      });
      next[k] = {
        ...rec,
        botShares: 0,
        closedReconciledAt: now,
        lastUpdatedAt: now,
      };
    }
  }
  diff.summary.closed = diff.caseA.length;

  // Cases B / C — itera o on-chain.
  for (const [mk, pos] of onchainByMarket) {
    const local = localByMarket.get(mk);

    if (!local || local.totalBotShares <= 0) {
      // Case C — on-chain existe mas não há registro local (ou só com botShares=0).
      const key = unattributedKey(pos.condition_id, pos.outcome);
      // Não sobrescreve se já existe um unattributed igual (re-execução idempotente).
      const existing = next[key];
      if (
        existing &&
        existing.botShares === pos.shares &&
        existing.avgEntryPrice === (pos.avg_price ?? 0)
      ) {
        continue;
      }
      diff.caseC.push({
        key,
        conditionId: pos.condition_id,
        slug: pos.slug,
        outcome: pos.outcome,
        shares: pos.shares,
        avgPrice: pos.avg_price ?? 0,
      });
      next[key] = {
        traderShares: 0,
        botShares: pos.shares,
        avgEntryPrice: pos.avg_price ?? 0,
        firstSeenAt: existing?.firstSeenAt ?? now,
        lastUpdatedAt: now,
      };
      continue;
    }

    if (local.totalBotShares === pos.shares) continue; // já bate, no-op

    // Case B — divergência. Escala botShares de cada entrada local
    // proporcionalmente para que a soma bata com o on-chain.
    const ratio = pos.shares / local.totalBotShares;
    for (const k of local.keys) {
      const rec = next[k]!;
      const newBotShares = Math.round(rec.botShares * ratio);
      const newAvgPrice = pos.avg_price ?? rec.avgEntryPrice;
      if (newBotShares === rec.botShares && newAvgPrice === rec.avgEntryPrice) continue;
      diff.caseB.push({
        key: k,
        prevBotShares: rec.botShares,
        newBotShares,
        prevAvgPrice: rec.avgEntryPrice,
        newAvgPrice,
      });
      next[k] = {
        ...rec,
        botShares: newBotShares,
        avgEntryPrice: newAvgPrice,
        lastUpdatedAt: now,
        // Se ajustou pra zero, marca como fechado por reconciliação também.
        ...(newBotShares === 0 ? { closedReconciledAt: now } : {}),
      };
    }
  }
  diff.summary.adjusted = diff.caseB.length;
  diff.summary.manualDetected = diff.caseC.length;

  return { applied: next, diff };
}

/** Lê o estado on-chain via Bullpen CLI. Pode lançar — caller decide. */
export async function fetchOnchainPositions(): Promise<Position[]> {
  const res = await runBullpen(["polymarket", "positions"], {
    schema: positionsResponseSchema,
    mutating: false,
    timeoutMs: 60_000,
  });
  return res.positions;
}

export interface RunReconciliationOptions {
  /** Se true, NÃO persiste — só retorna o diff. Default: false (aplica). */
  dryRun?: boolean;
}

export interface RunReconciliationOutcome {
  ok: true;
  diff: ReconcileDiff;
  applied: PositionsMap;
  dryRun: boolean;
}

export interface RunReconciliationError {
  ok: false;
  error: string;
}

/**
 * Orquestração: lê positions locais + on-chain, computa diff, aplica (ou não),
 * loga resumo. Wrap top-level em try/catch — falhas viram { ok: false } e não
 * derrubam o bot. Compartilhada entre o scheduler do bot e o endpoint do dashboard.
 */
export async function runReconciliation(
  opts: RunReconciliationOptions = {},
): Promise<RunReconciliationOutcome | RunReconciliationError> {
  const dryRun = opts.dryRun ?? false;
  let local: PositionsMap;
  let onchain: Position[];
  try {
    local = await loadPositions();
  } catch (err) {
    return { ok: false, error: `loadPositions: ${String(err)}` };
  }
  try {
    onchain = await fetchOnchainPositions();
  } catch (err) {
    const detail =
      err instanceof BullpenCliError ? err.stderr || err.stdout || err.message : String(err);
    return { ok: false, error: `bullpen positions: ${detail}` };
  }

  const { applied, diff } = reconcile(local, onchain);

  if (diff.caseC.length > 0) {
    logger.warn(
      { count: diff.caseC.length, keys: diff.caseC.map((c) => c.key) },
      "reconciliação: posições on-chain sem registro local (revisar)",
    );
  }

  if (!dryRun && (diff.summary.closed > 0 || diff.summary.adjusted > 0 || diff.summary.manualDetected > 0)) {
    try {
      await savePositions(applied);
    } catch (err) {
      return { ok: false, error: `savePositions: ${String(err)}` };
    }
  }

  logger.info(
    {
      dryRun,
      closed: diff.summary.closed,
      adjusted: diff.summary.adjusted,
      manualDetected: diff.summary.manualDetected,
    },
    "reconciliação concluída",
  );

  return { ok: true, diff, applied, dryRun };
}

