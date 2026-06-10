/**
 * Agregados do ledger (computeStats/computeStatsByTrader) no MySQL — guarda de regressão
 * do viés de sobrevivência (REGRA 4). As fixtures cobrem losers (pnl<0), redeem vencedor,
 * fill parcial, failed/unknown excluídos dos executados, e um sell com pnl=0 (conta em
 * withPnl mas não é winner nem loser). Pós cutover DB-only não há mais lado "arquivo": as
 * fixtures vão pro DB e o agregado SQL é conferido contra os valores esperados ao centavo.
 *
 * Pulado quando DB_TEST_URL não está setado.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { TradeJournalRow, JournalStats } from "../lib/trades-journal.js";
import { computeStats, computeStatsByTrader, insertOperation } from "./operations-repo.js";
import { ensureMarketStub } from "./markets-repo.js";
import { testPool, applySchema, truncateAll } from "./test-support.js";

const pool = testPool();
const dbMissing = pool === null;

const FIXTURES: TradeJournalRow[] = [
  { id: "a::bot", ts: "2026-05-01T00:00:00.000Z", trader: "0xAAA", market: "m1", title: "M1", outcome: "Yes", side: "buy", sharesRequested: 10, sharesFilled: 10, fillPriceAvg: 0.5, notionalUsd: 5, status: "filled", sourceTradeId: "sa" },
  { id: "b::bot", ts: "2026-05-02T00:00:00.000Z", trader: "0xAAA", market: "m1", title: "M1", outcome: "Yes", side: "sell", sharesRequested: 10, sharesFilled: 10, fillPriceAvg: 0.7, notionalUsd: 7, status: "filled", pnlRealizedUsd: 2, sourceTradeId: "sa" },
  { id: "c::bot", ts: "2026-05-03T00:00:00.000Z", trader: "0xbbb", market: "m2", title: "M2", outcome: "No", side: "buy", sharesRequested: 20, sharesFilled: 20, fillPriceAvg: 0.4, notionalUsd: 8, status: "partial", sourceTradeId: "sc" },
  { id: "d::bot", ts: "2026-05-04T00:00:00.000Z", trader: "0xbbb", market: "m2", title: "M2", outcome: "No", side: "sell", sharesRequested: 20, sharesFilled: 20, fillPriceAvg: 0.2, notionalUsd: 4, status: "filled", pnlRealizedUsd: -4, sourceTradeId: "sc" },
  { id: "redeem-x", ts: "2026-05-05T00:00:00.000Z", trader: null, market: "m3", title: "M3", outcome: "Yes", side: "redeem", sharesRequested: 0, sharesFilled: 15, fillPriceAvg: 1, notionalUsd: 15, status: "redeem", pnlRealizedUsd: 6, conditionId: "0xc3" },
  { id: "e::bot", ts: "2026-05-06T00:00:00.000Z", trader: "0xccc", market: "m4", title: "M4", outcome: "Yes", side: "buy", sharesRequested: 5, sharesFilled: 0, fillPriceAvg: 0, notionalUsd: 0, status: "failed", sourceTradeId: "se" },
  { id: "f::bot", ts: "2026-05-07T00:00:00.000Z", trader: "0xccc", market: "m4", title: "M4", outcome: "Yes", side: "buy", sharesRequested: 5, sharesFilled: 5, fillPriceAvg: 0.6, notionalUsd: 3, status: "unknown", sourceTradeId: "sf" },
  { id: "g::bot", ts: "2026-05-08T00:00:00.000Z", trader: "0xAAA", market: "m5", title: "M5", outcome: "Yes", side: "sell", sharesRequested: 1, sharesFilled: 1, fillPriceAvg: 0.5, notionalUsd: 0.5, status: "filled", pnlRealizedUsd: 0, sourceTradeId: "sg" },
  // redeem ATRIBUÍDO a um trader (Frente 4: o resgatador carimba trader via condition_id).
  // Trava o comportamento: soma P&L em computeStatsByTrader["0xbbb"] (-4 → -1) SEM inflar
  // tradesCopied (o CASE WHEN side IN ('buy','sell') exclui fechamentos da contagem).
  { id: "redeem-y", ts: "2026-05-09T00:00:00.000Z", trader: "0xbbb", market: "m6", title: "M6", outcome: "Yes", side: "redeem", sharesRequested: 0, sharesFilled: 3, fillPriceAvg: 1, notionalUsd: 3, status: "redeem", pnlRealizedUsd: 3, conditionId: "0xc4" },
];

const round2 = (n: number): number => Math.round(n * 100) / 100;

function normStats(s: JournalStats): JournalStats {
  return {
    ...s,
    realizedPnl: round2(s.realizedPnl),
    totalNotionalUsd: round2(s.totalNotionalUsd),
    winRate: s.winRate === null ? null : round2(s.winRate),
  };
}

before(async () => {
  if (!pool) return;
  await applySchema(pool);
  await truncateAll(pool);
  for (const row of FIXTURES) {
    await ensureMarketStub(pool, row.market); // satisfaz a FK
    await insertOperation(pool, row);
  }
});

after(async () => {
  if (!pool) return;
  // Limpa as fixtures: sem isto elas VAZAM pro DB (after só fechava o pool), e como o DB
  // de teste é o mesmo usado por backfill/dashboard, as linhas M1..M5 apareciam no Extrato
  // antes de qualquer depósito. O teste deve deixar o banco como encontrou (vazio).
  await truncateAll(pool);
  await pool.end();
});

test("computeStats: agregado SQL bate com o esperado (ao centavo)", { skip: dbMissing }, async () => {
  const got = normStats(await computeStats(pool!));
  assert.deepEqual(got, {
    realizedPnl: 7, // 2 - 4 + 6 + 0 + 3
    winRate: 0.6, // 3 winners / 5 withPnl
    executedTrades: 7, // a,b,c,d,redeem-x,g,redeem-y (failed/unknown fora)
    winners: 3, // b(+2), redeem-x(+6), redeem-y(+3)
    losers: 1, // d(-4)
    closedTrades: 5, // b,d,redeem-x,g,redeem-y
    buysFilled: 2, // a(filled), c(partial)
    totalNotionalUsd: 13, // 5 + 8 (redeem não é buy)
    marketsBought: 3, // slugs distintos de buys não-failed: a(m1), c(m2), f(m4); e(failed) fora
  } satisfies JournalStats);
});

test("computeStatsByTrader: agregado SQL bate com o esperado", { skip: dbMissing }, async () => {
  const m = await computeStatsByTrader(pool!);
  const got: Record<string, { tradesCopied: number; pnlRealizedUsd: number }> = {};
  for (const [k, v] of m) got[k] = { tradesCopied: v.tradesCopied, pnlRealizedUsd: round2(v.pnlRealizedUsd) };
  assert.deepEqual(got, {
    "0xaaa": { tradesCopied: 2, pnlRealizedUsd: 2 }, // sa(a,b dedup)=1 + sg(g)=1; pnl 2+0
    "0xbbb": { tradesCopied: 1, pnlRealizedUsd: -1 }, // sc(c,d dedup)=1; pnl -4 + redeem-y(+3)
    // tradesCopied de 0xbbb segue 1: redeem-y é fechamento, fora do CASE buy/sell.
    // 0xccc fora (failed/unknown não executados); redeem-x trader null
  });
});
