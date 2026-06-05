/**
 * seen — IDs de source-trade já processados por trader (substitui seen.json).
 * Reimplementa `hasSeen`/`markSeen`/`loadSeen` no DB. 1 linha por (trader, trade_id);
 * o cap de 500/trader do arquivo deixa de existir (PRIMARY KEY garante o dedup).
 * `INSERT IGNORE` é o equivalente idempotente de `markSeen`.
 */
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { Sql } from "./pool.js";
import { toNum } from "./pool.js";
import type { SeenMap } from "../bot/state.js";

/**
 * Piso money-safe da retenção do `seen`. DEVE ser >= a janela de fetchTraderTrades
 * (src/bot/trades.ts, hoje 25): o bot só dedup-checa os N trades mais recentes/trader que
 * busca por tick, então reter MENOS que essa janela faria um trade ainda na janela cair do
 * `seen` → re-cópia → trade duplicado, dinheiro real gasto de novo. `pruneSeenByCount`
 * clampa a este valor; é um backstop contra misconfig (o default 500 já dá folga 20×).
 */
export const SEEN_MIN_RETENTION = 25;

/** Clampa a retenção pedida ao piso money-safe e a um inteiro. */
export function safeSeenKeep(keep: number): number {
  return Math.max(Math.floor(keep), SEEN_MIN_RETENTION);
}

export async function has(sql: Sql, trader: string, tradeId: string): Promise<boolean> {
  const [rows] = await sql.query<RowDataPacket[]>(
    `SELECT 1 FROM seen WHERE trader = ? AND trade_id = ? LIMIT 1`,
    [trader.toLowerCase(), tradeId],
  );
  return rows.length > 0;
}

export async function mark(sql: Sql, trader: string, tradeId: string): Promise<void> {
  await sql.query(`INSERT IGNORE INTO seen (trader, trade_id) VALUES (?, ?)`, [
    trader.toLowerCase(),
    tradeId,
  ]);
}

export async function markBatch(
  sql: Sql,
  entries: Array<{ trader: string; tradeId: string }>,
): Promise<void> {
  if (entries.length === 0) return;
  const placeholders = entries.map(() => "(?, ?)").join(", ");
  const params: unknown[] = [];
  for (const e of entries) params.push(e.trader.toLowerCase(), e.tradeId);
  await sql.query(`INSERT IGNORE INTO seen (trader, trade_id) VALUES ${placeholders}`, params);
}

/** Reconstrói o SeenMap (Record<trader, tradeId[]>) lido por loadSeen. */
export async function loadAll(sql: Sql): Promise<SeenMap> {
  const [rows] = await sql.query<RowDataPacket[]>(`SELECT trader, trade_id FROM seen`);
  const map: SeenMap = {};
  for (const r of rows) {
    const trader = String(r.trader);
    (map[trader] ??= []).push(String(r.trade_id));
  }
  return map;
}

/** Uma linha do /api/leaders: trader visto + exposição (positions) + journal (operations). */
export interface LeaderRow {
  wallet: string;
  tradesSeen: number;
  marketsHeld: number;
  totalBotShares: number;
  tradesCopied: number;
  pnlRealizedUsd: number;
}

/**
 * Leaders via join SQL `seen` + `positions` + `operations` (substitui a leitura de
 * seen.json + positions.json + computeStatsByTrader que o /api/leaders fazia em arquivo).
 *
 * Dirigido por `seen` (uma linha por trader visto), igual ao backend de arquivo — traders
 * só em positions/operations mas nunca vistos não aparecem. Cada subquery agrega por trader
 * pelo prefixo do PK (seen/positions) ou por idx_ops_trader_source (operations), sem full
 * scan. Predicado de `operations` em paridade exata com computeStatsByTrader.
 *
 * Divergência DELIBERADA do arquivo: `tradesSeen` aqui é a contagem REAL no DB (sem o
 * cap-500/trader do seen.json) — o DB acumula mais IDs antigos (ver schema `seen`).
 */
