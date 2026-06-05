/**
 * pnl_snapshots — série temporal de P&L realizado (append-only, 1 linha/ciclo).
 * Reimplementa `appendPnlSnapshot`/`readPnlHistory` (de `lib/pnl-history.ts`) no DB.
 * O downsample/filtro por janela segue em JS no dashboard (Fase 4); aqui só o I/O.
 */
import type { RowDataPacket } from "mysql2/promise";
import type { Sql } from "./pool.js";
import { isoToDb, dbToIso, toNum } from "./pool.js";
import type { PnlSnapshot } from "../lib/pnl-history.js";

export async function insertSnapshot(sql: Sql, s: PnlSnapshot): Promise<void> {
  await sql.query(`INSERT INTO pnl_snapshots (ts, realized_pnl) VALUES (?, ?)`, [
    isoToDb(s.ts),
    s.realizedPnl,
  ]);
}

/** Snapshots em ordem cronológica, opcionalmente a partir de um corte ISO (>= cutoff). */
export async function readWindow(sql: Sql, cutoffIso?: string): Promise<PnlSnapshot[]> {
  const params: unknown[] = [];
  let whereSql = "";
  if (cutoffIso) {
    whereSql = "WHERE ts >= ?";
    params.push(isoToDb(cutoffIso));
  }
  const [rows] = await sql.query<RowDataPacket[]>(
    `SELECT ts, realized_pnl FROM pnl_snapshots ${whereSql} ORDER BY ts ASC`,
    params,
  );
  return rows.map((r) => ({ ts: dbToIso(r.ts), realizedPnl: toNum(r.realized_pnl) }));
}
