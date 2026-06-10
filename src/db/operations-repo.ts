/**
 * operations — ledger de entradas/saídas (fonte de verdade do P&L). Reimplementa
 * os corpos de `appendTradeRow`/`readTrades`/`computeStats`/`computeStatsByTrader`
 * contra o MySQL, mantendo os mesmos shapes do `trades-journal.ts` (file backend).
 *
 * Os predicados das agregações são paridade EXATA com `computeStats` em arquivo
 * (guarda de regressão do viés de sobrevivência — REGRA 4 do CLAUDE.md):
 *   - executados:   status IN ('filled','partial','redeem')
 *   - buys com fill: side='buy' AND status IN ('filled','partial')
 *   - fechados:     side IN ('sell','redeem','expired','loss') AND status IN ('filled','partial','redeem')
 *   - winner/loser: pnl_realized_usd > 0 / < 0 (NULL não conta — nunca colapsa em 0).
 */
import type { RowDataPacket, ResultSetHeader } from "mysql2/promise";
import type { Sql } from "./pool.js";
import { isoToDb, dbToIso, toNum, toNumOrUndef } from "./pool.js";
import type {
  TradeJournalRow,
  TradeStatus,
  JournalStats,
  TraderJournalStats,
} from "../lib/trades-journal.js";

/** Sides que representam SAÍDA de capital → preenchem closed_at. */
const CLOSED_AT_SIDES = new Set<TradeJournalRow["side"]>([
  "sell",
  "redeem",
  "expired",
  "loss",
]);
function closedAtFor(row: TradeJournalRow): string | null {
  return CLOSED_AT_SIDES.has(row.side) ? isoToDb(row.ts) : null;
}

/**
 * Upsert idempotente ancorado em `operations.id` (id externo/natural). Um retry
 * refina a MESMA linha (ex.: 'unknown' → 'filled' confirmado, last-write-wins) sem
 * nunca tocar `ts`/`created_at`. `trader` é normalizado pra lowercase (mesma regra
 * do appendTradeRow — evita o mesmo trader virar 2 buckets nas agregações).
 */
export async function insertOperation(sql: Sql, row: TradeJournalRow): Promise<void> {
  await insertOperationsBatch(sql, [row]);
}

/**
 * Versão em lote de `insertOperation`: um único INSERT multi-row (evita 1 round-trip por
 * linha no backfill sobre túnel). Mesma lista de colunas e mesmo ON DUPLICATE KEY UPDATE
 * → idempotência e last-write-wins idênticos ao loop sequencial (o MySQL aplica os VALUES
 * na ordem do array, então um id repetido dentro do lote colapsa na última ocorrência).
 */
export async function insertOperationsBatch(sql: Sql, rows: TradeJournalRow[]): Promise<void> {
  if (rows.length === 0) return;
  const placeholders = rows
    .map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .join(", ");
  const params: unknown[] = [];
  for (const row of rows) {
    const trader = row.trader ? row.trader.toLowerCase() : null;
    params.push(
      row.id,
      isoToDb(row.ts),
      closedAtFor(row),
      trader,
      row.market,
      row.title ?? null,
      row.outcome,
      row.side,
      row.status,
      row.sharesRequested,
      row.sharesFilled,
      row.fillPriceAvg,
      row.notionalUsd,
      row.pnlRealizedUsd ?? null,
      row.error ?? null,
      row.conditionId ?? null,
      row.sourceTradeId ?? null,
    );
  }
  await sql.query(
    `INSERT INTO operations
       (id, ts, closed_at, trader, slug, title, outcome, side, status,
        shares_requested, shares_filled, fill_price_avg, notional_usd,
        pnl_realized_usd, error, condition_id, source_trade_id)
     VALUES ${placeholders}
     ON DUPLICATE KEY UPDATE
       closed_at = VALUES(closed_at),
       title = VALUES(title),
       status = VALUES(status),
       shares_requested = VALUES(shares_requested),
       shares_filled = VALUES(shares_filled),
       fill_price_avg = VALUES(fill_price_avg),
       notional_usd = VALUES(notional_usd),
       pnl_realized_usd = VALUES(pnl_realized_usd),
       error = VALUES(error),
       condition_id = VALUES(condition_id),
       source_trade_id = VALUES(source_trade_id)`,
    params,
  );
}