export async function listLeaders(sql: Sql): Promise<LeaderRow[]> {
  const [rows] = await sql.query<RowDataPacket[]>(
    `SELECT
       s.trader                          AS wallet,
       s.trades_seen                     AS tradesSeen,
       COALESCE(p.markets_held, 0)       AS marketsHeld,
       COALESCE(p.total_bot_shares, 0)   AS totalBotShares,
       COALESCE(o.trades_copied, 0)      AS tradesCopied,
       COALESCE(o.pnl_realized_usd, 0)   AS pnlRealizedUsd
     FROM (SELECT trader, COUNT(*) AS trades_seen FROM seen GROUP BY trader) s
     LEFT JOIN (
       SELECT trader,
              SUM(bot_shares > 0)        AS markets_held,
              COALESCE(SUM(bot_shares), 0) AS total_bot_shares
       FROM positions GROUP BY trader
     ) p ON p.trader = s.trader
     LEFT JOIN (
       SELECT trader,
              COUNT(DISTINCT COALESCE(source_trade_id, id)) AS trades_copied,
              COALESCE(SUM(pnl_realized_usd), 0)            AS pnl_realized_usd
       FROM operations
       WHERE trader IS NOT NULL AND status IN ('filled','partial','redeem')
       GROUP BY trader
     ) o ON o.trader = s.trader`,
  );
  return rows.map((r) => ({
    wallet: String(r.wallet),
    tradesSeen: toNum(r.tradesSeen),
    marketsHeld: toNum(r.marketsHeld),
    totalBotShares: toNum(r.totalBotShares),
    tradesCopied: toNum(r.tradesCopied),
    pnlRealizedUsd: toNum(r.pnlRealizedUsd),
  }));
}

/**
 * Poda por CONTAGEM: mantém os `keep` IDs mais recentes (por seen_at, desempate trade_id)
 * de CADA trader e remove o excedente. POR-TRADER por construção — NUNCA um `LIMIT` global,
 * que poderia evictar um ID recente de OUTRO trader (→ re-cópia → dinheiro duplicado). O
 * `keep` é clampado ao piso money-safe (SEEN_MIN_RETENTION). DELETE em lotes (LIMIT) por
 * trader, cobrindo idx_seen_trader_seen_at (migration 0004). Retorna o total removido.
 *
 * Deve rodar DEPOIS do saveSeen do tick: o `seen` é o espelho do map em memória re-gravado
 * a cada tick (dbSaveSeen via INSERT IGNORE), então podar antes faria o map reinserir as
 * linhas deletadas com seen_at novo. O próximo tick recarrega o DB já podado e converge.
 */
export async function pruneSeenByCount(
  sql: Sql,
  keep: number,
  batch = 2000,
): Promise<number> {
  const safe = safeSeenKeep(keep);
  // Só traders acima do teto têm o que podar (prefixo do PK cobre o GROUP BY).
  const [fat] = await sql.query<RowDataPacket[]>(
    `SELECT trader FROM seen GROUP BY trader HAVING COUNT(*) > ?`,
    [safe],
  );
  let total = 0;
  for (const row of fat) {
    const trader = String(row.trader);
    // Fronteira = a 1ª linha A DELETAR (a (safe+1)-ésima mais nova): offset `safe` na ordem
    // decrescente. As `safe` linhas acima dela ficam; ela e tudo mais antigo saem.
    const [bound] = await sql.query<RowDataPacket[]>(
      `SELECT seen_at, trade_id FROM seen
       WHERE trader = ? ORDER BY seen_at DESC, trade_id DESC LIMIT 1 OFFSET ?`,
      [trader, safe],
    );
    if (bound.length === 0) continue; // caiu abaixo do teto nesse meio-tempo
    const seenAt = String(bound[0]!.seen_at);
    const tradeId = String(bound[0]!.trade_id);
    for (;;) {
      const [res] = await sql.query<ResultSetHeader>(
        `DELETE FROM seen
         WHERE trader = ?
           AND (seen_at < ? OR (seen_at = ? AND trade_id <= ?))
         LIMIT ?`,
        [trader, seenAt, seenAt, tradeId, batch],
      );
      total += res.affectedRows;
      if (res.affectedRows < batch) break;
    }
  }
  return total;
}
