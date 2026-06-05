/**
 * Backfill + reconciliação (Fase 5 da migração arquivos → MySQL).
 *
 * Uso: `npm run db:backfill [-- --dry-run] [-- --limit N]`
 *
 * Faz duas coisas, depois imprime um relatório de reconciliação e PARA:
 *
 *  1. IMPORTA o estado existente dos arquivos (`trades.json`+`trades.jsonl`,
 *     `positions.json`, `seen.json`, `pnl-history.jsonl`, `redeem-skip.json`) pro DB,
 *     lowercasing trader. Idempotente (mesmos `ON DUPLICATE KEY` da DAL). **Os redeems
 *     do arquivo NÃO são importados** — são reconstruídos no passo 2 a partir da fonte
 *     autoritativa on-chain (o arquivo só tem 9 dos 16 e com base de custo divergente;
 *     decisão do usuário na Fase 5).
 *
 *  2. RECONSTRÓI as SAÍDAS de capital a partir da atividade on-chain autoritativa
 *     (Bullpen CLI `polymarket activity` da wallet), corrigindo o viés de sobrevivência
 *     (REGRA 3 do CLAUDE.md). Para cada `condition_id`:
 *       - resgatado on-chain (REDEEM)        → `side='redeem'`, pnl = proceeds − custo
 *       - comprado, NÃO aberto, NÃO resgatado → `side='loss'`,   pnl = −custo (o cemitério)
 *       - aberto                              → fica como posição (unrealized, não realizado)
 *     Custo = Σ(notional dos BUYs daquela condição), bem definido pela fonte on-chain.
 *     Candidato de baixa confiança (BUY sem condition_id, ou winner/perda sem BUY
 *     on-chain p/ derivar custo) → **SINALIZADO no relatório, NÃO gravado** (REGRA 5).
 *     Zero número fabricado silencioso.
 *
 * Banco-alvo: `BACKFILL_DB_URL` ou `DB_TEST_URL` (banco isolado) se setado; senão o pool
 * da app (`config.db`). O alvo é logado em destaque antes de qualquer escrita.
 *
 * `--dry-run`: não grava nada; só puxa on-chain + lê arquivos e imprime o relatório.
 */
import fs from "node:fs/promises";
import { z } from "zod";
import type { Pool } from "mysql2/promise";
import { config } from "../config.js";
import { runBullpen } from "../bullpen/exec.js";
import { getPool, createPool, parseDbUrl, withTransaction } from "./pool.js";
import { ensureMarketStubsBatch } from "./markets-repo.js";
import { insertOperationsBatch, computeStats } from "./operations-repo.js";
import { upsertBatch as upsertPositionsBatch, type PositionUpsert } from "./positions-repo.js";
import { markBatch } from "./seen-repo.js";
import { insertSnapshot } from "./pnl-repo.js";
import { mirror as mirrorRedeemSkip, type SkipMap } from "./redeem-skip-repo.js";
import { insertDeposit, type Deposit } from "./deposits-repo.js";
import type { TradeJournalRow, JournalStats } from "../lib/trades-journal.js";
import type { PositionsMap, SeenMap } from "../bot/state.js";
import type { PnlSnapshot } from "../lib/pnl-history.js";

// Wallet do usuário — defina via BACKFILL_WALLET no .env (sem default versionado).
const WALLET = (process.env.BACKFILL_WALLET ?? "").toLowerCase();

// Aporte líquido on-chain (depósitos − saques) = soma de KNOWN_DEPOSITS abaixo.
// CONTEXTO p/ o cross-check patrimônio−aporte, não fonte autoritativa do ledger.
// Defina via BACKFILL_APORTE_USD no .env (deve bater com a soma de KNOWN_DEPOSITS).
const APORTE_USD = Number(process.env.BACKFILL_APORTE_USD ?? "0");

// Depósitos externos do usuário, capturados on-chain (eth_getLogs). Preencha com os
// SEUS depósitos (chaves naturais (tx_hash, log_index) + valores) para o rebuild
// (truncate → backfill) re-semear `deposits` sem duplicar (INSERT IGNORE). A soma DEVE
// bater com BACKFILL_APORTE_USD — guard anti-drift em `seedKnownDeposits` recusa gravar.
// Vazio na release pública: a derivação genérica on-chain é o plano de release (seção C
// de docs/plans/release-publica-onboarding-migracao.md).
const KNOWN_DEPOSITS: Deposit[] = [];

