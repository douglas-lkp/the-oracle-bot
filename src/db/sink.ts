/**
 * Camada de persistência no MySQL (fonte ÚNICA de verdade — cutover DB-only, Fase 6).
 * O bot e o dashboard leem e escrevem exclusivamente aqui; não há mais backend de arquivo.
 *
 * Semântica de erro (NÃO é mais fail-open uniforme): com o DB como fonte única, engolir
 * um erro de escrita = perda silenciosa de registro = o viés de sobrevivência que o
 * CLAUDE.md (REGRA 3/5) proíbe. Por isso:
 *   - escritas de REGISTRO/ESTADO (operação, posições, seen, redeem-skip) PROPAGAM o erro
 *     — o tick aborta e re-tenta (idempotência via PK garante segurança no replay);
 *   - escritas DERIVADAS/observabilidade (pnl-snapshot, bot_events) seguem fail-open com
 *     warn — não são dado de dinheiro e não podem travar o tick/logger por um blip de DB.
 */
import { logger } from "../logger.js";
import { getPool, withTransaction } from "./pool.js";
import { ensureMarketStub } from "./markets-repo.js";
import {
  insertOperation,
  listRecent,
  listExtratoEvents,
  sumBuyNotional,
  countFailed,
  deleteFailed,
  computeStats as computeStatsRepo,
  computeStatsByTrader as computeStatsByTraderRepo,
  findTraderByCondition as findTraderByConditionRepo,
} from "./operations-repo.js";
import { upsert as upsertPositionRow, loadAll as loadAllPositions } from "./positions-repo.js";
import { insertSnapshot, readWindow } from "./pnl-repo.js";
import { insertEvent, listActivity, pruneEventsByAge, type BotEvent } from "./events-repo.js";
import {
  markBatch,
  listLeaders,
  loadAll as loadAllSeen,
  pruneSeenByCount,
  type LeaderRow,
} from "./seen-repo.js";
import {
  mirror as mirrorRedeemSkip,
  loadAll as loadAllRedeemSkip,
  type SkipMap,
} from "./redeem-skip-repo.js";
import { getLastSignalMs, setLastSignalMs } from "./immediate-state-repo.js";
import type {
  TradeJournalRow,
  JournalStats,
  TraderJournalStats,
} from "../lib/trades-journal.js";
import type { PnlSnapshot } from "../lib/pnl-history.js";
import type { PositionsMap, SeenMap } from "../bot/state.js";

// ---------- Leituras de estado do BOT (positions/seen/redeem-skip) ----------
// Fecham o gap da migração: o bot lê seu próprio estado do DB, não de arquivo. NÃO são
// fail-open — um erro de DB aqui deve estourar (igual a uma leitura de arquivo falha),
// nunca mascarar estado ausente como vazio (positions vazias por engano = bot às cegas).

export async function dbReadPositions(): Promise<PositionsMap> {
  return loadAllPositions(getPool());
}

export async function dbReadSeen(): Promise<SeenMap> {
  return loadAllSeen(getPool());
}

export async function dbReadRedeemSkip(): Promise<SkipMap> {
  return loadAllRedeemSkip(getPool());
}

/**
 * Lê o timestamp do último sinal imediato (epoch ms) ou null. Estado DERIVADO/não-dinheiro:
 * propaga erro como as demais leituras (o boot em startLoop trata como null em fail-open).
 */
export async function dbReadImmediateSignalMs(): Promise<number | null> {
  return getLastSignalMs(getPool());
}

export async function dbReadStats(): Promise<JournalStats> {
  return computeStatsRepo(getPool());
}

export async function dbReadStatsByTrader(): Promise<Map<string, TraderJournalStats>> {
  return computeStatsByTraderRepo(getPool());
}

/**
 * Trader dominante (por notional de buy) de uma condição, ou null. Leitura de
 * atribuição usada pelo resgatador para carimbar `trader` em redeem/loss — propaga
 * erro (o caller decide o fallback null sem travar a saída de capital).
 */
export async function dbFindTraderByCondition(conditionId: string): Promise<string | null> {
  return findTraderByConditionRepo(getPool(), conditionId);
}

/**
 * Lê operações em ordem CRONOLÓGICA (mais antigo→mais novo), paridade com readTrades de
 * arquivo: listRecent ordena por ts DESC (índice idx_ops_ts), o reverse devolve ascendente.
 */
export async function dbReadTrades(limit?: number): Promise<TradeJournalRow[]> {
  const rows = await listRecent(getPool(), limit);
  return rows.reverse();
}

/** Eventos do extrato (saídas executadas) — leitura filtrada e indexada p/ /api/extrato. */
export async function dbReadExtratoEvents(): Promise<TradeJournalRow[]> {
  return listExtratoEvents(getPool());
}

/** Σ notional dos buys executados — alimenta summary.totalCompradoUsd sem trazer os buys. */
export async function dbReadBuyNotionalTotal(): Promise<number> {
  return sumBuyNotional(getPool());
}

export async function dbReadPnlHistory(): Promise<PnlSnapshot[]> {
  return readWindow(getPool());
}

export async function dbReadActivity(limit: number): Promise<BotEvent[]> {
  return listActivity(getPool(), limit);
}

export async function dbReadLeaders(): Promise<LeaderRow[]> {
  return listLeaders(getPool());
}

// ---------- Poda das tabelas-log (manutenção, fora do caminho de dinheiro) ----------
// bot_events por idade, seen por contagem/trader. Propagam erro/contagem; a orquestração
// (loop) decide o gate de tempo, o fail-open e o log de affectedRows.

