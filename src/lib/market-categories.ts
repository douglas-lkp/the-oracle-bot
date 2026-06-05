import { runBullpen } from "../bullpen/exec.js";
import { eventDetailsSchema } from "../bullpen/schemas.js";

export interface CategoryEntry {
  category: string | null; // rótulo PT canônico, ou null se não-mapeado/falhou
  tags: string[]; // tags cruas, guardadas p/ debug / remapeamento futuro
  fetchedAt: number;
  ok: boolean;
}

// Categorias são estáticas → TTL longo. Erro retenta mais rápido (falha transitória da CLI).
const cache = new Map<string, CategoryEntry>();
const TTL_OK_MS = 24 * 60 * 60 * 1000;
const TTL_ERR_MS = 10 * 60 * 1000;

// Tags de "feed" que nunca são uma categoria real (Quebra/Novo = Breaking/New, etc.).
const EXCLUDE_TAGS = new Set([
  "hide from new",
  "breaking",
  "new",
  "recurring",
  "all",
  "trending",
  "weekly",
  "daily",
]);

// Match por PALAVRA INTEIRA (não substring solta): "esports" não casa a regra
// "sports", "ukraine" não casa "ai". Ainda assim "iran nuclear deal" casa "iran"
// e "crypto prices" casa "crypto". A ordem só importa quando uma tag casa duas
// regras por palavra (raro) — específicos primeiro por garantia.
function matchesTag(tag: string, term: string): boolean {
  if (tag === term) return true;
  if (tag.startsWith(term + " ")) return true;
  if (tag.endsWith(" " + term)) return true;
  return tag.includes(" " + term + " ");
}

const CATEGORY_PRIORITY: Array<[match: string, ptLabel: string]> = [
  ["esports", "Esports"],
  ["soccer", "Desporto"],
  ["sports", "Desporto"],
  ["crypto", "Criptomoedas"],
  ["iran", "Irão"],
  ["geopolitics", "Geopolítica"],
  ["elections", "Política"],
  ["politics", "Política"],
  ["finance", "Finanças"],
  ["economics", "Economia"],
  ["economy", "Economia"],
  ["technology", "Tecnologia"],
  ["tech", "Tecnologia"],
  ["ai", "Tecnologia"],
  ["pop culture", "Cultura"],
  ["culture", "Cultura"],
  ["climate", "Clima"],
  ["weather", "Clima"],
];

/** Escolhe 1 categoria canônica (PT) a partir das tags do evento. null = "Outros". */
export function tagsToCategory(tags: string[] | null | undefined): string | null {
  if (!tags?.length) return null;
  const lc = tags
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t && !EXCLUDE_TAGS.has(t));
  for (const [match, pt] of CATEGORY_PRIORITY) {
    if (lc.some((t) => matchesTag(t, match))) return pt;
  }
  return null;
}

function isFresh(entry: CategoryEntry | undefined): boolean {
  if (!entry) return false;
  const ttl = entry.ok ? TTL_OK_MS : TTL_ERR_MS;
  return Date.now() - entry.fetchedAt < ttl;
}

async function fetchOne(eventSlug: string): Promise<CategoryEntry> {
  try {
    const res = await runBullpen(["polymarket", "event", eventSlug], {
      schema: eventDetailsSchema,
      mutating: false,
      timeoutMs: 15_000,
    });
    const tags = res.tags ?? [];
    return { category: tagsToCategory(tags), tags, fetchedAt: Date.now(), ok: true };
  } catch {
    return { category: null, tags: [], fetchedAt: Date.now(), ok: false };
  }
}

export async function ensureCategories(eventSlugs: string[]): Promise<void> {
  const missing = Array.from(new Set(eventSlugs)).filter((s) => s && !isFresh(cache.get(s)));
  if (!missing.length) return;
  const results = await Promise.all(
    missing.map(async (slug) => [slug, await fetchOne(slug)] as const),
  );
  for (const [slug, entry] of results) cache.set(slug, entry);
}

export function getCachedCategory(eventSlug: string): CategoryEntry | undefined {
  return cache.get(eventSlug);
}
