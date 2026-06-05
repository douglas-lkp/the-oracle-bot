/**
 * redeem_skip — cooldown de condições que falharam o resgate (substitui redeem-skip.json).
 * Espelha o SkipMap do `bot/redeemer.ts`. `recordFailure` incrementa o contador via
 * ON DUPLICATE KEY (first_failed_at preservado); o `now` é injetado pra manter os
 * corpos testáveis sem relógio interno.
 */
import type { RowDataPacket } from "mysql2/promise";
import type { Sql } from "./pool.js";
import { isoToDb, dbToIso, toNum } from "./pool.js";

export interface SkipEntry {
  failures: number;
  firstFailedAt: string;
  lastTriedAt: string;
  lastError: string;
}
export type SkipMap = Record<string, SkipEntry>;

export async function loadAll(sql: Sql): Promise<SkipMap> {
  const [rows] = await sql.query<RowDataPacket[]>(`SELECT * FROM redeem_skip`);
  const map: SkipMap = {};
  for (const r of rows) {
    map[String(r.condition_id)] = {
      failures: toNum(r.failures),
      firstFailedAt: dbToIso(r.first_failed_at),
      lastTriedAt: dbToIso(r.last_tried_at),
      lastError: r.last_error === null ? "" : String(r.last_error),
    };
  }
  return map;
}

export async function recordFailure(
  sql: Sql,
  cond: string,
  error: string,
  nowIso: string,
): Promise<void> {
  const now = isoToDb(nowIso);
  await sql.query(
    `INSERT INTO redeem_skip (condition_id, failures, first_failed_at, last_tried_at, last_error)
     VALUES (?, 1, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       failures = failures + 1,
       last_tried_at = VALUES(last_tried_at),
       last_error = VALUES(last_error)`,
    [cond, now, now, error.slice(0, 300)],
  );
}

export async function remove(sql: Sql, cond: string): Promise<void> {
  await sql.query(`DELETE FROM redeem_skip WHERE condition_id = ?`, [cond]);
}

/**
 * Espelha o SkipMap inteiro com semântica ABSOLUTA (não incremental): upsert de
 * cada entrada com seus valores correntes e DELETE das condições ausentes do mapa.
 * É o equivalente DB do `saveSkipMap` do arquivo (write-through do mapa completo),
 * usado pelo dual-write — diferente de `recordFailure`, que incrementa. Idempotente.
 */
export async function mirror(sql: Sql, map: SkipMap): Promise<void> {
  const conds = Object.keys(map);
  if (conds.length === 0) {
    await sql.query(`DELETE FROM redeem_skip`);
    return;
  }
  const placeholders = conds.map(() => "?").join(",");
  await sql.query(
    `DELETE FROM redeem_skip WHERE condition_id NOT IN (${placeholders})`,
    conds,
  );
  for (const [cond, e] of Object.entries(map)) {
    await sql.query(
      `INSERT INTO redeem_skip (condition_id, failures, first_failed_at, last_tried_at, last_error)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         failures = VALUES(failures),
         first_failed_at = VALUES(first_failed_at),
         last_tried_at = VALUES(last_tried_at),
         last_error = VALUES(last_error)`,
      [
        cond,
        e.failures,
        isoToDb(e.firstFailedAt),
        isoToDb(e.lastTriedAt),
        e.lastError === "" ? null : e.lastError.slice(0, 300),
      ],
    );
  }
}
