/**
 * bot_events — trilha de auditoria/log append-only. `event_kind` indexado substitui
 * o regex do /api/activity (Fase 4); `level` numérico (pino) alimenta o /api/log por
 * nível. `context` é JSON já redigido na borda do logger (segredos nunca chegam aqui).
 */
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { Sql } from "./pool.js";
import { isoToDb, dbToIso, toNum } from "./pool.js";

export interface BotEvent {
  ts: string;
  /** Nível numérico do pino (30=info, 40=warn, 50=error…). */
  level: number;
  /** Classificador da atividade-espelho (NULL p/ log puro). */
  eventKind?: string | null;
  msg: string;
  context?: unknown;
}

export async function insertEvent(sql: Sql, e: BotEvent): Promise<void> {
  const context =
    e.context === undefined || e.context === null ? null : JSON.stringify(e.context);
  await sql.query(
    `INSERT INTO bot_events (ts, level, event_kind, msg, context) VALUES (?, ?, ?, ?, ?)`,
    [isoToDb(e.ts), e.level, e.eventKind ?? null, e.msg, context],
  );
}

function mapRow(r: RowDataPacket): BotEvent {
  const event: BotEvent = {
    ts: dbToIso(r.ts),
    level: toNum(r.level),
    eventKind: r.event_kind === null ? null : String(r.event_kind),
    msg: String(r.msg),
  };
  if (r.context !== null && r.context !== undefined) {
    // mysql2 já parseia colunas JSON; tolera string caso venha crua.
    event.context = typeof r.context === "string" ? JSON.parse(r.context) : r.context;
  }
  return event;
}

/** Feed de atividade: só eventos com event_kind, mais novos primeiro. */
export async function listActivity(sql: Sql, limit: number): Promise<BotEvent[]> {
  // Desempate por id: empate de ts (microssegundo) sairia não-determinístico; id (PK) estabiliza.
  const [rows] = await sql.query<RowDataPacket[]>(
    `SELECT ts, level, event_kind, msg, context
     FROM bot_events WHERE event_kind IS NOT NULL ORDER BY ts DESC, id DESC LIMIT ?`,
    [limit],
  );
  return rows.map(mapRow);
}

/**
 * Poda por IDADE: remove eventos com ts mais antigo que `days` dias, em lotes de `batch`
 * (LIMIT) até esgotar. Usa `UTC_TIMESTAMP(6)` — NÃO `NOW()` — porque `ts` é gravado em
 * UTC (isoToDb) e NOW() usaria a timezone da sessão do servidor (corte deslocado pelo
 * offset). Cobre o índice idx_events_ts. Retorna o total removido.
 */
export async function pruneEventsByAge(
  sql: Sql,
  days: number,
  batch = 5000,
): Promise<number> {
  let total = 0;
  for (;;) {
    const [res] = await sql.query<ResultSetHeader>(
      `DELETE FROM bot_events WHERE ts < UTC_TIMESTAMP(6) - INTERVAL ? DAY LIMIT ?`,
      [days, batch],
    );
    total += res.affectedRows;
    if (res.affectedRows < batch) break;
  }
  return total;
}

/** Tail de log filtrado por nível mínimo (>= minLevel), mais novos primeiro. */
export async function listLog(sql: Sql, limit: number, minLevel = 0): Promise<BotEvent[]> {
  const [rows] = await sql.query<RowDataPacket[]>(
    `SELECT ts, level, event_kind, msg, context
     FROM bot_events WHERE level >= ? ORDER BY ts DESC, id DESC LIMIT ?`,
    [minLevel, limit],
  );
  return rows.map(mapRow);
}
