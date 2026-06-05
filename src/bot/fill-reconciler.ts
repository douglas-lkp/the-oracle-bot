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
 * NÃO mexe em P&L: status do buy não carrega pnl_realized_usd. NÃO infere sharesFilled
 * (o notional de $1/linha já está gravado e nenhum KPI exibido usa shares_filled).
 *
 * Idempotente: re-grava a MESMA linha via upsert por `id` (operations-repo) com status
 * trocado — last-write-wins, `ts`/`created_at` preservados. Re-rodar só pega buys que
 * ainda estão `unknown`; um já flipado some do conjunto.
 */
import { fetchOnchainPositions } from "./reconcile.js";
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
    return { ok: true, scanned: 0, flipped: 0, skipped: 0, dryRun };
  }

  // On-chain é UMA das fontes de evidência (pega posições ainda abertas). Indisponível ou
  // com falha → segue só com a evidência do ledger (fechamentos), que cobre o backlog
  // fechado. Não aborta: melhor flipar o que dá do que não flipar nada.
  let onchainConds = new Set<string>();
  if (includeOnchain) {
    try {
      const positions = await fetchOnchainPositions();
      onchainConds = new Set(positions.map((p) => p.condition_id).filter(Boolean));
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

  let flipped = 0;
  if (!dryRun) {
    for (const row of toFlip) {
      try {
        // Re-grava a MESMA linha (mesmo id) só trocando o status. Upsert por PK = idempotente.
        await appendTradeRow({ ...row, status: "filled" });
        flipped += 1;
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
    skipped: scanned - matched,
    dryRun,
  };
  logger.info(
    { scanned, matched, flipped: result.flipped, skipped: result.skipped, dryRun },
    "reconciliador de fill concluído",
  );
  return result;
}
