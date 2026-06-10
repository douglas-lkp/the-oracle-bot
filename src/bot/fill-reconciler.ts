/**
 * Reconciliador de FILL: corrige buys gravados como `status='unknown'`.
 *
 * Contexto: na Polymarket o fill liquida ASSÍNCRONO. O `bullpen buy` retorna antes de o
 * fill aparecer na atividade, e o fallback `verifyFillViaActivity` (copier.ts) roda logo
 * em seguida — frequentemente ANTES de o indexador acompanhar. Quando ambos veem 0, o buy
 * nasce `status='unknown'` ([copier.ts](copier.ts)) e NUNCA é reconciliado depois: o dedup
 * por `seen` (loop.ts) garante que o mesmo source-trade não é reprocessado, então nasceu
 * `unknown`, morre `unknown`. Resultado em prod: ~70% dos buys congelados em `unknown`,
 * sumindo de `buysFilled`/`totalNotionalUsd`/`executedTrades` (todo KPI que filtra
 * status IN ('filled','partial',...)). P&L NÃO é afetado (vem de pnl_realized_usd nos
 * fechamentos), só os KPIs de compra/volume subcontam. Diagnóstico completo em
 * docs/plans/reconciliacao-buy-status-unknown.md.
 *
 * Critério de flip `unknown → filled` (= Opção A do plano): um buy `unknown` filou de fato
 * quando a condição dele tem EVIDÊNCIA de que recebeu posição:
 *   - posição on-chain ABERTA (a wallet detém shares dessa condição agora), OU
 *   - um FECHAMENTO no ledger (redeem/sell/loss/expired) — não se resgata/vende/perde o
 *     que nunca se teve.
 * Sem nenhuma das duas, o `unknown` fica como está (genuinamente ambíguo — não fabrica
 * fill). A reconciliação em prod bate 100% no nível de condição (toda condição comprada
 * está aberta OU fechada), então o flip cobre o backlog inteiro sem resíduo.
 *
 * NÃO mexe em P&L: status do buy não carrega pnl_realized_usd.
 *
 * Recupera shares/preço REAIS quando o casamento é INEQUÍVOCO (backfillForRow): se a
 * (condition,outcome) tem um único buy no ledger e há posição on-chain viva pra ela, toda
 * a posição é desse buy — grava shares_filled/fill_price_avg do on-chain, tornando o
 * slippage mensurável. No caso de ACUMULAÇÃO (vários buys na mesma condição) o agregado
 * on-chain é ambíguo → NÃO fabrica atribuição, mantém só o flip de status (histórico).
 *
 * Idempotente: re-grava a MESMA linha via upsert por `id` (operations-repo) com status
 * trocado — last-write-wins, `ts`/`created_at` preservados. Re-rodar só pega buys que
 * ainda estão `unknown`; um já flipado some do conjunto.
 */
import { fetchOnchainPositions } from "./reconcile.js";
import type { Position } from "../bullpen/schemas.js";
import { appendTradeRow, readTrades, type TradeJournalRow } from "../lib/trades-journal.js";
import { logger } from "../logger.js";
import { BullpenCliError } from "../bullpen/exec.js";

/** Sides que representam SAÍDA de capital — evidência de que a condição filou. */
const CLOSED_SIDES = new Set<TradeJournalRow["side"]>(["sell", "redeem", "expired", "loss"]);

export interface FillReconcileOutcome {
  ok: true;
  /** Quantos buys `unknown` existiam no ledger. */
  scanned: number;
  /** Quantos foram (ou seriam, em dryRun) flipados para `filled`. */
  flipped: number;
  /** Subconjunto dos flipados que também teve shares/preço REAIS recuperados do on-chain. */
  backfilled: number;
  /** `unknown` sem evidência — deixados como estão. */
  skipped: number;
  dryRun: boolean;
}

export interface FillReconcileError {
  ok: false;
  error: string;
}

export interface RunFillReconcilerOptions {
  /** Se true, NÃO grava — só conta o que flipariaria. Default: false (aplica). */
  dryRun?: boolean;
  /**
   * Se true, consulta posições on-chain (Bullpen) e soma os condition_ids abertos à
   * evidência. Default: true (caminho runtime). O one-shot pode passar false para uma
   * varredura determinística só-ledger, independente da wallet do Bullpen CLI.
   */
  includeOnchain?: boolean;
}

/**
 * PURO: dado as linhas do ledger e os condition_ids com posição on-chain aberta, devolve
 * os buys `unknown` que devem virar `filled`. Critério acima (fechamento no ledger OU
 * posição on-chain). Sem I/O — testável e determinístico.
 */
export function selectUnknownBuysToFill(
  rows: TradeJournalRow[],
  onchainConds: Set<string>,
): TradeJournalRow[] {
  const closedConds = new Set<string>();
  for (const r of rows) {
    if (CLOSED_SIDES.has(r.side) && r.conditionId) closedConds.add(r.conditionId);
  }
  return rows.filter(
    (r) =>
      r.side === "buy" &&
      r.status === "unknown" &&
      Boolean(r.conditionId) &&
      (closedConds.has(r.conditionId!) || onchainConds.has(r.conditionId!)),
  );
}

export interface FillBackfill {
  sharesFilled: number;
  fillPriceAvg: number;
}

