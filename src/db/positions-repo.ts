/**
 * positions — estado corrente. Reimplementa os corpos de `loadPositions`/`upsertPosition`/
 * `getPosition` contra o MySQL, mantendo os shapes de `bot/state.ts`. A `PositionKey`
 * (`trader::slug::outcome`) é decomposta em colunas; `loadAll` reconstrói o mapa via
 * `positionKey()` (mesma função, mesma normalização lowercase do trader).
 *
 * Pré-condição (FK): o stub de market do `slug` deve existir na MESMA transação
 * (ver markets-repo.ensureMarketStub) antes de qualquer upsert aqui.
 */
import type { RowDataPacket } from "mysql2/promise";
import type { Sql } from "./pool.js";
import { isoToDb, dbToIso, toNum } from "./pool.js";
import { positionKey, type PositionRecord, type PositionsMap } from "../bot/state.js";

export interface PositionUpsert {
  trader: string;
  slug: string;
  outcome: string;
  record: PositionRecord;
}

function mapRow(r: RowDataPacket): PositionRecord {
  const rec: PositionRecord = {
    traderShares: toNum(r.trader_shares),
    botShares: toNum(r.bot_shares),
    avgEntryPrice: toNum(r.avg_entry_price),
    firstSeenAt: dbToIso(r.first_seen_at),
    lastUpdatedAt: dbToIso(r.last_updated_at),
  };
  if (r.closed_reconciled_at !== null) {
    rec.closedReconciledAt = dbToIso(r.closed_reconciled_at);
  }
  return rec;
}

export async function loadAll(sql: Sql): Promise<PositionsMap> {
  const [rows] = await sql.query<RowDataPacket[]>(`SELECT * FROM positions`);
  const map: PositionsMap = {};
  for (const r of rows) {
    const key = positionKey(String(r.trader), String(r.slug), String(r.outcome));
    map[key] = mapRow(r);
  }
  return map;
}

export async function getByKey(
  sql: Sql,
  trader: string,
  slug: string,
  outcome: string,
): Promise<PositionRecord | undefined> {
  const [rows] = await sql.query<RowDataPacket[]>(
    `SELECT * FROM positions WHERE trader = ? AND slug = ? AND outcome = ? LIMIT 1`,
    [trader.toLowerCase(), slug, outcome],
  );
  const r = rows[0];
  return r ? mapRow(r) : undefined;
}

/**
 * Write-through da posição. Idempotente via PK (trader, slug, outcome).
 * `first_seen_at` é preservado em updates (só vale na criação).
 */
export async function upsert(sql: Sql, p: PositionUpsert): Promise<void> {
  await upsertBatch(sql, [p]);
}

/**
 * Versão em lote de `upsert`: um único INSERT multi-row (evita 1 round-trip por posição
 * no backfill sobre túnel). Mesma PK e mesmo ON DUPLICATE KEY UPDATE → resultado idêntico
 * ao loop sequencial. Pré-condição de FK inalterada: os stubs de market dos slugs do lote
 * devem existir na MESMA transação (ensureMarketStubsBatch antes).
 */
export async function upsertBatch(sql: Sql, ps: PositionUpsert[]): Promise<void> {
  if (ps.length === 0) return;
  const placeholders = ps.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
  const params: unknown[] = [];
  for (const p of ps) {
    params.push(
      p.trader.toLowerCase(),
      p.slug,
      p.outcome,
      p.record.traderShares,
      p.record.botShares,
      p.record.avgEntryPrice,
      isoToDb(p.record.firstSeenAt),
      isoToDb(p.record.lastUpdatedAt),
      p.record.closedReconciledAt ? isoToDb(p.record.closedReconciledAt) : null,
    );
  }
  await sql.query(
    `INSERT INTO positions
       (trader, slug, outcome, trader_shares, bot_shares, avg_entry_price,
        first_seen_at, last_updated_at, closed_reconciled_at)
     VALUES ${placeholders}
     ON DUPLICATE KEY UPDATE
       trader_shares = VALUES(trader_shares),
       bot_shares = VALUES(bot_shares),
       avg_entry_price = VALUES(avg_entry_price),
       last_updated_at = VALUES(last_updated_at),
       closed_reconciled_at = VALUES(closed_reconciled_at)`,
    params,
  );
}
