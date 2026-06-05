/**
 * deposits — entradas de capital (aporte) lidas/gravadas no MySQL. Alimenta o
 * extrato (5ª aba) e é o destino da varredura on-chain (deposits-scan.ts).
 *
 * Idempotência por construção: a PK natural (tx_hash, log_index) é a identidade
 * da transferência on-chain, então `insertDeposit` usa INSERT IGNORE — re-rodar a
 * varredura nunca duplica uma linha.
 */
import type { RowDataPacket } from "mysql2/promise";
import type { Sql } from "./pool.js";
import { isoToDb, dbToIso, toNum } from "./pool.js";

export interface Deposit {
  txHash: string;
  logIndex: number;
  blockNumber: number | null;
  ts: string; // ISO 8601
  token: string;
  amountUsd: number;
  wallet: string;
  source: "seed" | "chain";
}

function mapRow(r: RowDataPacket): Deposit {
  return {
    txHash: String(r.tx_hash),
    logIndex: toNum(r.log_index),
    blockNumber: r.block_number === null ? null : toNum(r.block_number),
    ts: dbToIso(r.ts),
    token: String(r.token),
    amountUsd: toNum(r.amount_usd),
    wallet: String(r.wallet),
    source: r.source === "seed" ? "seed" : "chain",
  };
}

/** INSERT IGNORE: idempotente via PK (tx_hash, log_index). */
export async function insertDeposit(sql: Sql, d: Deposit): Promise<void> {
  await sql.query(
    `INSERT IGNORE INTO deposits
       (tx_hash, log_index, block_number, ts, token, amount_usd, wallet, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      d.txHash,
      d.logIndex,
      d.blockNumber,
      isoToDb(d.ts),
      d.token,
      d.amountUsd,
      d.wallet.toLowerCase(),
      d.source,
    ],
  );
}

/** Lista todos os depósitos em ordem cronológica (consumido por buildExtrato). */
export async function listDeposits(sql: Sql): Promise<Deposit[]> {
  const [rows] = await sql.query<RowDataPacket[]>(
    `SELECT * FROM deposits ORDER BY ts ASC, tx_hash ASC, log_index ASC`,
  );
  return rows.map(mapRow);
}

/** Maior bloco já varrido, ou null se a varredura nunca rodou. */
export async function getScanCursor(sql: Sql): Promise<number | null> {
  const [rows] = await sql.query<RowDataPacket[]>(
    `SELECT last_scanned_block FROM deposits_scan_state WHERE id = 1`,
  );
  const r = rows[0];
  return r ? toNum(r.last_scanned_block) : null;
}

/** Avança o cursor (upsert da linha única id=1). */
export async function setScanCursor(sql: Sql, block: number): Promise<void> {
  await sql.query(
    `INSERT INTO deposits_scan_state (id, last_scanned_block)
     VALUES (1, ?)
     ON DUPLICATE KEY UPDATE last_scanned_block = VALUES(last_scanned_block)`,
    [block],
  );
}