function mapRow(r: RowDataPacket): TradeJournalRow {
  return {
    id: String(r.id),
    ts: dbToIso(r.ts),
    trader: r.trader === null ? null : String(r.trader),
    market: String(r.slug),
    title: r.title === null ? null : String(r.title),
    outcome: String(r.outcome),
    side: r.side as TradeJournalRow["side"],
    sharesRequested: toNum(r.shares_requested),
    sharesFilled: toNum(r.shares_filled),
    fillPriceAvg: toNum(r.fill_price_avg),
    notionalUsd: toNum(r.notional_usd),
    status: r.status as TradeStatus,
    pnlRealizedUsd: toNumOrUndef(r.pnl_realized_usd),
    error: r.error === null ? undefined : String(r.error),
    conditionId: r.condition_id === null ? undefined : String(r.condition_id),
    sourceTradeId: r.source_trade_id === null ? undefined : String(r.source_trade_id),
  };
}

/** Últimas N operações por ts DESC, opcionalmente filtradas por status IN (...). */
export async function listRecent(
  sql: Sql,
  limit?: number,
  statuses?: TradeStatus[],
): Promise<TradeJournalRow[]> {
  const params: unknown[] = [];
  let whereSql = "";
  if (statuses && statuses.length > 0) {
    whereSql = `WHERE status IN (${statuses.map(() => "?").join(",")})`;
    params.push(...statuses);
  }
  let limitSql = "";
  if (limit !== undefined) {
    limitSql = "LIMIT ?";
    params.push(limit);
  }
  // Desempate por id: ts é DATETIME(6), mas duas linhas no mesmo microssegundo sairiam
  // em ordem não-determinística — o id (PK) torna a ordenação estável.
  const [rows] = await sql.query<RowDataPacket[]>(
    `SELECT * FROM operations ${whereSql} ORDER BY ts DESC, id DESC ${limitSql}`,
    params,
  );
  return rows.map(mapRow);
}

/**
 * Eventos do extrato: só as SAÍDAS de capital executadas (redeem/sell/expired/loss),
 * que viram linha em buildExtrato. Filtra no SQL pelo índice idx_ops_side_status —
 * evita trazer a tabela inteira (incl. todos os buy) pra descartar no JS. Ordem ASC
 * por ts (buildExtrato reordena, mas mantém a paridade com dbReadTrades). Os buys
 * ficam de fora; o total comprado vem separado de `sumBuyNotional`.
 */
export async function listExtratoEvents(sql: Sql): Promise<TradeJournalRow[]> {
  const [rows] = await sql.query<RowDataPacket[]>(
    `SELECT * FROM operations
       WHERE side IN ('redeem','sell','expired','loss')
         AND status IN ('filled','partial','redeem')
     ORDER BY ts ASC, id ASC`,
  );
  return rows.map(mapRow);
}

/**
 * Σ notional dos buys executados — contexto do summary (totalCompradoUsd). Uma linha,
 * indexado (idx_ops_side_status). Predicado de status idêntico ao EXECUTED_STATUSES de
 * buildExtrato no caminho file, pra paridade exata.
 */
export async function sumBuyNotional(sql: Sql): Promise<number> {
  const [rows] = await sql.query<RowDataPacket[]>(
    `SELECT COALESCE(SUM(notional_usd), 0) AS total
       FROM operations
      WHERE side = 'buy' AND status IN ('filled','partial','redeem')`,
  );
  return toNum(rows[0]?.total);
}

/**
 * Conta as linhas de trades falhados (buy/sell que não executaram). Uma linha,
 * indexado (idx_ops_status). Usado pela seção de purge do painel.
 */