/**
 * PURO: para um buy `unknown` sendo flipado, decide se dá pra recuperar shares/preço REAIS
 * da posição on-chain viva. Só devolve valores quando o casamento é INEQUÍVOCO — a
 * (condition,outcome) tem UM único buy no ledger (este) e existe posição on-chain pra ela.
 * Aí toda a posição viva é deste buy (se tivesse vendido/resgatado não estaria aberta).
 * Multi-buy na mesma condição (o caso de acumulação) é ambíguo: o agregado on-chain não se
 * divide com segurança entre os buys → devolve null (mantém só o flip de status). Sem I/O.
 */
export function backfillForRow(
  row: TradeJournalRow,
  allRows: TradeJournalRow[],
  onchainByKey: Map<string, { shares: number; avgPrice: number }>,
): FillBackfill | null {
  if (!row.conditionId) return null;
  const pos = onchainByKey.get(`${row.conditionId}::${row.outcome}`);
  if (!pos || !(pos.shares > 0)) return null;
  let buyCount = 0;
  for (const r of allRows) {
    if (r.side === "buy" && r.conditionId === row.conditionId && r.outcome === row.outcome) {
      buyCount += 1;
      if (buyCount > 1) return null; // acumulação → ambíguo, não fabrica atribuição
    }
  }
  if (buyCount !== 1) return null;
  return { sharesFilled: pos.shares, fillPriceAvg: pos.avgPrice };
}

/** Indexa as posições on-chain por `${condition_id}::${outcome}` (shares + avg_price). */
function onchainByKeyFrom(positions: Position[]): Map<string, { shares: number; avgPrice: number }> {
  const m = new Map<string, { shares: number; avgPrice: number }>();
  for (const p of positions) {
    if (!p.condition_id) continue;
    m.set(`${p.condition_id}::${p.outcome}`, { shares: p.shares, avgPrice: p.avg_price ?? 0 });
  }
  return m;
}

/**
 * Orquestração: lê o ledger, coleta evidência (ledger + opcionalmente on-chain), flipa os
 * `unknown` com evidência para `filled` (upsert por id) e loga um resumo. Falhas viram
 * { ok: false } (leitura do ledger) ou warn+segue (on-chain indisponível / gravação de uma
 * linha) — nunca derruba o tick. Compartilhada entre o scheduler do bot e o one-shot.
 */
export async function runFillReconciler(
  opts: RunFillReconcilerOptions = {},
): Promise<FillReconcileOutcome | FillReconcileError> {
  const dryRun = opts.dryRun ?? false;
  const includeOnchain = opts.includeOnchain ?? true;

  let rows: TradeJournalRow[];
  try {
    rows = await readTrades();
  } catch (err) {
    return { ok: false, error: `readTrades: ${String(err)}` };
  }

  const scanned = rows.filter((r) => r.side === "buy" && r.status === "unknown").length;
  if (scanned === 0) {
    logger.debug("reconciliador de fill: nenhum buy unknown");
    return { ok: true, scanned: 0, flipped: 0, backfilled: 0, skipped: 0, dryRun };
  }

  // On-chain é UMA das fontes de evidência (pega posições ainda abertas). Indisponível ou
  // com falha → segue só com a evidência do ledger (fechamentos), que cobre o backlog
  // fechado. Não aborta: melhor flipar o que dá do que não flipar nada. Guardamos as
  // posições inteiras (não só os condition_ids) p/ o backfill de shares/preço.
  let onchainConds = new Set<string>();
  let onchainByKey = new Map<string, { shares: number; avgPrice: number }>();
  if (includeOnchain) {
    try {
      const positions = await fetchOnchainPositions();
      onchainConds = new Set(positions.map((p) => p.condition_id).filter(Boolean));
      onchainByKey = onchainByKeyFrom(positions);
    } catch (err) {
      const detail =
        err instanceof BullpenCliError ? err.stderr || err.stdout || err.message : String(err);
      logger.warn(
        { err: detail },
        "reconciliador de fill: on-chain indisponível — usando só evidência do ledger",
      );
    }
  }

  const toFlip = selectUnknownBuysToFill(rows, onchainConds);
  const matched = toFlip.length;
  // Quantos teriam shares/preço recuperados — contado mesmo em dryRun (pré-visualização).
  const backfillable = toFlip.filter((r) => backfillForRow(r, rows, onchainByKey) !== null).length;

  let flipped = 0;
  let backfilled = 0;
  if (!dryRun) {
    for (const row of toFlip) {
      const bf = backfillForRow(row, rows, onchainByKey);
      const next: TradeJournalRow = bf
        ? { ...row, status: "filled", sharesFilled: bf.sharesFilled, fillPriceAvg: bf.fillPriceAvg }
        : { ...row, status: "filled" };
      try {
        // Re-grava a MESMA linha (mesmo id) trocando status (+ shares/preço quando inequívoco).
        // Upsert por PK = idempotente.
        await appendTradeRow(next);
        flipped += 1;
        if (bf) backfilled += 1;
      } catch (err) {
        // Não trava os outros flips: loga e segue. O próximo ciclo re-tenta (ainda unknown).
        logger.error(
          { err: String(err), id: row.id, cond: row.conditionId },
          "reconciliador de fill: falha ao atualizar status (seguindo)",
        );
      }
    }
  }

  const result: FillReconcileOutcome = {
    ok: true,
    scanned,
    flipped: dryRun ? matched : flipped,
    backfilled: dryRun ? backfillable : backfilled,
    skipped: scanned - matched,
    dryRun,
  };
  logger.info(
    { scanned, matched, flipped: result.flipped, backfilled: result.backfilled, skipped: result.skipped, dryRun },
    "reconciliador de fill concluído",
  );
  return result;
}
