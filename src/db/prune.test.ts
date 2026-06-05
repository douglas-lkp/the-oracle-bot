/**
 * Gate da poda das tabelas-log (bot_events por idade, seen por contagem/trader).
 * Pulado automaticamente quando DB_TEST_URL não está setado (roda em dev/CI com MySQL).
 * Prova: por-trader (nunca cruza traders), clamp money-safe, convergência (2ª passada =
 * no-op) e o corte por idade em UTC.
 */
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { testPool, applySchema, truncateAll } from "./test-support.js";
import { pruneSeenByCount, SEEN_MIN_RETENTION } from "./seen-repo.js";
import { pruneEventsByAge } from "./events-repo.js";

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
  await truncateAll(pool);
  await pool.end();
});

/** Semeia `n` linhas de `seen` para um trader, seen_at crescente (row i mais nova que i-1). */
async function seedSeen(p: Pool, trader: string, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    const seenAt = `2026-01-01 00:00:${String(i).padStart(2, "0")}.000000`;
    await p.query("INSERT INTO seen (trader, trade_id, seen_at) VALUES (?, ?, ?)", [
      trader,
      `${trader}-id-${String(i).padStart(3, "0")}`,
      seenAt,
    ]);
  }
}

async function countSeen(p: Pool, trader: string): Promise<number> {
  const [rows] = await p.query<RowDataPacket[]>(
    "SELECT COUNT(*) AS c FROM seen WHERE trader = ?",
    [trader],
  );
  return Number(rows[0]!.c);
}

test(
  "pruneSeenByCount: mantém keep por-trader e NÃO cruza traders",
  { skip: dbMissing },
  async () => {
    const p = pool!;
    await seedSeen(p, "0xaaa", 30);
    await seedSeen(p, "0xbbb", 5);
    const deleted = await pruneSeenByCount(p, 25);
    assert.equal(deleted, 5); // só A excedia (30 − 25); B (5) está abaixo do teto
    assert.equal(await countSeen(p, "0xaaa"), 25);
    assert.equal(await countSeen(p, "0xbbb"), 5); // B intacto — poda é por-trader
    // os 25 mantidos são os mais NOVOS: índices 05..29; o mais antigo mantido é o id-005.
    const [rows] = await p.query<RowDataPacket[]>(
      "SELECT trade_id FROM seen WHERE trader = ? ORDER BY seen_at ASC LIMIT 1",
      ["0xaaa"],
    );
    assert.equal(String(rows[0]!.trade_id), "0xaaa-id-005");
  },
);

test(
  "pruneSeenByCount: clampa keep abaixo do piso (money-safe)",
  { skip: dbMissing },
  async () => {
    const p = pool!;
    await seedSeen(p, "0xccc", 30);
    await pruneSeenByCount(p, 10); // 10 < SEEN_MIN_RETENTION → clampa pra 25
    assert.equal(await countSeen(p, "0xccc"), SEEN_MIN_RETENTION);
  },
);

test(
  "pruneSeenByCount: 2ª passada é no-op (converge)",
  { skip: dbMissing },
  async () => {
    const p = pool!;
    await seedSeen(p, "0xddd", 30);
    await pruneSeenByCount(p, 25);
    const second = await pruneSeenByCount(p, 25);
    assert.equal(second, 0);
  },
);

async function insertEventDaysAgo(p: Pool, days: number, kind: string): Promise<void> {
  await p.query(
    "INSERT INTO bot_events (ts, level, event_kind, msg) VALUES (UTC_TIMESTAMP(6) - INTERVAL ? DAY, 30, ?, ?)",
    [days, kind, "msg"],
  );
}

test(
  "pruneEventsByAge: remove > N dias (UTC), mantém recentes",
  { skip: dbMissing },
  async () => {
    const p = pool!;
    await insertEventDaysAgo(p, 40, "old1");
    await insertEventDaysAgo(p, 31, "old2");
    await insertEventDaysAgo(p, 1, "fresh");
    const deleted = await pruneEventsByAge(p, 30);
    assert.equal(deleted, 2);
    const [rows] = await p.query<RowDataPacket[]>("SELECT COUNT(*) AS c FROM bot_events");
    assert.equal(Number(rows[0]!.c), 1);
  },
);
