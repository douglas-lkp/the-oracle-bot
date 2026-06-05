/**
 * Regra "Mercados Imediatos" (opt-in, ortogonal ao modo balanceado) — funções PURAS.
 *
 * Reserva X% da banca para BUYs em mercados de vencimento curto (≤ TTL) e impede o
 * track normal de invadir essa reserva. A reserva fica ativa enquanto um stalkeado
 * opera em mercado curto; após Y horas idle, é liberada e o normal volta a 100% do
 * free cash. Sem rede, sem I/O, sem relógio interno (nowMs injetado) → testável.
 *
 * O caller (loop.ts) classifica cada BUY, agrega a exposição por bucket e chama
 * checkAndSizeBuy a cada BUY (positions muta dentro do tick). A decisão aqui é o
 * tamanho-BASE; quando o balanceador também está ON, ele aplica seus caps por cima.
 */
import type { PositionsMap } from "./state.js";

export type MarketClass = "immediate" | "normal" | "unknown";

export interface ImmediateConfig {
  enabled: boolean;
  pctFreeCash: number; // 0-100
  ttlMin: number; // 5, 30, 60, 120, 240
  idleHours: number;
}

export interface ImmediateDecision {
  track: "immediate" | "normal" | "skip";
  sizeUsd: number;
  reason: string;
}

export interface BucketExposure {
  immediateUsd: number;
  normalUsd: number;
  unknownUsd: number;
}

const MIN_PER_HOUR_MS = 60 * 60 * 1000;

/**
 * Classifica um mercado por seu endDate. "immediate" = vence em ≤ ttlMin minutos
 * (inclui o passado, degenerado — o filtro de idade do loop já barra trades velhos).
 * endDate ausente/inválido → "unknown" (caller trata como fail-open conservador).
 * `slug` entra na assinatura por simetria/log; a decisão usa só o endDate.
 */
export function classifyMarket(
  slug: string,
  endDateIso: string | null,
  nowMs: number,
  ttlMin: number,
): MarketClass {
  void slug;
  if (!endDateIso) return "unknown";
  const endMs = new Date(endDateIso).getTime();
  if (Number.isNaN(endMs)) return "unknown";
  return endMs - nowMs <= ttlMin * 60_000 ? "immediate" : "normal";
}

/**
 * A reserva está ativa se houve um sinal imediato há menos de idleHours. null (nunca
 * houve sinal) ou sinal antigo → false (fail-open: reserva liberada, normal usa 100%).
 */
export function computeReserveActive(
  lastSignalMs: number | null,
  nowMs: number,
  idleHours: number,
): boolean {
  return lastSignalMs !== null && nowMs - lastSignalMs < idleHours * MIN_PER_HOUR_MS;
}

/**
 * Soma a exposição (notional = botShares × avgEntryPrice, igual ao balanceador) das
 * posições abertas, separando por bucket de duração. `getEndDateIso(slug)` injeta o
 * cache de datas (getCachedMarketDate) — mantém a função pura/testável. Slug sem data
 * cacheada → bucket "unknown".
 */
export function aggregateExposureByBucket(
  positions: PositionsMap,
  getEndDateIso: (slug: string) => string | null,
  nowMs: number,
  ttlMin: number,
): BucketExposure {
  let immediateUsd = 0;
  let normalUsd = 0;
  let unknownUsd = 0;
  for (const [key, rec] of Object.entries(positions)) {
    if (rec.botShares <= 0 || rec.avgEntryPrice <= 0) continue;
    const notional = rec.botShares * rec.avgEntryPrice;
    const parts = key.split("::"); // trader::slug::outcome
    if (parts.length < 3) continue;
    const slug = parts[1]!;
    const cls = classifyMarket(slug, getEndDateIso(slug), nowMs, ttlMin);
    if (cls === "immediate") immediateUsd += notional;
    else if (cls === "normal") normalUsd += notional;
    else unknownUsd += notional;
  }
  return { immediateUsd, normalUsd, unknownUsd };
}

/**
 * Decide o track e o tamanho-base de um BUY sob a regra de imediatos. É um GATE
 * (executa-no-tamanho-pedido ou pula), não um redimensionador: sizeUsd devolvido é
 * sempre desiredUsd quando executa. Pulos por cap/free-cash não escalam para baixo —
 * o balanceador (se ON) é quem escala depois.
 *
 *  - regra OFF        → passthrough (track normal, tamanho cheio).
 *  - marketClass=unknown (endDate indisponível) → passthrough (fail-open).
 *  - marketClass=immediate → executa se a exposição imediata + o pedido couberem no
 *    cap (banca × pct); senão pula.
 *  - marketClass=normal   → executa se o pedido couber no free cash do track normal:
 *    com reserva ATIVA, free = banca×(1−pct) − exposição_normal; liberada, free =
 *    banca − exposição_normal.
 */
export function checkAndSizeBuy(args: {
  cfg: ImmediateConfig;
  bankrollUsd: number;
  immediateExposureUsd: number;
  normalExposureUsd: number;
  desiredUsd: number;
  marketClass: MarketClass;
  reserveActive: boolean;
}): ImmediateDecision {
  const {
    cfg,
    bankrollUsd,
    immediateExposureUsd,
    normalExposureUsd,
    desiredUsd,
    marketClass,
    reserveActive,
  } = args;

  if (!cfg.enabled) {
    return { track: "normal", sizeUsd: desiredUsd, reason: "regra desligada" };
  }
  if (marketClass === "unknown") {
    return { track: "normal", sizeUsd: desiredUsd, reason: "endDate indisponível (fail-open)" };
  }

  const pct = cfg.pctFreeCash / 100;

  if (marketClass === "immediate") {
    const cap = bankrollUsd * pct;
    if (immediateExposureUsd + desiredUsd > cap) {
      return { track: "skip", sizeUsd: 0, reason: `reserva imediata cheia (cap $${cap.toFixed(2)})` };
    }
    return { track: "immediate", sizeUsd: desiredUsd, reason: "dentro da reserva imediata" };
  }

  // normal
  const available = reserveActive
    ? bankrollUsd - bankrollUsd * pct - normalExposureUsd
    : bankrollUsd - normalExposureUsd;
  if (desiredUsd > available) {
    return {
      track: "skip",
      sizeUsd: 0,
      reason: reserveActive
        ? `reserva ativa: sem saldo livre p/ compra normal (disp. $${available.toFixed(2)})`
        : `saldo livre esgotado (disp. $${available.toFixed(2)})`,
    };
  }
  return {
    track: "normal",
    sizeUsd: desiredUsd,
    reason: reserveActive ? "compra normal (reserva ativa)" : "compra normal (reserva liberada)",
  };
}
