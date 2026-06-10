import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { runBullpen, BullpenCliError } from "../bullpen/exec.js";
import { positionsResponseSchema } from "../bullpen/schemas.js";
import type { PositionsMap } from "./state.js";
import type { TraderPositionSnapshot } from "./trades.js";

// Piso de tamanho de trade (USD). Duplicado do dashboard (server.ts) de propósito —
// se importássemos de lá, o bot passaria a depender do módulo do dashboard, e
// preferimos manter bot e painel desacoplados. Mantenha sincronizado se mudar lá.
export const MIN_BET_USD = 0.25;

// Snapshot persistido pelo dashboard quando ele chama fetchWalletSummary.
// Quando o dashboard não está rodando, o arquivo envelhece — daí o conceito de
// "stale" e o fail-open no caminho crítico (vide checkAndSizeBuy).
const WALLET_SNAPSHOT_FILE = path.join(config.dataDir, "wallet-snapshot.json");

export interface WalletSnapshot {
  totalValue: number;
  updatedAt: number;
}

export async function loadWalletSnapshot(): Promise<WalletSnapshot | null> {
  try {
    const raw = await fs.readFile(WALLET_SNAPSHOT_FILE, "utf8");
    const obj = JSON.parse(raw) as Partial<WalletSnapshot> & {
      totalValue?: number | null;
    };
    if (typeof obj.totalValue !== "number" || typeof obj.updatedAt !== "number") {
      return null;
    }
    return { totalValue: obj.totalValue, updatedAt: obj.updatedAt };
  } catch {
    return null;
  }
}

/**
 * Recalcula a banca DIRETO da Bullpen (`polymarket positions` → summary.total_value)
 * e regrava o wallet-snapshot.json. O dashboard normalmente mantém esse arquivo fresco;
 * quando o bot roda HEADLESS (sem o dashboard), o arquivo envelhece e os caps do balancer
 * que o usuário ligou cairiam em fail-open silencioso — esta função fecha esse buraco.
 * Escreve apenas {totalValue, updatedAt} (o único shape que loadWalletSnapshot lê).
 * Retorna o snapshot fresco, ou null se a leitura da Bullpen falhar (caller mantém o
 * fail-open conservador deste tick).
 */
export async function refreshWalletSnapshot(): Promise<WalletSnapshot | null> {
  let totalValue: number;
  try {
    const res = await runBullpen(["polymarket", "positions"], {
      schema: positionsResponseSchema,
      mutating: false,
      timeoutMs: 30_000,
    });
    const tv = res.summary?.total_value;
    if (typeof tv !== "number" || !Number.isFinite(tv)) return null;
    totalValue = tv;
  } catch (err) {
    const detail = err instanceof BullpenCliError ? err.stderr || err.message : String(err);
    logger.warn({ err: detail }, "balancer: falha ao auto-refrescar snapshot da carteira");
    return null;
  }
  const snapshot: WalletSnapshot = { totalValue, updatedAt: Date.now() };
  try {
    await fs.writeFile(WALLET_SNAPSHOT_FILE, JSON.stringify(snapshot), "utf8");
  } catch (err) {
    // Não persistiu, mas o valor fresco ainda serve para ESTE tick — devolve mesmo assim.
    logger.warn({ err: String(err) }, "balancer: falha ao gravar wallet-snapshot.json (seguindo)");
  }
  return snapshot;
}

export interface Exposures {
  byMarket: Map<string, number>; // key: `${slug}::${outcome}`
  byTrader: Map<string, number>; // key: trader (lowercase)
  global: number;
}

function marketKey(slug: string, outcome: string): string {
  return `${slug}::${outcome}`;
}

// Notional pago por posição = botShares × avgEntryPrice. Usamos só botShares
// (não traderShares) — entries de bootstrap (botShares = 0) somam zero, o que
// é o correto: o bot não pagou nada por elas.
export function aggregateExposures(positions: PositionsMap): Exposures {
  const byMarket = new Map<string, number>();
  const byTrader = new Map<string, number>();
  let global = 0;
  for (const [key, rec] of Object.entries(positions)) {
    if (rec.botShares <= 0 || rec.avgEntryPrice <= 0) continue;
    const notional = rec.botShares * rec.avgEntryPrice;
    const parts = key.split("::");
    if (parts.length < 3) continue;
    const trader = parts[0]!;
    const slug = parts[1]!;
    const outcome = parts.slice(2).join("::");
    const mk = marketKey(slug, outcome);
    byMarket.set(mk, (byMarket.get(mk) ?? 0) + notional);
    byTrader.set(trader, (byTrader.get(trader) ?? 0) + notional);
    global += notional;
  }
  return { byMarket, byTrader, global };
}

export interface BalancerCaps {
  bankrollUsd: number;
  capMarketPct: number; // ex.: 5 → 5%
  capTraderPct: number;
  capGlobalPct: number;
}

export type BuyDecision =
  | { kind: "execute"; sizeUsd: number; reason: "full" | "scaled" }
  | { kind: "skip"; reason: string };

function snapToStep(value: number, step: number): number {
  return Math.floor(value / step) * step;
}