/** Remove eventos de auditoria mais antigos que `days`. Retorna quantos removeu. */
export async function dbPruneEvents(days: number): Promise<number> {
  return pruneEventsByAge(getPool(), days);
}

/** Mantém os `keep` IDs mais recentes/trader em `seen`. Retorna quantos removeu. */
export async function dbPruneSeen(keep: number): Promise<number> {
  return pruneSeenByCount(getPool(), keep);
}

// INSERT IGNORE de seen em lotes — evita um único INSERT gigante com milhares de
// placeholders quando o mapa inteiro é re-espelhado.
const SEEN_CHUNK = 500;

/**
 * Decompõe uma PositionKey (`trader::slug::outcome`) de volta em colunas. Inverso
 * exato de positionKey(): trader é o 1º segmento, outcome o último, slug o miolo
 * (preserva slugs improváveis com "::"). Retorna null para chaves malformadas.
 */
function parsePositionKey(
  key: string,
): { trader: string; slug: string; outcome: string } | null {
  const parts = key.split("::");
  if (parts.length < 3) return null;
  const trader = parts[0]!;
  const outcome = parts[parts.length - 1]!;
  const slug = parts.slice(1, -1).join("::");
  return { trader, slug, outcome };
}

/**
 * Grava um append de operação (stub de market + insert idempotente na MESMA tx).
 * AUTORITATIVO: propaga erro (registro de dinheiro não pode sumir; o tick re-tenta,
 * idempotente via PK).
 */
export async function dbAppendOperation(row: TradeJournalRow): Promise<void> {
  await withTransaction(getPool(), async (conn) => {
    await ensureMarketStub(conn, row.market, {
      title: row.title ?? null,
      conditionId: row.conditionId ?? null,
    });
    await insertOperation(conn, row);
  });
}

/** Conta os trades falhados gravados em `operations` (status='failed'). */
export async function dbCountFailed(): Promise<number> {
  return countFailed(getPool());
}

/** Apaga todos os trades falhados (status='failed'). Retorna quantas linhas removeu. */
export async function dbPurgeFailed(): Promise<number> {
  return withTransaction(getPool(), (conn) => deleteFailed(conn));
}

/**
 * Grava o mapa inteiro de posições (stub de market + upsert por linha, numa tx).
 * AUTORITATIVO: propaga erro (estado reconstruível, mas drift silencioso é proibido).
 */
export async function dbSavePositions(map: PositionsMap): Promise<void> {
  await withTransaction(getPool(), async (conn) => {
    for (const [key, record] of Object.entries(map)) {
      const parsed = parsePositionKey(key);
      if (!parsed) continue;
      await ensureMarketStub(conn, parsed.slug);
      await upsertPositionRow(conn, {
        trader: parsed.trader,
        slug: parsed.slug,
        outcome: parsed.outcome,
        record,
      });
    }
  });
}

/**
 * Grava o SeenMap via INSERT IGNORE (idempotente). O cap de 500/trader do estado em
 * memória não existe no DB (PK garante dedup) — o DB acumula MAIS IDs antigos (ver schema
 * `seen`). AUTORITATIVO: propaga erro.
 */
export async function dbSaveSeen(map: SeenMap): Promise<void> {
  const entries: Array<{ trader: string; tradeId: string }> = [];
  for (const [trader, ids] of Object.entries(map)) {
    for (const tradeId of ids) entries.push({ trader, tradeId });
  }
  if (entries.length === 0) return;
  const pool = getPool();
  for (let i = 0; i < entries.length; i += SEEN_CHUNK) {
    await markBatch(pool, entries.slice(i, i + SEEN_CHUNK));
  }
}

/** Grava um snapshot de P&L (append-only). DERIVADO: fail-open com warn (métrica, não dinheiro). */
export async function dbAppendPnlSnapshot(s: PnlSnapshot): Promise<void> {
  try {
    await insertSnapshot(getPool(), s);
  } catch (err) {
    logger.warn({ err: String(err) }, "pnl-snapshot: falha ao gravar no DB (seguindo)");
  }
}

/**
 * Grava um evento de auditoria/atividade (chamado pelo logEvent na borda do logger).
 * DERIVADO/observabilidade: fail-open com warn — não pode travar o logger por um blip de DB.
 */
export async function dbRecordEvent(e: BotEvent): Promise<void> {
  try {
    await insertEvent(getPool(), e);
  } catch (err) {
    logger.warn({ err: String(err) }, "bot_event: falha ao gravar no DB (seguindo)");
  }
}

/**
 * Grava a skip-list inteira (valores absolutos + remove condições ausentes).
 * AUTORITATIVO: propaga erro.
 */
export async function dbSaveRedeemSkip(map: SkipMap): Promise<void> {
  await withTransaction(getPool(), async (conn) => {
    await mirrorRedeemSkip(conn, map);
  });
}

/**
 * Grava o timestamp do último sinal imediato. DERIVADO/não-dinheiro: fail-open com warn
 * (como pnl-snapshot/bot_events) — um blip de DB não pode travar o tick por estado de reserva.
 */
export async function dbSaveImmediateSignalMs(ms: number): Promise<void> {
  try {
    await setLastSignalMs(getPool(), ms);
  } catch (err) {
    logger.warn({ err: String(err) }, "immediate_state: falha ao gravar no DB (seguindo)");
  }
}