const ACTIVITY_LIMIT = (() => {
  const i = process.argv.indexOf("--limit");
  return i >= 0 && process.argv[i + 1] ? Number(process.argv[i + 1]) : 2000;
})();
const DRY_RUN = process.argv.includes("--dry-run");

// Schema TOLERANTE da activity: o `activityResponseSchema` do repo exige `side` enum e
// `outcome` string, mas REDEEMs vêm com `side:null outcome:null outcome_index:999` —
// rejeitaria o batch inteiro. Aqui tudo é opcional/nullable; passthrough tolera o resto.
const activityItemSchema = z
  .object({
    transaction_hash: z.string(),
    timestamp: z.string(),
    slug: z.string().nullable().optional(),
    outcome: z.string().nullable().optional(),
    side: z.string().nullable().optional(),
    size: z.number().nullable().optional(),
    usdc_size: z.number().nullable().optional(),
    price: z.number().nullable().optional(),
    condition_id: z.string().nullable().optional(),
    event_slug: z.string().nullable().optional(),
    title: z.string().nullable().optional(),
    type: z.string().nullable().optional(),
  })
  .passthrough();
const activitySchema = z.object({ activities: z.array(activityItemSchema) });
type ActivityItem = z.infer<typeof activityItemSchema>;

const positionItemSchema = z
  .object({
    slug: z.string().nullable().optional(),
    outcome: z.string().nullable().optional(),
    shares: z.number().nullable().optional(),
    condition_id: z.string().nullable().optional(),
    current_price: z.number().nullable().optional(),
    title: z.string().nullable().optional(),
    market: z.string().nullable().optional(),
  })
  .passthrough();
const positionsSchema = z.object({
  positions: z.array(positionItemSchema),
  summary: z.record(z.unknown()).optional(),
});

function selectPool(): { pool: Pool; label: string } {
  const url = process.env.BACKFILL_DB_URL ?? process.env.DB_TEST_URL;
  if (url) {
    const opts = parseDbUrl(url);
    return {
      pool: createPool(opts),
      label: `${opts.host}:${opts.port}/${opts.database} (via ${process.env.BACKFILL_DB_URL ? "BACKFILL_DB_URL" : "DB_TEST_URL"})`,
    };
  }
  return {
    pool: getPool(),
    label: `${config.db.host}:${config.db.port}/${config.db.name} (config.db)`,
  };
}

async function fetchActivity(
  type: "trade" | "redeem",
  side?: "buy" | "sell",
): Promise<ActivityItem[]> {
  const args = ["polymarket", "activity", "--address", WALLET, "--type", type];
  if (side) args.push("--side", side);
  args.push("--limit", String(ACTIVITY_LIMIT));
  const raw = await runBullpen(args, { schema: activitySchema, mutating: false, timeoutMs: 60_000 });
  return raw.activities;
}

// Replica os predicados de computeStats (file backend) sobre um array de linhas, sem
// depender do gating de STORAGE_BACKEND — dá o lado "arquivo (enviesado)" do relatório.
const EXECUTED = new Set(["filled", "partial", "redeem"]);
function statsFromRows(rows: TradeJournalRow[]): JournalStats {
  let realizedPnl = 0, winners = 0, losers = 0, withPnl = 0, executed = 0;
  let closedTrades = 0, buysFilled = 0, totalNotionalUsd = 0;
  const boughtSlugs = new Set<string>();
  const CLOSED = new Set(["sell", "redeem", "expired", "loss"]);
  for (const r of rows) {
    if (EXECUTED.has(r.status)) executed += 1;
    if (r.side === "buy" && (r.status === "filled" || r.status === "partial")) {
      buysFilled += 1;
      if (Number.isFinite(r.notionalUsd)) totalNotionalUsd += r.notionalUsd;
    }
    if (r.side === "buy" && r.status !== "failed") boughtSlugs.add(r.market);
    if (CLOSED.has(r.side) && EXECUTED.has(r.status)) closedTrades += 1;
    if (typeof r.pnlRealizedUsd === "number") {
      realizedPnl += r.pnlRealizedUsd;
      withPnl += 1;
      if (r.pnlRealizedUsd > 0) winners += 1;
      else if (r.pnlRealizedUsd < 0) losers += 1;
    }
  }
  return {
    realizedPnl,
    winRate: withPnl > 0 ? winners / withPnl : null,
    executedTrades: executed,
    winners,
    losers,
    closedTrades,
    buysFilled,
    totalNotionalUsd,
    marketsBought: boughtSlugs.size,
  };
}

