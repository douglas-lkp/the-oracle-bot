import { runBullpen } from "../bullpen/exec.js";
import { marketDetailsSchema, type MarketDetails } from "../bullpen/schemas.js";

/**
 * Escolhe o melhor vencimento do payload do market. PREFERE `endDate` a `endDateIso`
 * porque `endDate` carrega a HORA (ex.: "2026-06-06T20:45:00Z"), enquanto `endDateIso`
 * às vezes vem só com o dia (ex.: "2026-06-06") — que ao parsear vira meia-noite UTC e
 * faz mercados que vencem "hoje à noite" parecerem já vencidos o dia inteiro (bug da
 * classificação imediata). Função pura p/ travar essa seleção em teste.
 */
export function pickEndDate(res: Pick<MarketDetails, "endDate" | "endDateIso">): string | null {
  return res.endDate ?? res.endDateIso ?? null;
}

export interface MarketDateEntry {
  // Apesar do nome, passou a guardar o timestamp COM hora quando disponível (via
  // pickEndDate, que prefere `endDate`). Mantido como `endDateIso` p/ não espalhar o
  // diff entre os consumidores; todos parseiam com new Date/Date.parse e só ganham
  // precisão. NÃO renomear.
  endDateIso: string | null;
  // Slug do evento ao qual o mercado pertence (events[0].slug). Capturado da MESMA
  // chamada `market <slug>` — sem custo extra. É a chave p/ buscar a categoria
  // (ver market-categories.ts), já que o market não traz tags.
  eventSlug: string | null;
  fetchedAt: number;
  ok: boolean;
}

const cache = new Map<string, MarketDateEntry>();
const TTL_OK_MS = 6 * 60 * 60 * 1000;
const TTL_ERR_MS = 5 * 60 * 1000;

function isFresh(entry: MarketDateEntry | undefined): boolean {
  if (!entry) return false;
  const ttl = entry.ok ? TTL_OK_MS : TTL_ERR_MS;
  return Date.now() - entry.fetchedAt < ttl;
}

async function fetchOne(slug: string): Promise<MarketDateEntry> {
  try {
    const res = await runBullpen(["polymarket", "market", slug], {
      schema: marketDetailsSchema,
      mutating: false,
      timeoutMs: 15_000,
    });
    return {
      endDateIso: pickEndDate(res),
      eventSlug: res.events?.find((e) => e?.slug)?.slug ?? null,
      fetchedAt: Date.now(),
      ok: true,
    };
  } catch {
    return { endDateIso: null, eventSlug: null, fetchedAt: Date.now(), ok: false };
  }
}

export async function ensureMarketEndDates(slugs: string[]): Promise<void> {
  const missing = Array.from(new Set(slugs)).filter((s) => !isFresh(cache.get(s)));
  if (!missing.length) return;
  const results = await Promise.all(
    missing.map(async (slug) => [slug, await fetchOne(slug)] as const),
  );
  for (const [slug, entry] of results) cache.set(slug, entry);
}

export function getCachedMarketDate(slug: string): MarketDateEntry | undefined {
  return cache.get(slug);
}

export function getCachedEventSlug(slug: string): string | null {
  return cache.get(slug)?.eventSlug ?? null;
}
