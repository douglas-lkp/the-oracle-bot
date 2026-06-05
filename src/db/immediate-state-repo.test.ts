/**
 * Integração: immediate_state (migration 0003) + repo. Pulado automaticamente quando
 * DB_TEST_URL não está setado (igual a ledger.test.ts). Valida o null inicial, o
 * round-trip do timestamp e a semântica de upsert da linha única (id=1).
 */
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import type { RowDataPacket } from "mysql2/promise";
import { testPool, applySchema, truncateAll } from "./test-support.js";
import { getLastSignalMs, setLastSignalMs } from "./immediate-state-repo.js";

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

test("estado inicial: sem linha → null", { skip: dbMissing }, async () => {
  const p = pool!;
  assert.equal(await getLastSignalMs(p), null);
});

test("setLastSignalMs grava e getLastSignalMs lê (round-trip)", { skip: dbMissing }, async () => {
  const p = pool!;
  await setLastSignalMs(p, 1_700_000_000_123);
  assert.equal(await getLastSignalMs(p), 1_700_000_000_123);
});

test("setLastSignalMs é upsert da linha única (last-write-wins, 1 linha)", { skip: dbMissing }, async () => {
  const p = pool!;
  await setLastSignalMs(p, 111);
  await setLastSignalMs(p, 222);
  assert.equal(await getLastSignalMs(p), 222);
  const [rows] = await p.query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM immediate_state");
  assert.equal(Number(rows[0]!.n), 1);
});