interface Reconstructed {
  winners: TradeJournalRow[];
  losses: TradeJournalRow[];
  flagged: string[]; // candidatos de baixa confiança — sinalizados, NÃO gravados
  winnerCost: number;
  winnerProceeds: number;
  lossCost: number;
  openCost: number;
  openMktValue: number;
  openConds: number;
}

function num(v: number | null | undefined): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

async function reconstruct(): Promise<Reconstructed> {
  const buys = await fetchActivity("trade", "buy");
  const sells = await fetchActivity("trade", "sell");
  const redeems = await fetchActivity("redeem");
  const posResp = await runBullpen(
    ["polymarket", "positions", "--address", WALLET],
    { schema: positionsSchema, mutating: false, timeoutMs: 60_000 },
  );

  const flagged: string[] = [];

  // A reconstrução de perda assume que "comprado, não-aberto, não-resgatado" resolveu a
  // ZERO (perda = custo total). Uma SELL recupera capital antes do vencimento e quebra
  // essa premissa (a perda seria menor). Hoje a wallet tem 0 sells on-chain; se aparecer
  // alguma, SINALIZA por condição (não fabrica accounting de sell que o dado não exige).
  const sellConds = new Set<string>();
  for (const s of sells) {
    if (s.condition_id) sellConds.add(s.condition_id);
    flagged.push(
      `SELL on-chain ${(s.condition_id ?? "?").slice(0, 14)}… ($${num(s.usdc_size).toFixed(4)}) — premissa de perda-a-zero pode superestimar; revisar manualmente`,
    );
  }

  // Agrega custo (Σ notional) e metadados representativos por condição comprada.
  interface BuyAgg {
    cost: number;
    n: number;
    slug: string | null;
    title: string | null;
    outcome: string | null;
    lastTs: string;
  }
  const buyByCond = new Map<string, BuyAgg>();
  for (const b of buys) {
    const cond = b.condition_id;
    if (!cond) {
      // BUY órfão sem condition_id: não dá pra atribuir custo a uma condição → SINALIZA.
      flagged.push(
        `BUY sem condition_id (tx ${b.transaction_hash.slice(0, 12)}…, slug=${b.slug ?? "?"}, $${num(b.usdc_size).toFixed(4)}) — não gravado`,
      );
      continue;
    }
    const cur = buyByCond.get(cond) ?? {
      cost: 0,
      n: 0,
      slug: b.slug ?? null,
      title: b.title ?? null,
      outcome: b.outcome ?? null,
      lastTs: b.timestamp,
    };
    cur.cost += num(b.usdc_size);
    cur.n += 1;
    if (b.timestamp > cur.lastTs) cur.lastTs = b.timestamp;
    buyByCond.set(cond, cur);
  }

  // Proceeds (Σ usdc_size) por condição resgatada.
  interface RedeemAgg {
    proceeds: number;
    slug: string | null;
    title: string | null;
    lastTs: string;
  }
  const redeemByCond = new Map<string, RedeemAgg>();
  for (const r of redeems) {
    const cond = r.condition_id;
    if (!cond) {
      flagged.push(
        `REDEEM sem condition_id (tx ${r.transaction_hash.slice(0, 12)}…, $${num(r.usdc_size).toFixed(4)}) — não gravado`,
      );
      continue;
    }
    const cur = redeemByCond.get(cond) ?? {
      proceeds: 0,
      slug: r.slug ?? null,
      title: r.title ?? null,
      lastTs: r.timestamp,
    };
    cur.proceeds += num(r.usdc_size);
    if (r.timestamp > cur.lastTs) cur.lastTs = r.timestamp;
    redeemByCond.set(cond, cur);
  }

  const openConds = new Set<string>();
  let openMktValue = 0;
  for (const p of posResp.positions) {
    if (p.condition_id) openConds.add(p.condition_id);
    openMktValue += num(p.shares) * num(p.current_price);
  }

  // WINNERS: condições resgatadas on-chain. pnl = proceeds − custo dos BUYs.
  const winners: TradeJournalRow[] = [];
  let winnerCost = 0, winnerProceeds = 0;
  for (const [cond, r] of redeemByCond) {
    const buy = buyByCond.get(cond);
    if (!buy) {
      // Resgatado sem BUY on-chain → custo indeterminado. NÃO fabrica custo=0. SINALIZA.
      flagged.push(
        `REDEEM ${cond.slice(0, 14)}… sem BUY on-chain p/ derivar custo (proceeds $${r.proceeds.toFixed(4)}) — não gravado`,
      );
      continue;
    }
    const cost = buy.cost;
    winnerCost += cost;
    winnerProceeds += r.proceeds;
    winners.push({
      // ID determinístico (sem timestamp) → re-rodar colapsa na mesma linha via PK.
      id: `redeem-${cond}`,
      ts: r.lastTs,
      trader: null,
      market: buy.slug ?? r.slug ?? cond,
      title: buy.title ?? r.title ?? null,
      outcome: buy.outcome ?? "-",
      side: "redeem",
      sharesRequested: 0,
      sharesFilled: r.proceeds,
      fillPriceAvg: 1,
      notionalUsd: r.proceeds,
      status: "redeem",
      pnlRealizedUsd: r.proceeds - cost,
      conditionId: cond,
    });
  }

  // LOSSES: comprado, NÃO aberto, NÃO resgatado → resolveu perdendo a zero. pnl = −custo.
  const losses: TradeJournalRow[] = [];
  let lossCost = 0;
  for (const [cond, buy] of buyByCond) {
    // sellConds excluído: uma condição com SELL recuperou capital → não é perda-a-zero
    // (já sinalizada acima p/ revisão manual em vez de gravar um número possivelmente errado).
    if (openConds.has(cond) || redeemByCond.has(cond) || sellConds.has(cond)) continue;
    lossCost += buy.cost;
    losses.push({
      id: `loss-${cond}`,
      ts: buy.lastTs, // sem evento de resolução on-chain; usa o último BUY como marco
      trader: null,
      market: buy.slug ?? cond,
      title: buy.title,
      outcome: buy.outcome ?? "-",
      side: "loss",
      sharesRequested: 0,
      sharesFilled: 0,
      fillPriceAvg: 0,
      notionalUsd: buy.cost,
      status: "redeem", // status executado de SAÍDA (entra em closedTrades/executed)
      pnlRealizedUsd: -buy.cost,
      conditionId: cond,
    });
  }

  // Custo das abertas (p/ unrealized = mkt − custo). Aberta sem BUY on-chain → custo 0 (sinaliza).
  let openCost = 0;
  for (const cond of openConds) {
    const buy = buyByCond.get(cond);
    if (!buy) {
      flagged.push(`Posição aberta ${cond.slice(0, 14)}… sem BUY on-chain — custo tratado como $0`);
      continue;
    }
    openCost += buy.cost;
  }

  return {
    winners,
    losses,
    flagged,
    winnerCost,
    winnerProceeds,
    lossCost,
    openCost,
    openMktValue,
    openConds: openConds.size,
  };
}

