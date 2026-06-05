/**
 * immediate_state — estado de runtime da regra "Mercados Imediatos" (1 linha, id=1).
 *
 * O único campo persistente é last_signal_ms: epoch ms do último BUY classificado como
 * imediato. A reserva ativa/libera é derivada dele em runtime (computeReserveActive em
 * bot/immediate-markets.ts), então não há mais nada a guardar. Modelo idêntico ao cursor
 * de deposits_scan_state: upsert da linha única via ON DUPLICATE KEY UPDATE.
 */
import type { RowDataPacket } from "mysql2/promise";
import type { Sql } from "./pool.js";
import { toNum } from "./pool.js";

/** Último sinal imediato (epoch ms), ou null se a regra nunca marcou um sinal. */
export async function getLastSignalMs(sql: Sql): Promise<number | null> {
  const [rows] = await sql.query<RowDataPacket[]>(
    `SELECT last_signal_ms FROM immediate_state WHERE id = 1`,
  );
  const r = rows[0];
  if (!r || r.last_signal_ms === null) return null;
  return toNum(r.last_signal_ms);
}

/** Grava o último sinal imediato (upsert da linha id=1). */
export async function setLastSignalMs(sql: Sql, ms: number): Promise<void> {
  await sql.query(
    `INSERT INTO immediate_state (id, last_signal_ms)
     VALUES (1, ?)
     ON DUPLICATE KEY UPDATE last_signal_ms = VALUES(last_signal_ms)`,
    [ms],
  );
}