export async function countFailed(sql: Sql): Promise<number> {
  const [rows] = await sql.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS cnt FROM operations WHERE status = 'failed'`,
  );
  return toNum(rows[0]?.cnt);
}

/**
 * Apaga TODAS as linhas com status='failed' (buy e sell). Sem recuperação — chamada
 * só sob clique confirmado do usuário no painel. Retorna quantas linhas foram apagadas.
 * Falhas não afetam P&L/KPIs (excluídas de todas as agregações) e seguem auditadas em
 * bot_events, então o purge não muda nenhum número exibido.
 */
export async function deleteFailed(sql: Sql): Promise<number> {
  const [res] = await sql.query<ResultSetHeader>(
    `DELETE FROM operations WHERE status = 'failed'`,
  );
  return res.affectedRows ?? 0;
}

export async function computeStats(sql: Sql): Promise<JournalStats> {
  const [rows] = await sql.query<RowDataPacket[]>(
    `SELECT
       COALESCE(SUM(pnl_realized_usd), 0)                 AS realizedPnl,
       SUM(pnl_realized_usd IS NOT NULL)                  AS withPnl,
       SUM(pnl_realized_usd > 0)                          AS winners,
       SUM(pnl_realized_usd < 0)                          AS losers,
       SUM(status IN ('filled','partial','redeem'))       AS executed,
       SUM(side = 'buy' AND status IN ('filled','partial')) AS buysFilled,
       COALESCE(SUM(CASE WHEN side = 'buy' AND status IN ('filled','partial')
                         THEN notional_usd ELSE 0 END), 0) AS totalNotionalUsd,
       COUNT(DISTINCT CASE WHEN side = 'buy' AND status <> 'failed'
                           THEN slug END)                  AS marketsBought,
       SUM(side IN ('sell','redeem','expired','loss')
           AND status IN ('filled','partial','redeem'))   AS closedTrades
     FROM operations`,
  );
  const r = rows[0];
  const winners = toNum(r?.winners);
  const withPnl = toNum(r?.withPnl);
  return {
    realizedPnl: toNum(r?.realizedPnl),
    winRate: withPnl > 0 ? winners / withPnl : null,
    executedTrades: toNum(r?.executed),
    winners,
    losers: toNum(r?.losers),
    closedTrades: toNum(r?.closedTrades),
    buysFilled: toNum(r?.buysFilled),
    totalNotionalUsd: toNum(r?.totalNotionalUsd),
    marketsBought: toNum(r?.marketsBought),
  };
}

export async function computeStatsByTrader(
  sql: Sql,
): Promise<Map<string, TraderJournalStats>> {
  // tradesCopied conta só ENTRADAS/SAÍDAS copiadas da fonte (buy/sell, dedup por
  // source_trade_id). redeem/loss/expired são FECHAMENTOS do próprio bot (sem
  // source_trade_id) — desde que passaram a carregar `trader` (atribuição por
  // condição), contá-los aqui inflaria o nº de "trades copiados"; o CASE os exclui
  // da contagem mas o SUM(pnl) abaixo continua somando o P&L realizado deles.
  const [rows] = await sql.query<RowDataPacket[]>(
    `SELECT trader,
       COUNT(DISTINCT CASE WHEN side IN ('buy','sell')
                           THEN COALESCE(source_trade_id, id) END) AS tradesCopied,
       COALESCE(SUM(pnl_realized_usd), 0)            AS pnlRealizedUsd
     FROM operations
     WHERE trader IS NOT NULL
       AND status IN ('filled','partial','redeem')
     GROUP BY trader`,
  );
  const out = new Map<string, TraderJournalStats>();
  for (const r of rows) {
    out.set(String(r.trader).toLowerCase(), {
      tradesCopied: toNum(r.tradesCopied),
      pnlRealizedUsd: toNum(r.pnlRealizedUsd),
    });
  }
  return out;
}

/**
 * Trader de origem de uma condição: a wallet do BUY que mais aportou nela (maior
 * Σ notional). As saídas redeem/loss nascem com `trader=null` porque uma mesma
 * condição pode ter sido comprada copiando vários traders; para atribuir o
 * fechamento a UM trader (e fazer `computeStatsByTrader` enxergar o P&L realizado),
 * carimbamos o DOMINANTE por notional. Desempate por `trader ASC` → determinístico.
 * Retorna null se a condição não tem nenhum buy com trader não-nulo no ledger.
 * Usa idx_ops_condition. Aproximação assumida quando há múltiplos traders na condição.
 */
export async function findTraderByCondition(
  sql: Sql,
  conditionId: string,
): Promise<string | null> {
  const [rows] = await sql.query<RowDataPacket[]>(
    `SELECT trader, COALESCE(SUM(notional_usd), 0) AS notional
       FROM operations
      WHERE condition_id = ?
        AND side = 'buy'
        AND trader IS NOT NULL
      GROUP BY trader
      ORDER BY notional DESC, trader ASC
      LIMIT 1`,
    [conditionId],
  );
  return rows[0] ? String(rows[0].trader) : null;
}
