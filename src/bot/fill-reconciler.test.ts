/**
 * Testes puros do reconciliador de fill — seleção de unknowns a flipar e o backfill
 * INEQUÍVOCO de shares/preço (só quando a condição tem um único buy). Sem DB/rede.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { selectUnknownBuysToFill, backfillForRow } from "./fill-reconciler.js";
import type { TradeJournalRow } from "../lib/trades-journal.js";

const buy = (over: Partial<TradeJournalRow>): TradeJournalRow => ({
  id: "b1::bot",
  ts: "2026-05-01T00:00:00.000Z",
  trader: "0xaaa",
  market: "m1",
  outcome: "Yes",
  side: "buy",
  sharesRequested: 0,
  sharesFilled: 0,
  fillPriceAvg: 0,
  notionalUsd: 1,
  status: "unknown",
  conditionId: "0xc1",
  ...over,
});

// ---------- selectUnknownBuysToFill ----------

test("flipa unknown com evidência de fechamento no ledger", () => {
  const rows: TradeJournalRow[] = [
    buy({ id: "b1::bot" }),
    { ...buy({}), id: "redeem-0xc1", side: "redeem", status: "redeem", pnlRealizedUsd: 2 },
  ];
  const got = selectUnknownBuysToFill(rows, new Set());
  assert.equal(got.length, 1);
  assert.equal(got[0]!.id, "b1::bot");
});

test("flipa unknown com posição on-chain aberta", () => {
  const rows = [buy({ id: "b1::bot" })];
  const got = selectUnknownBuysToFill(rows, new Set(["0xc1"]));
  assert.equal(got.length, 1);
});

test("não flipa unknown sem evidência", () => {
  const rows = [buy({ id: "b1::bot" })];
  assert.equal(selectUnknownBuysToFill(rows, new Set()).length, 0);
});

// ---------- backfillForRow ----------

test("backfill INEQUÍVOCO: condição com um único buy + posição on-chain", () => {
  const row = buy({});
  const onchain = new Map([["0xc1::Yes", { shares: 2.04, avgPrice: 0.49 }]]);
  assert.deepEqual(backfillForRow(row, [row], onchain), {
    sharesFilled: 2.04,
    fillPriceAvg: 0.49,
  });
});

test("NÃO faz backfill na acumulação (vários buys na mesma condição)", () => {
  const r1 = buy({ id: "b1::bot" });
  const r2 = buy({ id: "b2::bot" });
  const onchain = new Map([["0xc1::Yes", { shares: 8, avgPrice: 0.5 }]]);
  // ambíguo: 8 shares on-chain não se dividem com segurança entre 2 buys
  assert.equal(backfillForRow(r1, [r1, r2], onchain), null);
});

test("sem posição on-chain casando → null", () => {
  const row = buy({});
  assert.equal(backfillForRow(row, [row], new Map()), null);
});

test("posição on-chain de outro outcome não casa", () => {
  const row = buy({ outcome: "Yes" });
  const onchain = new Map([["0xc1::No", { shares: 5, avgPrice: 0.3 }]]);
  assert.equal(backfillForRow(row, [row], onchain), null);
});
