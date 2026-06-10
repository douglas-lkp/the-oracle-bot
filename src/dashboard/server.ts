import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { z } from "zod";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { computeStats, readTrades } from "../lib/trades-journal.js";
import type { TradeStatus } from "../lib/trades-journal.js";
import {
  readPnlHistory,
  filterByWindow,
  downsample,
  type PnlWindow,
} from "../lib/pnl-history.js";
import {
  dbReadActivity,
  dbReadLeaders,
  dbReadExtratoEvents,
  dbReadBuyNotionalTotal,
  dbCountFailed,
  dbPurgeFailed,
} from "../db/sink.js";
import type { BotEvent } from "../db/events-repo.js";
import { buildExtrato } from "../lib/extrato.js";
import { listDeposits, type Deposit } from "../db/deposits-repo.js";
import { scanDeposits } from "../db/deposits-scan.js";
import { getPool } from "../db/pool.js";
import { runReconciliation } from "../bot/reconcile.js";
import { runBullpen, BullpenCliError } from "../bullpen/exec.js";
import {
  positionsResponseSchema,
  type Position,
} from "../bullpen/schemas.js";
import {
  ensureMarketEndDates,
  getCachedMarketDate,
  getCachedEventSlug,
} from "../lib/market-dates.js";
import { ensureCategories, getCachedCategory } from "../lib/market-categories.js";
import { botManager } from "./process-manager.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WALLET_SNAPSHOT_FILE = path.join(config.dataDir, "wallet-snapshot.json");

// Trava de segurança: piso/teto do valor por trade (USD). Independe do front —
// qualquer copyAmountUsd recebido na API é forçado a este intervalo.
const MIN_BET_USD = 0.25;
const MAX_BET_USD = 5;

