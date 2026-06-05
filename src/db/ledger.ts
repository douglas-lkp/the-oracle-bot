/**
 * Fronteira transacional do ledger: cada evento de dinheiro grava operação + posição
 * + evento de auditoria numa ÚNICA transação (resolve a não-atomicidade atual dos 3
 * appends soltos em arquivo). O stub de market entra na MESMA transação antes dos
 * inserts, então a FK nunca bloqueia o caminho de dinheiro (carry-forward Fase 1).
 *
 * recordBuy/recordSell são estruturalmente idênticos (operação + posição opcional +
 * evento opcional); recordRedeem não toca posição (é uma saída pura, trader=null).
 */
import type { Pool } from "mysql2/promise";
import { withTransaction } from "./pool.js";
import type { TradeJournalRow } from "../lib/trades-journal.js";
import type { PositionRecord } from "../bot/state.js";
import { ensureMarketStub } from "./markets-repo.js";
import { insertOperation } from "./operations-repo.js";
import { upsert as upsertPosition } from "./positions-repo.js";
import { insertEvent, type BotEvent } from "./events-repo.js";

export interface PositionInput {
  trader: string;
  slug: string;
  outcome: string;
  record: PositionRecord;
}

export interface RecordOpts {
  position?: PositionInput;
  event?: BotEvent;
}

async function record(pool: Pool, op: TradeJournalRow, opts: RecordOpts): Promise<void> {
  await withTransaction(pool, async (conn) => {
    await ensureMarketStub(conn, op.market, {
      title: op.title ?? null,
      conditionId: op.conditionId ?? null,
    });
    if (opts.position) {
      if (opts.position.slug !== op.market) {
        await ensureMarketStub(conn, opts.position.slug);
      }
      await upsertPosition(conn, opts.position);
    }
    await insertOperation(conn, op);
    if (opts.event) await insertEvent(conn, opts.event);
  });
}

export function recordBuy(pool: Pool, op: TradeJournalRow, opts: RecordOpts = {}): Promise<void> {
  return record(pool, op, opts);
}

export function recordSell(pool: Pool, op: TradeJournalRow, opts: RecordOpts = {}): Promise<void> {
  return record(pool, op, opts);
}

export function recordRedeem(
  pool: Pool,
  op: TradeJournalRow,
  opts: Omit<RecordOpts, "position"> = {},
): Promise<void> {
  return record(pool, op, opts);
}
