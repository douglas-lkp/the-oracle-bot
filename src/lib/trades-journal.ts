import {
  dbAppendOperation,
  dbFindTraderByCondition,
  dbReadStats,
  dbReadStatsByTrader,
  dbReadTrades,
} from "../db/sink.js";

export type TradeStatus = "filled" | "partial" | "unknown" | "failed" | "redeem";

export interface TradeJournalRow {
  id: string;
  ts: string;
  trader: string | null;
  market: string;
  title?: string | null;
  outcome: string;
  // 'expired'/'loss' são SAÍDAS de capital reconstruídas pelo backfill (Fase 5) a
  // partir da atividade on-chain: posição comprada que resolveu perdendo e nunca gerou
  // evento (o "cemitério" do viés de sobrevivência). Entram em CLOSED_SIDES (ver
  // operations-repo) p/ contar como trade fechado nas KPIs — sem isso o incidente de
  // P&L enviesado reabriria.
  side: "buy" | "sell" | "redeem" | "expired" | "loss";
  sharesRequested: number;
  sharesFilled: number;
  fillPriceAvg: number;
  notionalUsd: number;
  status: TradeStatus;
  pnlRealizedUsd?: number;
  error?: string;
  conditionId?: string;
  sourceTradeId?: string;
}

/**
 * Grava uma operação no ledger (MySQL — fonte única). Normaliza o casing do trader no
 * ÚNICO ponto de escrita: call sites históricos passavam a wallet em checksum (EIP-55)
 * em alguns paths e lowercase em outros, o que quebrava agregações case-sensitive
 * (ex.: computeStatsByTrader). Erro de gravação propaga (não há mais backup de arquivo).
 */
export async function appendTradeRow(row: TradeJournalRow): Promise<void> {
  const normalized: TradeJournalRow =
    row.trader && row.trader !== row.trader.toLowerCase()
      ? { ...row, trader: row.trader.toLowerCase() }
      : row;
  await dbAppendOperation(normalized);
}

/** Lê o ledger em ordem cronológica (mais antigo→mais novo). Vide operations-repo.listRecent. */
export async function readTrades(limit?: number): Promise<TradeJournalRow[]> {
  return dbReadTrades(limit);
}

/**
 * Trader dominante (por notional de buy) de uma condição, ou null. Permite ao
 * resgatador atribuir um fechamento (redeem/loss) ao trader de origem em vez de
 * gravar `trader=null` — destrava a contabilização por trader em computeStatsByTrader.
 */
export async function findTraderByCondition(conditionId: string): Promise<string | null> {
  return dbFindTraderByCondition(conditionId);
}

export interface JournalStats {
  realizedPnl: number;
  winRate: number | null;
  executedTrades: number;
  winners: number;
  losers: number;
  /** Sells/redeems efetivamente preenchidos — a base honesta do winRate. */
  closedTrades: number;
  /** Compras com fill (total ou parcial) — quantas vezes o bot abriu/somou posição. */
  buysFilled: number;
  /** Capital colocado pra trabalhar: sum(notionalUsd) sobre as compras com fill. */
  totalNotionalUsd: number;
  /**
   * Mercados distintos em que o bot entrou: slug distinto entre buys não-failed
   * (filled/partial/unknown). Nível-MERCADO — distinto de buysFilled, que é nível-ORDEM
   * (o bot compra o mesmo mercado várias vezes ao copiar vários traders). Inclui unknown
   * de propósito: condição comprada porém com fill não-confirmado ainda é um mercado em
   * que se entrou (a reconciliação prova que toda condição comprada está aberta ou fechada).
   */
  marketsBought: number;
}

/** Agregado do ledger (SUM/counts indexados no SQL — ver operations-repo.computeStats). */
export async function computeStats(): Promise<JournalStats> {
  return dbReadStats();
}

export interface TraderJournalStats {
  /** Trades distintos do trader que o bot copiou (dedup por sourceTradeId, fallback id). */
  tradesCopied: number;
  /** PnL realizado acumulado nas operações que rastreiam o trader. */
  pnlRealizedUsd: number;
}

/**
 * Agrega o ledger por trader de origem (GROUP BY trader no SQL). Usado por /api/leaders
 * para diferenciar "monitorados" de "geradores reais" (apareceram como sourceTrader em
 * ao menos um trade executado). Dedup por (trader, sourceTradeId).
 */
export async function computeStatsByTrader(): Promise<Map<string, TraderJournalStats>> {
  return dbReadStatsByTrader();
}
