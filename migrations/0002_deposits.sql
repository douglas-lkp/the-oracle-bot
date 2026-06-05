-- ============================================================================
-- 0002_deposits.sql — depósitos externos (aporte) + cursor de varredura on-chain
--
-- Motivação: o extrato (5ª aba do painel) precisa das ENTRADAS de capital (aporte)
-- como linhas de crédito. Hoje o aporte é só a constante BACKFILL_APORTE_USD no
-- backfill — não há tabela. Esta migration cria a infra mínima:
--
--   * deposits          — uma linha por transferência on-chain de aporte. Chaveada
--                         pela identidade natural (tx_hash, log_index): idempotente
--                         por construção (re-rodar a varredura nunca duplica).
--   * deposits_scan_state — cursor de 1 linha (last_scanned_block) p/ a varredura só
--                         olhar pra frente.
--
-- Princípios herdados de 0001_init.sql: InnoDB + utf8mb4, DECIMAL p/ dinheiro,
-- DATETIME(6) UTC, idempotência via CREATE TABLE IF NOT EXISTS + INSERT IGNORE.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- deposits — entradas de capital (aporte). `source`:
--   'seed'  = semeado pelo backfill do usuário (db:backfill).
--   'chain' = capturado pela varredura on-chain (deposits-scan.ts).
-- PK natural (tx_hash, log_index): uma transferência on-chain nunca duplica.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS deposits (
  tx_hash      VARCHAR(66)  NOT NULL,
  log_index    INT          NOT NULL DEFAULT 0,
  block_number BIGINT       NULL,
  ts           DATETIME(6)  NOT NULL,
  token        VARCHAR(16)  NOT NULL,          -- USDC.e / pUSD
  amount_usd   DECIMAL(20,6) NOT NULL,
  wallet       VARCHAR(64)  NOT NULL,
  source       VARCHAR(16)  NOT NULL,          -- 'seed' | 'chain'
  created_at   DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (tx_hash, log_index),
  KEY idx_deposits_ts (ts)                     -- listDeposits ORDER BY ts (extrato)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- deposits_scan_state — cursor da varredura (1 linha fixa, id=1).
-- last_scanned_block: maior bloco já varrido. A varredura retoma de
-- last_scanned_block+1. Ausente → o scanner usa o piso DEPOSITS_START_BLOCK.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS deposits_scan_state (
  id                 TINYINT UNSIGNED NOT NULL DEFAULT 1,
  last_scanned_block BIGINT           NOT NULL,
  updated_at         DATETIME(6)      NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- A tabela `deposits` nasce VAZIA. O aporte (depósitos on-chain) é populado pelo
-- backfill do próprio usuário (`npm run db:backfill`, que lê a carteira dele via
-- BACKFILL_WALLET) ou pela varredura `npm run scan:deposits`. Seeds de depósitos
-- de uma conta específica NÃO vão versionados — ver seção A/C de
-- docs/plans/release-publica-onboarding-migracao.md.
-- ---------------------------------------------------------------------------