function resolvePublicDir(): string {
  const candidates = [
    path.join(__dirname, "public"),
    path.resolve(process.cwd(), "src/dashboard/public"),
    path.resolve(process.cwd(), "dist/dashboard/public"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0]!;
}
const PUBLIC_DIR = resolvePublicDir();

const PKG_VERSION: string = (() => {
  try {
    const raw = fs.readFileSync(path.resolve(__dirname, "../../package.json"), "utf8");
    return JSON.parse(raw).version ?? "";
  } catch {
    return "";
  }
})();

const app = Fastify({ logger: false });

// ---------- Hardening: Origin allowlist + headers + rate limit ----------
//
// O painel mora em 127.0.0.1 acessível via túnel SSH/Tailnet, e não tem auth.
// Sem isso, qualquer aba aberta no mesmo browser pode disparar POSTs e mover
// dinheiro real. Modelo de ameaça: CSRF cross-site. Defesa: Origin/Referer
// match (browser não permite forjar Origin entre origens).
const ALLOWED_ORIGINS = new Set<string>(
  [
    `http://127.0.0.1:${config.dashboardPort}`,
    `http://localhost:${config.dashboardPort}`,
    `http://[::1]:${config.dashboardPort}`,
    ...config.dashboardAllowedOrigins,
  ],
);
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

app.addHook("onRequest", async (req, reply) => {
  if (!MUTATING_METHODS.has(req.method)) return;
  const origin =
    (typeof req.headers.origin === "string" && req.headers.origin) ||
    originOf(typeof req.headers.referer === "string" ? req.headers.referer : undefined);
  if (!origin || !ALLOWED_ORIGINS.has(origin)) {
    logger.warn(
      { method: req.method, url: req.url, origin: origin ?? null, ip: req.ip },
      "POST rejeitado por origin não permitido",
    );
    return reply.status(403).send({ error: "origin não permitido" });
  }
});

// Token bucket in-memory por IP. Sem dep externa (CLAUDE.md §2 simplicidade).
// Buckets enxutos: tokens flutuantes + lastRefill em ms.
interface Bucket {
  tokens: number;
  lastRefill: number;
}
interface RateRule {
  capacity: number; // burst
  refillPerSec: number; // sustained
}
const POST_RULE: RateRule = { capacity: 10, refillPerSec: 10 / 60 }; // 10/min
const EXPENSIVE_GET_RULE: RateRule = { capacity: 60, refillPerSec: 60 / 60 }; // 60/min
const EXPENSIVE_GET_PATHS = new Set(["/api/log", "/api/activity", "/api/leaders"]);
const rateBuckets = new Map<string, Bucket>();

function rateConsume(key: string, rule: RateRule, now: number): boolean {
  const b = rateBuckets.get(key) ?? { tokens: rule.capacity, lastRefill: now };
  const elapsed = (now - b.lastRefill) / 1000;
  b.tokens = Math.min(rule.capacity, b.tokens + elapsed * rule.refillPerSec);
  b.lastRefill = now;
  if (b.tokens < 1) {
    rateBuckets.set(key, b);
    return false;
  }
  b.tokens -= 1;
  rateBuckets.set(key, b);
  return true;
}

app.addHook("onRequest", async (req, reply) => {
  // Kill switch é soberano: /api/stop NUNCA é estrangulado pelo rate limit. O usuário
  // pode estar martelando Parar diante de movimentação estranha de dinheiro.
  if (req.url.split("?")[0] === "/api/stop") return;
  let rule: RateRule | null = null;
  if (MUTATING_METHODS.has(req.method) && req.url.startsWith("/api/")) {
    rule = POST_RULE;
  } else if (req.method === "GET" && EXPENSIVE_GET_PATHS.has(req.url.split("?")[0]!)) {
    rule = EXPENSIVE_GET_RULE;
  }
  if (!rule) return;
  const key = `${req.ip}::${rule === POST_RULE ? "post" : "get"}`;
  if (!rateConsume(key, rule, Date.now())) {
    return reply.status(429).send({ error: "rate limit excedido" });
  }
});

app.addHook("onSend", async (_req, reply, payload) => {
  reply.header(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  );
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("X-Frame-Options", "DENY");
  reply.header("Referrer-Policy", "no-referrer");
  reply.header("Cross-Origin-Resource-Policy", "same-origin");
  reply.header("Cross-Origin-Opener-Policy", "same-origin");
  return payload;
});

let statsCache: { at: number; data: Awaited<ReturnType<typeof computeStats>> } | null = null;

interface WalletSummary {
  cashBalance: number | null;
  totalValue: number | null;
  walletValue: number | null;
  unrealizedPnl: number | null;
  // Realizado SEGUNDO A BULLPEN (preço × cotas, sem a taxa de compra). Difere do nosso
  // realizedPnl do ledger (que conta o USDC bruto gasto, taxa incluída). Usado só para a
  // linha de reconciliação do hero — NUNCA substitui o número oficial (ledger).
  bullpenRealizedPnl: number | null;
  activePositions: number | null;
  redeemableCount: number | null;
  positions: Position[];
  updatedAt: number;
  lastSuccessAt: number | null;
  stale: boolean;
  error: string | null;
  // Sessão da Bullpen expirada (precisa de `bullpen login`). Estado crítico: o bot
  // não lê a carteira NEM opera até reautenticar. Sinaliza o banner vermelho de alerta
  // máximo no painel — distinto do stale comum (CLI lenta/timeout), que é recuperável só.
  authExpired: boolean;
}
let walletCache: WalletSummary | null = loadSnapshot();
const WALLET_TTL_MS = 15_000;

function emptySnapshot(): WalletSummary {
  return {
    cashBalance: null,
    totalValue: null,
    walletValue: null,
    unrealizedPnl: null,
    bullpenRealizedPnl: null,
    activePositions: null,
    redeemableCount: null,
    positions: [],
    updatedAt: 0,
    lastSuccessAt: null,
    stale: false,
    error: null,
    authExpired: false,
  };
}

function loadSnapshot(): WalletSummary | null {
  try {
    const raw = fs.readFileSync(WALLET_SNAPSHOT_FILE, "utf8");
    const obj = JSON.parse(raw) as Partial<WalletSummary>;
    if (!obj || !Array.isArray(obj.positions)) return null;
    return {
      ...emptySnapshot(),
      ...obj,
      stale: true,
      error: "snapshot carregado do disco — aguardando primeira atualização",
      // O snapshot em disco não diz se a sessão expirou; reavaliado no próximo refresh.
      authExpired: false,
    };
  } catch {
    return null;
  }
}

function persistSnapshot(s: WalletSummary): void {
  fs.promises
    .writeFile(WALLET_SNAPSHOT_FILE, JSON.stringify(s), "utf8")
    .catch((err) => logger.warn({ err: String(err) }, "falha ao persistir snapshot da carteira"));
}

// Mapeia o erro do refresh da carteira para uma causa curada e segura (sem stderr/tokens),
// distinguindo a NATUREZA da falha (parse/timeout/falha da CLI) em vez de assumir que a
// Polymarket está inacessível. O detalhe cru continua só no log.
// Sessão da Bullpen expirou → precisa de `bullpen login`. A CLI emite "Session expired.
// Run: bullpen login" no stdout/stderr (não na message do BullpenCliError, que é só o
// resumo do exit). Olhamos os três campos por robustez. Usamos só para CLASSIFICAR — o
// conteúdo cru (que poderia conter token) nunca é exposto; o banner usa mensagem fixa.
function isSessionExpired(err: unknown): boolean {
  if (!(err instanceof BullpenCliError)) return false;
  const hay = `${err.message}\n${err.stdout}\n${err.stderr}`.toLowerCase();
  return hay.includes("session expired") || hay.includes("bullpen login");
}

function walletErrorCause(err: unknown): string {
  if (err instanceof BullpenCliError) {
    if (isSessionExpired(err)) return "sessão expirada — faça login novamente (bullpen login)";
    const m = err.message;
    if (m.includes("JSON inválido pelo schema") || m.includes("não-JSON")) {
      return "resposta em formato inesperado";
    }
    if (m.includes("timeout=true")) return "Polymarket sem resposta (timeout)";
    return "Bullpen CLI falhou";
  }
  return "erro ao ler carteira";
}

// Guard de in-flight: uma única chamada `bullpen positions` por vez. Sem isto, com a
// Bullpen lenta/travada (timeout 30s) e o poll de /api/stats a cada 5s, cada poll abria
// um novo subprocesso que empilhava — origem da enxurrada de timeouts no copybot.log.
let walletRefreshInFlight: Promise<void> | null = null;

// Posição "viva" = tem valor de mercado > 0. Mercados que resolveram perdendo continuam
// "open" na Bullpen logada (você detém shares que viraram pó; no Polymarket a perda não
// emite evento de fechamento on-chain), inflando a contagem com o "cemitério". Filtramos
// para a contagem/lista refletirem só as vivas — as perdas seguem registradas no ledger
// de P&L (realizedPnl), que é outro caminho. Mesmo critério usado nos buckets de prazo.
function isLivePosition(p: Position): boolean {
  if (typeof p.shares !== "number" || typeof p.current_price !== "number") return false;
  const value = p.shares * p.current_price;
  return Number.isFinite(value) && value > 0;
}

function refreshWalletCache(): Promise<void> {
  if (walletRefreshInFlight) return walletRefreshInFlight;
  walletRefreshInFlight = (async () => {
    const now = Date.now();
    try {
      const res = await runBullpen(["polymarket", "positions"], {
        schema: positionsResponseSchema,
        mutating: false,
        timeoutMs: 30_000,
      });
      const s = res.summary ?? {};
      // Ignora s.active_count (conta o cemitério também) — a contagem/lista usam só as vivas.
      const livePositions = res.positions.filter(isLivePosition);
      walletCache = {
        cashBalance: s.cash_balance ?? null,
        totalValue: s.total_value ?? null,
        walletValue: s.wallet_value ?? null,
        unrealizedPnl: s.unrealized_pnl ?? null,
        bullpenRealizedPnl: s.realized_pnl ?? null,
        activePositions: livePositions.length,
        redeemableCount: s.redeemable_count ?? null,
        positions: livePositions,
        updatedAt: now,
        lastSuccessAt: now,
        stale: false,
        error: null,
        authExpired: false,
      };
      persistSnapshot(walletCache);
    } catch (err) {
      // Detalhe cru do erro (stderr/paths/comandos, que poderiam conter tokens)
      // fica APENAS no log local. Para o cliente expomos uma CAUSA curada — genérica
      // o bastante pra não vazar nada, específica o bastante pra distinguir a NATUREZA
      // do erro (parse/timeout/falha da CLI) em vez de assumir "inacessível".
      logger.warn({ err: String(err) }, "resumo da carteira falhou");
      const prev = walletCache;
      walletCache = {
        ...(prev ?? emptySnapshot()),
        updatedAt: now,
        stale: true,
        error: walletErrorCause(err),
        authExpired: isSessionExpired(err),
      };
    } finally {
      walletRefreshInFlight = null;
    }
  })();
  return walletRefreshInFlight;
}

// Para /api/positions: pode AGUARDAR a leitura ao vivo (a aba de Posições justifica a
// espera). Cache fresco volta na hora; senão dispara o refresh guardado e aguarda.
async function fetchWalletSummary(): Promise<WalletSummary> {
  const now = Date.now();
  if (walletCache && now - walletCache.updatedAt < WALLET_TTL_MS) return walletCache;
  await refreshWalletCache();
  return walletCache ?? emptySnapshot();
}

// Para /api/stats (poll a cada 5s): NUNCA bloqueia em Bullpen ao vivo. Devolve o cache
// atual na hora e, se stale, dispara o refresh em background (fire-and-forget). Assim
// status/KPIs e o estado dos botões nunca ficam reféns de um `bullpen positions` travado.
function getWalletCachedNonBlocking(): WalletSummary {
  const now = Date.now();
  if (!walletCache || now - walletCache.updatedAt >= WALLET_TTL_MS) {
    void refreshWalletCache();
  }
  return walletCache ?? emptySnapshot();
}

// Nome do banco de produção. Qualquer DB_NAME diferente = ambiente de testes → badge.
const PROD_DB_NAME = "the_oracle_bot";

// Config injetada no <head> antes do <body> renderizar — evita "flash"
// do badge SANDBOX só aparecer depois do primeiro /api/stats.
// A badge aparece quando estamos em ambiente NÃO-produção: banco de testes
// (DB_NAME != produção) OU Bullpen read-only OU o SANDBOX legado.
app.get("/api/runtime-config.js", (_req, reply) => {
  const isTestDb = config.db.name !== PROD_DB_NAME;
  const showSandbox =
    isTestDb || config.bullpenReadOnly || process.env.SANDBOX === "true";
  reply
    .type("application/javascript")
    .send(showSandbox ? `document.documentElement.classList.add("sandbox-mode");` : ``);
});

await app.register(fastifyStatic, {
  root: PUBLIC_DIR,
  prefix: "/",
});

// Buckets de tempo para "Por vencimento" (em dias até o end_date_iso).
// Limites inclusivos no topo (≤7d, 8-30d, 31-90d, >90d). "unknown" = posições
// cujo endDate ainda não foi resolvido pelo cache do market-dates.
type DeadlineKey = "le7d" | "d8to30" | "d31to90" | "gt90" | "unknown";
interface DeadlineBucket {
  count: number;
  valueUsd: number;
}
type DeadlineBuckets = Record<DeadlineKey, DeadlineBucket>;

function emptyBuckets(): DeadlineBuckets {
  return {
    le7d: { count: 0, valueUsd: 0 },
    d8to30: { count: 0, valueUsd: 0 },
    d31to90: { count: 0, valueUsd: 0 },
    gt90: { count: 0, valueUsd: 0 },
    unknown: { count: 0, valueUsd: 0 },
  };
}

function bucketKeyForDays(days: number): Exclude<DeadlineKey, "unknown"> {
  if (days <= 7) return "le7d";
  if (days <= 30) return "d8to30";
  if (days <= 90) return "d31to90";
  return "gt90";
}

function daysUntil(iso: string): number | null {
  // mesma normalização do front (fmtEndDate): YYYY-MM-DD puro vira fim do dia UTC
  const isoStr = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T23:59:59Z` : iso;
  const t = Date.parse(isoStr);
  if (Number.isNaN(t)) return null;
  return Math.ceil((t - Date.now()) / 86400000);
}

function computeDeadlineBuckets(positions: Position[]): DeadlineBuckets {
  const out = emptyBuckets();
  for (const p of positions) {
    if (typeof p.shares !== "number" || typeof p.current_price !== "number") continue;
    const value = p.shares * p.current_price;
    if (!Number.isFinite(value) || value <= 0) continue;
    const cached = getCachedMarketDate(p.slug);
    const iso = cached?.endDateIso ?? null;
    const days = iso ? daysUntil(iso) : null;
    const key: DeadlineKey = days === null ? "unknown" : bucketKeyForDays(days);
    out[key].count += 1;
    out[key].valueUsd += value;
  }
  return out;
}

app.get("/api/stats", async () => {
  const now = Date.now();
  if (!statsCache || now - statsCache.at > 1000) {
    statsCache = { at: now, data: await computeStats() };
  }
  const wallet = getWalletCachedNonBlocking();
  const { positions, ...walletNoPositions } = wallet;
  const botStatus = botManager.status();

  // Capital em risco: prioriza wallet_value do bullpen (mark-to-market autoritativo);
  // se vier null, soma das posições. PnL total = realizado + não-realizado, só se
  // o não-realizado for conhecido — senão null pra evitar exibir número incompleto.
  let capitalAtRisk: number | null = wallet.walletValue;
  if (capitalAtRisk === null) {
    let sum = 0;
    let any = false;
    for (const p of positions) {
      if (typeof p.shares === "number" && typeof p.current_price === "number") {
        sum += p.shares * p.current_price;
        any = true;
      }
    }
    capitalAtRisk = any ? sum : null;
  }
  const pnlTotalUsd =
    wallet.unrealizedPnl !== null ? statsCache.data.realizedPnl + wallet.unrealizedPnl : null;
  const deadlineBuckets = positions.length > 0 ? computeDeadlineBuckets(positions) : null;

  return {
    ...statsCache.data,
    capitalAtRisk,
    pnlTotalUsd,
    deadlineBuckets,
    botRunning: botStatus.running,
    botLastExit: botStatus.lastExit ?? null,
    maxMarketDurationDays: botStatus.maxMarketDurationDays ?? null,
    copyAmountUsd: botStatus.copyAmountUsd ?? null,
    balancerEnabled: botStatus.balancerEnabled ?? null,
    balancerCapMarketPct: botStatus.balancerCapMarketPct ?? null,
    balancerCapTraderPct: botStatus.balancerCapTraderPct ?? null,
    balancerCapGlobalPct: botStatus.balancerCapGlobalPct ?? null,
    balancerLayer2Enabled: botStatus.balancerLayer2Enabled ?? null,
    immediateMarketsEnabled: botStatus.immediateMarketsEnabled ?? null,
    immediateMarketsPctFreeCash: botStatus.immediateMarketsPctFreeCash ?? null,
    immediateMarketsTtlMin: botStatus.immediateMarketsTtlMin ?? null,
    immediateMarketsIdleHours: botStatus.immediateMarketsIdleHours ?? null,
    logFailedTrades: botStatus.logFailedTrades ?? null,
    wallet: walletNoPositions,
    version: PKG_VERSION,
  };
});

const VALID_PNL_WINDOWS: PnlWindow[] = ["1d", "7d", "30d", "ytd", "all"];

app.get("/api/pnl-history", async (request, reply) => {
  const q = request.query as { window?: string } | undefined;
  const requested = q?.window ?? "30d";
  if (!VALID_PNL_WINDOWS.includes(requested as PnlWindow)) {
    reply.code(400);
    return { error: "invalid window", allowed: VALID_PNL_WINDOWS };
  }
  const window = requested as PnlWindow;
  const all = await readPnlHistory();
  const filtered = filterByWindow(all, window);
  const series = downsample(filtered, 120);
  return { series, count: filtered.length, window };
});

app.get("/api/positions", async () => {
  const w = await fetchWalletSummary();
  await ensureMarketEndDates(w.positions.map((p) => p.slug));

  // Categoria: o eventSlug já veio da chamada `market` acima. Disparamos o fetch das
  // categorias faltantes em BACKGROUND (sem await) p/ não atrasar a resposta — elas
  // aparecem no próximo poll (~15s). Anexamos só o que já está em cache.
  if (config.categoryEnrichment) {
    const missing = w.positions
      .map((p) => getCachedEventSlug(p.slug))
      .filter((s): s is string => Boolean(s) && !getCachedCategory(s!));
    if (missing.length) {
      ensureCategories(missing).catch((err) =>
        logger.warn({ err: String(err) }, "fill de categorias em background falhou"),
      );
    }
  }

  const positions = w.positions.map((p) => {
    const ev = getCachedEventSlug(p.slug);
    return {
      ...p,
      end_date_iso: getCachedMarketDate(p.slug)?.endDateIso ?? null,
      event_slug: ev,
      category: ev ? getCachedCategory(ev)?.category ?? null : null,
    };
  });
  return {
    positions,
    activeCount: w.activePositions,
    redeemableCount: w.redeemableCount,
    updatedAt: w.updatedAt,
    lastSuccessAt: w.lastSuccessAt,
    stale: w.stale,
    error: w.error,
  };
});

const VALID_TRADE_STATUSES: ReadonlySet<TradeStatus> = new Set([
  "filled",
  "partial",
  "unknown",
  "failed",
  "redeem",
]);

app.get<{ Querystring: { limit?: string; statuses?: string } }>("/api/trades", async (req) => {
  const limit = req.query.limit ? Math.min(500, Math.max(1, Number(req.query.limit))) : 50;
  // Filtro opcional: ?statuses=filled,partial,redeem
  // Valores inválidos são descartados (não viram match) pra evitar surpresa silenciosa.
  const statusFilter = req.query.statuses
    ? new Set(
        req.query.statuses
          .split(",")
          .map((s) => s.trim())
          .filter((s): s is TradeStatus => VALID_TRADE_STATUSES.has(s as TradeStatus)),
      )
    : null;

  const all = await readTrades();
  const filtered = statusFilter && statusFilter.size > 0
    ? all.filter((r) => statusFilter.has(r.status))
    : all;
  const rows = filtered.slice(Math.max(0, filtered.length - limit));

  const slugs = rows.map((r) => r.market).filter((s): s is string => Boolean(s));
  try {
    await ensureMarketEndDates(slugs);
  } catch {
    // fail-open
  }
  const enriched = rows
    .slice()
    .reverse()
    .map((r) => ({
      ...r,
      end_date_iso: r.market ? getCachedMarketDate(r.market)?.endDateIso ?? null : null,
    }));
  return { trades: enriched };
});

// ---------- /api/extrato ----------
// Extrato bancário (5ª aba): depósitos (crédito) + eventos de trade resolvidos,
// com saldo corrente = aporte + resultado realizado acumulado. A matemática de
// dinheiro vive em buildExtrato (pura/testável).
async function fetchDeposits(): Promise<Deposit[]> {
  try {
    return await listDeposits(getPool());
  } catch (err) {
    logger.warn({ err: String(err) }, "extrato: leitura de depósitos falhou (seguindo sem aporte)");
    return [];
  }
}

app.get("/api/extrato", async () => {
  // Leitura nativa e indexada — só os eventos do extrato (saídas executadas) via
  // idx_ops_side_status + um SUM dos buys, em vez de varrer a tabela inteira e
  // descartar os buys no JS.
  const [events, buyNotionalTotalUsd, deposits] = await Promise.all([
    dbReadExtratoEvents(),
    dbReadBuyNotionalTotal(),
    fetchDeposits(),
  ]);
  const { rows, summary } = buildExtrato(events, deposits, { buyNotionalTotalUsd });
  return { rows, summary, updatedAt: Date.now() };
});

const startBodySchema = z
  .object({
    maxMarketDurationDays: z.number().int().min(0).max(365).optional(),
    copyAmountUsd: z.number().positive().finite().optional(),
    balancerEnabled: z.boolean().optional(),
    balancerCapMarketPct: z.number().min(0).max(100).optional(),
    balancerCapTraderPct: z.number().min(0).max(100).optional(),
    balancerCapGlobalPct: z.number().min(0).max(100).optional(),
    balancerLayer2Enabled: z.boolean().optional(),
    immediateMarketsEnabled: z.boolean().optional(),
    immediateMarketsPctFreeCash: z.number().min(0).max(100).optional(),
    immediateMarketsTtlMin: z.number().int().min(1).max(1440).optional(),
    immediateMarketsIdleHours: z.number().min(0).max(168).optional(),
    logFailedTrades: z.boolean().optional(),
  })
  .strict();

app.post("/api/start", async (req, reply) => {
  const parsed = startBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return reply.status(400).send({ error: "body inválido" });
  }
  const {
    maxMarketDurationDays: days,
    copyAmountUsd: rawBet,
    balancerEnabled,
    balancerCapMarketPct,
    balancerCapTraderPct,
    balancerCapGlobalPct,
    balancerLayer2Enabled,
    immediateMarketsEnabled,
    immediateMarketsPctFreeCash,
    immediateMarketsTtlMin,
    immediateMarketsIdleHours,
    logFailedTrades,
  } = parsed.data;
  // Clamp obrigatório no servidor — trava de segurança independente do front.
  const copyAmountUsd =
    rawBet !== undefined ? Math.min(MAX_BET_USD, Math.max(MIN_BET_USD, rawBet)) : undefined;
  const r = botManager.start({
    maxMarketDurationDays: days,
    copyAmountUsd,
    balancerEnabled,
    balancerCapMarketPct,
    balancerCapTraderPct,
    balancerCapGlobalPct,
    balancerLayer2Enabled,
    immediateMarketsEnabled,
    immediateMarketsPctFreeCash,
    immediateMarketsTtlMin,
    immediateMarketsIdleHours,
    logFailedTrades,
  });
  if (!r.ok) return reply.status(409).send(r);
  return r;
});

app.post("/api/stop", async (_req, reply) => {
  const r = await botManager.stop();
  if (!r.ok) return reply.status(409).send(r);
  return r;
});

app.get("/api/status", async () => botManager.status());

// ---------- Registros falhados (purge) ----------
// Trades que não executaram (status='failed') não entram em nenhuma agregação de P&L/KPI
// e seguem auditados em bot_events. Estas rotas só servem pra contar e limpar o ruído
// acumulado na tabela — não tocam em dado de dinheiro.
app.get("/api/operations/failed-count", async () => {
  return { count: await dbCountFailed(), updatedAt: Date.now() };
});

const purgeFailedBodySchema = z.object({ confirm: z.literal(true) }).strict();

app.post("/api/operations/purge-failed", async (req, reply) => {
  const parsed = purgeFailedBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return reply.status(400).send({ error: "confirmação obrigatória" });
  }
  const deleted = await dbPurgeFailed();
  return { ok: true, deleted, updatedAt: Date.now() };
});

// ---------- /api/leaders ----------
// Top traders sendo espelhados — cruzamento via join SQL seen+positions+operations,
// sem chamar bullpen (rápido, indexado).
interface Leader {
  wallet: string;
  tradesSeen: number;
  marketsHeld: number;
  totalBotShares: number;
  tradesCopied: number;
  pnlRealizedUsd: number;
  effective: boolean;
}

async function leadersFromDb(): Promise<Leader[]> {
  const rows = await dbReadLeaders();
  return rows.map((r) => ({
    wallet: r.wallet,
    tradesSeen: r.tradesSeen,
    marketsHeld: r.marketsHeld,
    totalBotShares: r.totalBotShares,
    tradesCopied: r.tradesCopied,
    pnlRealizedUsd: r.pnlRealizedUsd,
    effective: r.tradesCopied > 0,
  }));
}

app.get("/api/leaders", async () => {
  const leaders = await leadersFromDb();
  // Ordem default: efetivos primeiro, depois por mercados em aberto, depois por trades vistos.
  leaders.sort(
    (a, b) =>
      Number(b.effective) - Number(a.effective) ||
      b.tradesCopied - a.tradesCopied ||
      b.marketsHeld - a.marketsHeld ||
      b.tradesSeen - a.tradesSeen,
  );

  const effectiveTotal = leaders.reduce((acc, l) => acc + (l.effective ? 1 : 0), 0);
  return { leaders, total: leaders.length, effectiveTotal, updatedAt: Date.now() };
});

// ---------- /api/reconcile ----------
// GET = dry-run (sem efeito colateral), POST = aplica. Mesmo runner pros dois —
// dry-run só pula o savePositions. O scheduler do bot roda isso a cada 24h;
// estes endpoints destravam inspeção/forçar entre os ciclos.
app.get("/api/reconcile", async (_req, reply) => {
  const out = await runReconciliation({ dryRun: true });
  if (!out.ok) return reply.status(502).send({ error: out.error });
  return {
    dryRun: true,
    diff: out.diff,
    updatedAt: Date.now(),
  };
});

app.post("/api/reconcile", async (_req, reply) => {
  const out = await runReconciliation({ dryRun: false });
  if (!out.ok) return reply.status(502).send({ error: out.error });
  return {
    dryRun: false,
    diff: out.diff,
    updatedAt: Date.now(),
  };
});

// ---------- /api/activity ----------
/**
 * Achata um BotEvent do DB no shape que o front consome: `time` em epoch-ms, `level`
 * numérico, `msg`, e o `context` espalhado no topo (slug/outcome/trader/amountUsd/... que
 * activityRow/renderLog leem).
 */
function botEventToWire(e: BotEvent): Record<string, unknown> {
  const ctx =
    e.context && typeof e.context === "object" ? (e.context as Record<string, unknown>) : {};
  return { ...ctx, time: new Date(e.ts).getTime(), level: e.level, msg: e.msg };
}

app.get<{ Querystring: { limit?: string } }>("/api/activity", async (req) => {
  const limit = req.query.limit
    ? Math.min(200, Math.max(1, Number(req.query.limit)))
    : 30;
  // event_kind IS NOT NULL ORDER BY ts DESC LIMIT N (índice, sem regex).
  const events = (await dbReadActivity(limit)).map(botEventToWire);
  return { events, updatedAt: Date.now() };
});

app.get<{ Querystring: { limit?: string; level?: string } }>(
  "/api/log",
  async (req) => {
    const limit = req.query.limit
      ? Math.min(2000, Math.max(1, Number(req.query.limit)))
      : 200;
    const minLevel = req.query.level ? Number(req.query.level) : 0;

    // /api/log lê SEMPRE o copybot.log (pino), inclusive no backend "db": o log
    // operacional não é dado de ledger e é escrito pelo logger independente do backend
    // — bot_events só espelha os event_kind do logEvent, um subconjunto do log completo.
    let raw = "";
    try {
      raw = await fs.promises.readFile(config.copybotLog, "utf8");
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      if (e.code !== "ENOENT") throw err;
    }
    const lines = raw.split("\n").filter(Boolean);
    const last = lines.slice(-limit);
    const parsed = last
      .map((l) => {
        try {
          const obj = JSON.parse(l) as Record<string, unknown>;
          return obj;
        } catch {
          return { raw: l, level: 30, time: 0, msg: l } as Record<string, unknown>;
        }
      })
      .filter((e) => {
        const lvl = typeof e.level === "number" ? e.level : 30;
        return lvl >= minLevel;
      })
      .reverse();
    return { entries: parsed };
  },
);

// ---------- Agendamento da varredura de depósitos (no DASHBOARD, não no bot) ----------
// O bot gasta dinheiro real ao subir (Gotcha do CLAUDE.md); depósitos são
// independentes de trade, então a varredura roda no processo longo e seguro do
// painel. Fica DESLIGADA por padrão (DEPOSITS_SCAN_ENABLED=false) — só liga depois
// que o operador validar a classificação de contrapartes via `npm run scan:deposits`
// (dry-run). Quando ligada: disparo best-effort no boot + a cada 24h, fail-open.
const DEPOSITS_SCAN_INTERVAL_MS = 24 * 60 * 60 * 1000;
const DEPOSITS_SCAN_BOOT_DELAY_MS = 15_000;
if (config.deposits.scanEnabled) {
  const runScan = () => {
    scanDeposits(getPool(), { write: true })
      .then((r) =>
        logger.info(r, `scan:deposits (agendado) — ${r.external} externos, ${r.written} gravados`),
      )
      .catch((err) => logger.warn({ err: String(err) }, "scan:deposits (agendado) falhou — seguindo"));
  };
  setTimeout(runScan, DEPOSITS_SCAN_BOOT_DELAY_MS);
  setInterval(runScan, DEPOSITS_SCAN_INTERVAL_MS);
  logger.info({ intervalMs: DEPOSITS_SCAN_INTERVAL_MS }, "varredura de depósitos agendada (24h)");
}

const port = config.dashboardPort;
const host = config.dashboardHost;
if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
  logger.warn(
    { host },
    "dashboard exposto além do loopback e SEM autenticação — os endpoints controlam dinheiro real. Use apenas atrás de reverse proxy com auth/TLS ou túnel SSH.",
  );
}
try {
  await app.listen({ port, host });
  logger.info({ port, host }, "painel The Oracle ouvindo");
  warnIfEnvWorldReadable();
} catch (err) {
  logger.fatal({ err: String(err) }, "painel falhou ao iniciar");
  process.exit(1);
}

function warnIfEnvWorldReadable(): void {
  try {
    const envPath = path.resolve(process.cwd(), ".env");
    const st = fs.statSync(envPath);
    if ((st.mode & 0o077) !== 0) {
      logger.warn(
        { mode: (st.mode & 0o777).toString(8) },
        ".env tem permissões mais frouxas que 600 — rode `chmod 600 .env`",
      );
    }
  } catch {
    // .env ausente é OK (CI/containers usam env real); ignora.
  }
}

function shutdown(signal: string) {
  logger.info({ signal }, "encerrando painel");
  app
    .close()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
