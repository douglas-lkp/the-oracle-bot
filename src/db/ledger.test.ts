/**
 * Gate Fase 2 — atomicidade transacional, idempotência e stub de market.
 * Pulado automaticamente quando DB_TEST_URL não está setado.
 */
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { testPool, applySchema, truncateAll } from "./test-support.js";
import { recordBuy, recordRedeem } from "./ledger.js";
import { listRecent } from "./operations-repo.js";
import { loadAll as loadPositions } from "./positions-repo.js";
import type { TradeJournalRow } from "../lib/trades-journal.js";

const pool = testPool();
const dbMissing = pool === null;

before(async () => {
  if (pool) await applySchema(pool);
});
beforeEach(async () => {
  if (pool) await truncateAll(pool);
});
after(async () => {
  if (!pool) return;
  // Não deixar fixtures vazarem pro DB compartilhado (backfill/dashboard) — ver stats-parity.test.ts.
  await truncateAll(pool);
  await pool.end();
});

function buyRow(over: Partial<TradeJournalRow> = {}): TradeJournalRow {
  return {
    id: "t1::bot",
    ts: "2026-05-30T12:00:00.000Z",
    trader: "0xABCdef",
    market: "some-market",
    title: "Some Market",
    outcome: "Yes",
    side: "buy",
    sharesRequested: 10,
    sharesFilled: 10,
    fillPriceAvg: 0.5,
    notionalUsd: 5,
    status: "filled",
    conditionId: "0xcond1",
    sourceTradeId: "src1",
    ...over,
  };
}

test(
  "idempotência: mesma operations.id 2x → 1 linha, last-write-wins",
  { skip: dbMissing },
  async () => {
    const p = pool!;
    await recordBuy(p, buyRow({ status: "unknown", sharesFilled: 0 }));
    await recordBuy(p, buyRow({ status: "filled", sharesFilled: 10 }));

    const rows = await listRecent(p);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.status, "filled");
    assert.equal(rows[0]!.sharesFilled, 10);
  },
);

test(
  "atomicidade: insert da operação falhando faz rollback da posição e do market",
  { skip: dbMissing },
  async () => {
    const p = pool!;
    const position = {
      trader: "0xabcdef",
      slug: "some-market",
      outcome: "Yes",
      record: {
        traderShares: 100,
        botShares: 10,
        avgEntryPrice: 0.5,
        firstSeenAt: "2026-05-30T12:00:00.000Z",
        lastUpdatedAt: "2026-05-30T12:00:00.000Z",
      },
    };
    // status fora do ENUM → STRICT rejeita o INSERT em operations → rollback de tudo,
    // incluindo a posição já feita antes na mesma transação.
    const bad = buyRow({ status: "bogus" as TradeJournalRow["status"] });
    await assert.rejects(recordBuy(p, bad, { position }));

    const positions = await loadPositions(p);
    assert.equal(
      Object.keys(positions).length,
      0,
      "posição não pode persistir se a operação falhou",
    );
    const ops = await listRecent(p);
    assert.equal(ops.length, 0);
  },
);

test(
  "stub de market: redeem de market inédito grava com sucesso (FK não bloqueia)",
  { skip: dbMissing },
  async () => {
    const p = pool!;
    const novelSlug = "0xnovelcondition-never-seen";
    const redeem = buyRow({
      id: "redeem-0xnovel-Yes",
      trader: null,
      market: novelSlug,
      side: "redeem",
      status: "redeem",
      pnlRealizedUsd: 1.23,
      sourceTradeId: undefined,
      conditionId: "0xnovelcondition",
    });
    await recordRedeem(p, redeem);

    const ops = await listRecent(p);
    assert.equal(ops.length, 1);
    assert.equal(ops[0]!.side, "redeem");
    assert.equal(ops[0]!.pnlRealizedUsd, 1.23);
    assert.equal(ops[0]!.market, novelSlug);
  },
);