async function importFiles(pool: Pool): Promise<{ imported: number; skippedRedeems: number }> {
  // --- trades (exclui redeems do arquivo — reconstruídos on-chain) ---
  const allTrades = await readTradesFile();
  const toImport = allTrades.filter((r) => r.side !== "redeem");
  const skippedRedeems = allTrades.length - toImport.length;

  // Lote: 1 INSERT multi-row de stubs + 1 de operations por chunk (vs. 2 round-trips por
  // linha). 500 linhas × 17 colunas = 8.5k placeholders, bem abaixo do teto do protocolo.
  const CHUNK = 500;
  for (let i = 0; i < toImport.length; i += CHUNK) {
    const chunk = toImport.slice(i, i + CHUNK);
    await withTransaction(pool, async (conn) => {
      await ensureMarketStubsBatch(
        conn,
        chunk.map((row) => ({
          slug: row.market,
          title: row.title ?? null,
          conditionId: row.conditionId ?? null,
        })),
      );
      await insertOperationsBatch(conn, chunk);
    });
  }

  // --- positions ---
  const positions = await readPositionsFile();
  const posUpserts: PositionUpsert[] = [];
  for (const [key, record] of Object.entries(positions)) {
    const parts = key.split("::");
    if (parts.length < 3) continue;
    const trader = parts[0]!;
    const outcome = parts[parts.length - 1]!;
    const slug = parts.slice(1, -1).join("::");
    posUpserts.push({ trader, slug, outcome, record });
  }
  for (let i = 0; i < posUpserts.length; i += CHUNK) {
    const chunk = posUpserts.slice(i, i + CHUNK);
    await withTransaction(pool, async (conn) => {
      await ensureMarketStubsBatch(conn, chunk.map((p) => ({ slug: p.slug })));
      await upsertPositionsBatch(conn, chunk);
    });
  }

  // --- seen ---
  const seen = await readSeenFile();
  const seenEntries: Array<{ trader: string; tradeId: string }> = [];
  for (const [trader, ids] of Object.entries(seen)) {
    for (const id of ids) seenEntries.push({ trader, tradeId: id });
  }
  for (let i = 0; i < seenEntries.length; i += 500) {
    await markBatch(pool, seenEntries.slice(i, i + 500));
  }

  // --- pnl-history ---
  // ⚠ insertSnapshot é append puro (não idempotente): re-rodar o backfill duplica a série.
  // Como é execução única pré-restart, ok — se precisar re-rodar, truncar `pnl` antes.
  const snapshots = await readPnlHistoryFile();
  for (const s of snapshots) await insertSnapshot(pool, s);

  // --- redeem-skip ---
  const skipMap = await readRedeemSkip();
  await withTransaction(pool, async (conn) => {
    await mirrorRedeemSkip(conn, skipMap);
  });

  return { imported: toImport.length, skippedRedeems };
}

