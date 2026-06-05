-- ============================================================================
-- 0004_seen_prune_index.sql — índice (trader, seen_at) para a poda do `seen`.
--
-- A poda por contagem (reter N mais recentes/trader) ordena por seen_at dentro de cada
-- trader; este índice cobre esse ORDER BY/boundary sem full scan. ÚNICO toque de schema
-- da feature de poda (ver docs/plans/poda-tabelas-log.md §4).
--
-- Idempotência: MySQL NÃO tem `CREATE INDEX IF NOT EXISTS`. O runner (migrate.ts) já
-- pula arquivos aplicados, mas uma migration RASGADA (o DDL commita — commit implícito —
-- e o INSERT em schema_migrations falha) re-rodaria este arquivo, e um `ADD INDEX` cru
-- daria "Duplicate key name". Por isso guardamos com information_schema.STATISTICS: o
-- ADD INDEX só executa se o índice ainda não existir. Reaplicar é no-op.
-- ============================================================================

SET @idx_exists := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE table_schema = DATABASE()
    AND table_name   = 'seen'
    AND index_name   = 'idx_seen_trader_seen_at'
);

SET @ddl := IF(
  @idx_exists = 0,
  'ALTER TABLE seen ADD INDEX idx_seen_trader_seen_at (trader, seen_at)',
  'DO 0'
);

PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
