/**
 * markets — dimensão de instrumentos. As FKs `operations.slug`/`positions.slug`
 * referenciam `markets.slug`, então a DAL faz upsert de um stub (só o slug, +
 * enriquecimento best-effort) na MESMA transação ANTES de gravar a operação/posição.
 * Assim a integridade nunca bloqueia o caminho de dinheiro (carry-forward Fase 1).
 */
import type { Sql } from "./pool.js";

export interface MarketStub {
  title?: string | null;
  conditionId?: string | null;
}

/**
 * Garante que `slug` existe em `markets`. Idempotente. O enriquecimento
 * (title/conditionId) só preenche colunas ainda nulas (COALESCE) — nunca
 * sobrescreve dados de mercado já cadastrados com um stub posterior.
 */
export async function ensureMarketStub(
  sql: Sql,
  slug: string,
  stub: MarketStub = {},
): Promise<void> {
  await ensureMarketStubsBatch(sql, [{ slug, ...stub }]);
}

/**
 * Versão em lote de `ensureMarketStub`: um único INSERT multi-row (evita 1 round-trip
 * por slug no backfill sobre túnel). Dedupe local por slug com merge best-effort
 * (primeiro `title`/`conditionId` não-nulo vence) — espelha o COALESCE do upsert, então
 * o resultado no DB é idêntico ao loop sequencial chamando `ensureMarketStub`.
 */
export async function ensureMarketStubsBatch(
  sql: Sql,
  stubs: Array<{ slug: string } & MarketStub>,
): Promise<void> {
  if (stubs.length === 0) return;
  const bySlug = new Map<string, MarketStub>();
  for (const s of stubs) {
    const cur = bySlug.get(s.slug);
    bySlug.set(s.slug, {
      title: cur?.title ?? s.title ?? null,
      conditionId: cur?.conditionId ?? s.conditionId ?? null,
    });
  }
  const entries = [...bySlug.entries()];
  const placeholders = entries.map(() => "(?, ?, ?)").join(", ");
  const params: unknown[] = [];
  for (const [slug, stub] of entries) {
    params.push(slug, stub.title ?? null, stub.conditionId ?? null);
  }
  await sql.query(
    `INSERT INTO markets (slug, title, condition_id)
     VALUES ${placeholders}
     ON DUPLICATE KEY UPDATE
       title = COALESCE(VALUES(title), title),
       condition_id = COALESCE(VALUES(condition_id), condition_id)`,
    params,
  );
}