async function readRedeemSkip(): Promise<SkipMap> {
  try {
    const raw = await fs.readFile(config.redeemSkipFile, "utf8");
    const obj = JSON.parse(raw) as unknown;
    return obj && typeof obj === "object" ? (obj as SkipMap) : {};
  } catch {
    return {};
  }
}

// ---------- Leitores de arquivo LEGADO (entrada do backfill) ----------
// Após o cutover DB-only, o runtime não lê mais data/*.json — o backfill é o ÚNICO ponto
// que ainda lê os arquivos legados. Estes leitores são auto-contidos (não dependem de
// loadPositions/loadSeen/readTrades, que agora leem do DB) para que `npm run db:backfill`
// importe arquivo→DB mesmo com o código já em DB-only. Portam a lógica que vivia em
// trades-journal.ts/state.ts/pnl-history.ts antes da remoção.

async function readTradesFile(): Promise<TradeJournalRow[]> {
  const readLegacyArray = async (): Promise<TradeJournalRow[]> => {
    try {
      const raw = await fs.readFile(config.tradesFile, "utf8");
      if (!raw.trim()) return [];
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as TradeJournalRow[]) : [];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  };
  const readJsonl = async (): Promise<TradeJournalRow[]> => {
    let raw = "";
    try {
      raw = await fs.readFile(config.tradesJsonlFile, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const rows: TradeJournalRow[] = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line) as TradeJournalRow);
      } catch {
        // linha parcial/corrompida (crash no meio de um append) — ignora
      }
    }
    return rows;
  };
  const [legacy, jsonl] = await Promise.all([readLegacyArray(), readJsonl()]);
  return [...legacy, ...jsonl];
}