// Camada 2 — target allocation por portfolio do trader.
// Map: marketKey ("slug::outcome") → teto USD para BUYs neste mercado, derivado
// do peso da posição no portfolio do trader. Camada 1 já cap por mercado, trader
// e global; este Map estreita ainda mais o headroom por mercado para refletir
// "o trader está X% em Y" em vez de simplesmente "trader gosta de Y".
export type TraderTargets = Map<string, number>;

// Calcula targets por mercado para um trader a partir de seu portfolio atual.
// Fórmula (do plano):
//   w_ij  = (shares × current_price) / notionalTotal
//   E*_ij = min(w_ij × γ × B, β × B)
// onde γ = capTraderPct, β = capMarketPct, B = bankroll.
//
// Posições sem current_price (campo opcional no schema do bullpen) entram no
// total como 0 — sem como pesar, não contribuem para o portfolio. Trader com
// portfolio vazio (ou sem nenhum current_price) → map vazio: caller decide se
// trata como "sem target" (não restringe) ou bloqueia. Aqui devolvemos vazio.
export function computeTraderTargets(
  positions: TraderPositionSnapshot[],
  bankrollUsd: number,
  capMarketPct: number,
  capTraderPct: number,
): TraderTargets {
  const targets: TraderTargets = new Map();
  if (bankrollUsd <= 0 || positions.length === 0) return targets;

  type Row = { mk: string; notional: number };
  const rows: Row[] = [];
  let total = 0;
  for (const p of positions) {
    if (typeof p.currentPrice !== "number" || !Number.isFinite(p.currentPrice)) continue;
    if (p.shares <= 0 || p.currentPrice <= 0) continue;
    const notional = p.shares * p.currentPrice;
    if (!Number.isFinite(notional) || notional <= 0) continue;
    rows.push({ mk: marketKey(p.slug, p.outcome), notional });
    total += notional;
  }
  if (total <= 0) return targets;

  const traderLim = (capTraderPct / 100) * bankrollUsd;
  const marketLim = (capMarketPct / 100) * bankrollUsd;
  for (const r of rows) {
    const weight = r.notional / total;
    const target = Math.min(weight * traderLim, marketLim);
    // Mercados duplicados (mesmo slug+outcome em entradas separadas) ficam com a soma.
    targets.set(r.mk, (targets.get(r.mk) ?? 0) + target);
  }
  return targets;
}

// Decide se uma BUY para (trader, slug, outcome) deve executar com tamanho c,
// escalar para baixo até MIN_BET_USD, ou ser pulada. Função pura — não chama
// rede, não faz I/O. O caller (loop.ts) recalcula exposures a cada BUY pra
// pegar o efeito acumulado do tick.
//
// targetForMarket: se passado (camada 2 on + portfolio do trader carregado),
// estreita o headroom por mercado para min(limMarket, target) - exposureMarket.
// Sem ele, o comportamento é idêntico à camada 1 sozinha.
export function checkAndSizeBuy(args: {
  desiredUsd: number;
  trader: string;
  slug: string;
  outcome: string;
  exposures: Exposures;
  caps: BalancerCaps;
  targetForMarket?: number | null;
}): BuyDecision {
  const { desiredUsd, trader, slug, outcome, exposures, caps, targetForMarket } = args;
  const traderKey = trader.toLowerCase();
  const mk = marketKey(slug, outcome);

  const exposureMarket = exposures.byMarket.get(mk) ?? 0;
  const exposureTrader = exposures.byTrader.get(traderKey) ?? 0;
  const exposureGlobal = exposures.global;

  const limMarket = (caps.capMarketPct / 100) * caps.bankrollUsd;
  const limTrader = (caps.capTraderPct / 100) * caps.bankrollUsd;
  const limGlobal = (caps.capGlobalPct / 100) * caps.bankrollUsd;

  // Camada 2: teto adicional por mercado. Aplica como min com limMarket — se o
  // target for menor, vence; se for maior (ou ausente), o limMarket original prevalece.
  const effectiveLimMarket =
    typeof targetForMarket === "number" && Number.isFinite(targetForMarket) && targetForMarket >= 0
      ? Math.min(limMarket, targetForMarket)
      : limMarket;

  const headroomMarket = Math.max(0, effectiveLimMarket - exposureMarket);
  const headroomTrader = Math.max(0, limTrader - exposureTrader);
  const headroomGlobal = Math.max(0, limGlobal - exposureGlobal);

  const allowed = Math.min(desiredUsd, headroomMarket, headroomTrader, headroomGlobal);

  if (allowed >= desiredUsd) {
    return { kind: "execute", sizeUsd: desiredUsd, reason: "full" };
  }
  if (allowed >= MIN_BET_USD) {
    const sized = snapToStep(allowed, MIN_BET_USD);
    if (sized >= MIN_BET_USD) {
      return { kind: "execute", sizeUsd: sized, reason: "scaled" };
    }
  }

  // Monta razão indicando qual(is) cap(s) zeraram o headroom — útil pra log.
  const hits: string[] = [];
  if (headroomMarket < MIN_BET_USD) hits.push("market");
  if (headroomTrader < MIN_BET_USD) hits.push("trader");
  if (headroomGlobal < MIN_BET_USD) hits.push("global");
  const reason = hits.length
    ? `cap atingido: ${hits.join("+")}`
    : `headroom < piso (${MIN_BET_USD})`;
  return { kind: "skip", reason };
}