async function readPositionsFile(): Promise<PositionsMap> {
  try {
    const raw = await fs.readFile(config.positionStateFile, "utf8");
    if (!raw.trim()) return {};
    return JSON.parse(raw) as PositionsMap;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
}

async function readSeenFile(): Promise<SeenMap> {
  try {
    const raw = await fs.readFile(config.seenStateFile, "utf8");
    if (!raw.trim()) return {};
    return JSON.parse(raw) as SeenMap;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
}

async function readPnlHistoryFile(): Promise<PnlSnapshot[]> {
  let raw = "";
  try {
    raw = await fs.readFile(config.pnlHistoryFile, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const rows: PnlSnapshot[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as PnlSnapshot;
      if (typeof parsed.ts === "string" && typeof parsed.realizedPnl === "number") {
        rows.push(parsed);
      }
    } catch {
      // linha parcial/corrompida — ignora
    }
  }
  return rows;
}

async function writeReconstruction(pool: Pool, recon: Reconstructed): Promise<void> {
  const rows = [...recon.winners, ...recon.losses];
  const CHUNK = 500;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    await withTransaction(pool, async (conn) => {
      await ensureMarketStubsBatch(
        conn,
        chunk.map((row) => ({
          slug: row.market,
          title: row.title ?? null,
          conditionId: row.conditionId ?? null,
        })),
      );
      await insertOperationsBatch(conn, chunk);
    });
  }
}

/**
 * Re-semeia os 2 depósitos externos conhecidos (aporte) na tabela `deposits`. Idempotente
 * via INSERT IGNORE (mesmas chaves do 0002). Guard anti-drift: a soma das linhas DEVE bater
 * com APORTE_USD, senão recusa gravar — não deixa o aporte do Extrato divergir do usado no
 * cross-check de P&L (espírito da REGRA 4).
 */
async function seedKnownDeposits(pool: Pool): Promise<void> {
  const sum = KNOWN_DEPOSITS.reduce((acc, d) => acc + d.amountUsd, 0);
  if (Math.abs(sum - APORTE_USD) > 0.01) {
    throw new Error(
      `Seed de depósitos ($${sum.toFixed(2)}) diverge de APORTE_USD ($${APORTE_USD.toFixed(2)}) — ` +
        `reconcilie KNOWN_DEPOSITS com BACKFILL_APORTE_USD antes de gravar.`,
    );
  }
  await withTransaction(pool, async (conn) => {
    for (const d of KNOWN_DEPOSITS) await insertDeposit(conn, d);
  });
}

function fmt(n: number): string {
  return (n >= 0 ? "+" : "") + n.toFixed(4);
}

async function main(): Promise<void> {
  const log = (s = "") => console.log(s);
  // Dry-run não toca no DB (roda sem túnel/conexão) — só puxa on-chain + lê arquivos.
  const selected = DRY_RUN ? null : selectPool();

  log("═".repeat(72));
  log(`  BACKFILL + RECONCILIAÇÃO (Fase 5)${DRY_RUN ? "  [DRY-RUN — não grava, não conecta no DB]" : ""}`);
  log(`  Banco-alvo : ${selected?.label ?? "—"}`);
  log(`  Wallet     : ${WALLET}`);
  log(`  Activity   : limit ${ACTIVITY_LIMIT}`);
  log("═".repeat(72));

  try {
    // Lado "arquivo (enviesado)" — antes de qualquer escrita.
    const fileRows = await readTradesFile();
    const fileStats = statsFromRows(fileRows);

    // Reconstrução on-chain (sempre roda; só não grava em dry-run).
    log("\n→ Puxando atividade on-chain autoritativa (Bullpen)…");
    const recon = await reconstruct();

    let imported = 0, skippedRedeems = 0;
    // Em dry-run, o lado "DB" do relatório é PROJETADO em memória (o que SERIA gravado):
    // arquivo sem redeems + reconstrução. Sem isso o dry-run não tem como mostrar o
    // resultado pós-reconstrução sem tocar no banco.
    let dbStats: JournalStats;
    if (selected) {
      log("→ Importando arquivos → DB (idempotente)…");
      const r = await importFiles(selected.pool);
      imported = r.imported;
      skippedRedeems = r.skippedRedeems;
      log("→ Gravando reconstrução (winners + perdas)…");
      await writeReconstruction(selected.pool, recon);
      log(`→ Semeando ${KNOWN_DEPOSITS.length} depósitos externos conhecidos (aporte $${APORTE_USD.toFixed(2)}, idempotente)…`);
      await seedKnownDeposits(selected.pool);
      dbStats = await computeStats(selected.pool);
    } else {
      const projected = [
        ...fileRows.filter((r) => r.side !== "redeem"),
        ...recon.winners,
        ...recon.losses,
      ];
      skippedRedeems = fileRows.length - fileRows.filter((r) => r.side !== "redeem").length;
      dbStats = statsFromRows(projected);
    }

    // ---------- RELATÓRIO ----------
    log("\n" + "─".repeat(72));
    log("RECONSTRUÇÃO DE PERDAS (REGRA 3 — fonte on-chain autoritativa)");
    log("─".repeat(72));

    log(`\nWINNERS (resgatados on-chain): ${recon.winners.length}`);
    log(`  custo $${recon.winnerCost.toFixed(4)}  proceeds $${recon.winnerProceeds.toFixed(4)}  realizado ${fmt(recon.winnerProceeds - recon.winnerCost)}`);
    for (const w of recon.winners) {
      log(`    ${w.conditionId!.slice(0, 16)}…  ${w.market.slice(0, 38).padEnd(38)}  pnl ${fmt(w.pnlRealizedUsd!)}`);
    }

    log(`\nPERDAS reconstruídas (comprado, não-aberto, não-resgatado): ${recon.losses.length}`);
    log(`  custo total (= perda realizada) ${fmt(-recon.lossCost)}`);
    for (const l of recon.losses) {
      log(`    ${l.conditionId!.slice(0, 16)}…  ${l.market.slice(0, 38).padEnd(38)}  custo $${l.notionalUsd.toFixed(4)}  pnl ${fmt(l.pnlRealizedUsd!)}`);
    }

    log(`\nABERTAS: ${recon.openConds}  custo $${recon.openCost.toFixed(4)}  mkt $${recon.openMktValue.toFixed(4)}  unrealized ${fmt(recon.openMktValue - recon.openCost)}`);

    log(`\nCANDIDATOS DE BAIXA CONFIANÇA (sinalizados, NÃO gravados — REGRA 5): ${recon.flagged.length}`);
    for (const f of recon.flagged) log(`    ⚠ ${f}`);

    log("\n" + "─".repeat(72));
    log("RECONCILIAÇÃO arquivo-vs-DB");
    log("─".repeat(72));
    const pad = (s: string) => s.padEnd(20);
    const col = (n: number) => n.toFixed(4).padStart(14);
    log(`  ${pad("métrica")}${"arquivo".padStart(14)}${"DB".padStart(14)}`);
    log(`  ${pad("realizedPnl")}${col(fileStats.realizedPnl)}${col(dbStats.realizedPnl)}`);
    log(`  ${pad("winners")}${col(fileStats.winners)}${col(dbStats.winners)}`);
    log(`  ${pad("losers")}${col(fileStats.losers)}${col(dbStats.losers)}`);
    log(`  ${pad("closedTrades")}${col(fileStats.closedTrades)}${col(dbStats.closedTrades)}`);
    log(`  ${pad("buysFilled")}${col(fileStats.buysFilled)}${col(dbStats.buysFilled)}`);
    log(`  ${pad("totalNotionalUsd")}${col(fileStats.totalNotionalUsd)}${col(dbStats.totalNotionalUsd)}`);
    log(`  ${pad("executedTrades")}${col(fileStats.executedTrades)}${col(dbStats.executedTrades)}`);
    log(
      DRY_RUN
        ? `\n  (projeção) redeems do arquivo pulados (reconstruídos on-chain)=${skippedRedeems}`
        : `\n  trades importados=${imported}  redeems do arquivo pulados (reconstruídos on-chain)=${skippedRedeems}`,
    );

    log("\n" + "─".repeat(72));
    log("P&L RECONCILIADO — dois métodos (REGRA 4, alvo divergência < $5)");
    log("─".repeat(72));
    // dbStats.realizedPnl já reflete o ledger pós-reconstrução (real no DB, ou projetado em dry-run).
    const realizedDb = dbStats.realizedPnl;
    const unrealized = recon.openMktValue - recon.openCost;
    const ledgerTotal = realizedDb + unrealized;
    const equity = recon.openMktValue; // caixa ~0 hoje; usa mkt das abertas como patrimônio
    const equityBridge = equity - APORTE_USD;
    const divergence = Math.abs(ledgerTotal - equityBridge);
    log(`  Realizado (ledger)          ${fmt(realizedDb)}`);
    log(`  Não-realizado (abertas)     ${fmt(unrealized)}`);
    log(`  ───────────────────────────────────`);
    log(`  P&L total (ledger)          ${fmt(ledgerTotal)}`);
    log(`  P&L total (patrimônio−aporte: ${recon.openMktValue.toFixed(2)} − ${APORTE_USD})  ${fmt(equityBridge)}`);
    log(`  Divergência entre métodos   $${divergence.toFixed(4)}  ${divergence < 5 ? "✓ < $5" : "✗ ≥ $5 — INVESTIGAR"}`);
    log(`  Realizado vs relatório 2026-05-28 (−18 a −21):  ${realizedDb >= -21 && realizedDb <= -18 ? "✓ na banda" : "⚠ fora da banda (ver decay das abertas)"}`);

    log("\n" + "═".repeat(72));
    log(DRY_RUN ? "DRY-RUN concluído — nada gravado." : "BACKFILL concluído. Revise o relatório acima antes de aprovar o gate.");
    log("═".repeat(72));
  } finally {
    if (selected) await selected.pool.end();
  }
}

main().catch((err) => {
  console.error("Falha no backfill:", err);
  process.exitCode = 1;
});
