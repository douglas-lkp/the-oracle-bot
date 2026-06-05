-- ============================================================================
-- 0001_init.sql — schema inicial do the-oracle-bot (migração arquivos → MySQL 8.0)
--
-- Princípios:
--   * InnoDB + utf8mb4 em TODAS as tabelas.
--   * DECIMAL para dinheiro/preço/quantidade — NUNCA FLOAT/DOUBLE.
--   * Timestamps em UTC com DATETIME(6) (a DAL grava ISO→'YYYY-MM-DD HH:MM:SS.ffffff').
--   * Idempotência: chave natural/externa única em `operations.id`.
--   * Histórico append-only: `bot_events` e `pnl_snapshots` (trilha de auditoria).
--   * FKs íntegras: `operations.slug` e `positions.slug` → `markets.slug`. A DAL faz
--     upsert de um stub de market na MESMA transação antes de gravar a operação/posição
--     (cobre o fallback `conditionId` do redeemer e as posições `unattributed` da
--     reconciliação), então a integridade nunca bloqueia o caminho de dinheiro.
--
-- Escalas DECIMAL (preços da Bullpen CLI vêm com 4 casas decimais):
--   * preço          DECIMAL(12,6)  — fonte tem 4 casas; +2 de folga p/ médias ponderadas
--   * USD            DECIMAL(20,6)  — alinhado às 6 casas nativas do USDC
--   * shares         DECIMAL(30,8)  — frações de shares com folga
--
-- Idempotente por design: CREATE TABLE IF NOT EXISTS — re-rodar a migração é no-op.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- markets — dimensão de instrumentos (slug é a chave de tudo no domínio).
-- Enriquecimento (end_date_iso/event_slug/category) é best-effort; pode chegar
-- depois via cache. Linhas-stub (só slug) são criadas pela DAL p/ satisfazer as FKs.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS markets (
  slug          VARCHAR(255) NOT NULL,
  condition_id  VARCHAR(80)  NULL,
  title         VARCHAR(512) NULL,
  end_date_iso  DATETIME(6)  NULL,
  event_slug    VARCHAR(255) NULL,
  category      VARCHAR(128) NULL,
  created_at    DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at    DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  PRIMARY KEY (slug),
  KEY idx_markets_condition (condition_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- operations — ledger de operações (ENTRADAS + SAÍDAS), fonte de verdade do P&L.
-- `side` inclui 'expired'/'loss' (REGRA 1 — simetria obrigatória de registro:
-- toda entrada de capital tem uma saída correspondente, vencendo OU perdendo).
-- NÃO é estritamente append-only: um retry refina a MESMA op (idempotência via PK,
-- ex.: 'unknown' → 'filled' confirmado). A trilha imutável de auditoria é `bot_events`.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS operations (
  id               VARCHAR(160) NOT NULL,          -- id externo/natural = âncora de idempotência
  ts               DATETIME(6)  NOT NULL,          -- instante de abertura/evento (UTC)
  closed_at        DATETIME(6)  NULL,              -- preenchido em saídas (sell/redeem/expired/loss)
  trader           VARCHAR(64)  NULL,              -- wallet em lowercase (NULL em redeem)
  slug             VARCHAR(255) NOT NULL,          -- → markets.slug
  title            VARCHAR(512) NULL,
  outcome          VARCHAR(128) NOT NULL,
  side             ENUM('buy','sell','redeem','expired','loss') NOT NULL,
  status           ENUM('filled','partial','unknown','failed','redeem') NOT NULL,
  shares_requested DECIMAL(30,8) NOT NULL DEFAULT 0,
  shares_filled    DECIMAL(30,8) NOT NULL DEFAULT 0,
  fill_price_avg   DECIMAL(12,6) NOT NULL DEFAULT 0,
  notional_usd     DECIMAL(20,6) NOT NULL DEFAULT 0,
  pnl_realized_usd DECIMAL(20,6) NULL,             -- presente nas saídas; NULL em buy aberta
  error            VARCHAR(512) NULL,
  condition_id     VARCHAR(80)  NULL,
  source_trade_id  VARCHAR(120) NULL,              -- linka parcial→fill; dedup de "trades copiados"
  created_at       DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  KEY idx_ops_ts (ts),                             -- /api/trades ORDER BY ts DESC
  KEY idx_ops_status (status),                     -- /api/stats counts + filtro status IN
  KEY idx_ops_side_status (side, status),          -- buysFilled / closedTrades / notional
  KEY idx_ops_trader_source (trader, source_trade_id), -- computeStatsByTrader (group + dedup)
  KEY idx_ops_condition (condition_id),            -- redeem/reconcile + detecção de perda silenciosa
  KEY idx_ops_slug (slug),                         -- também usado pela FK abaixo
  CONSTRAINT fk_ops_market FOREIGN KEY (slug)
    REFERENCES markets (slug) ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- positions — estado corrente (PositionKey = trader::slug::outcome, decomposto).
-- Convenção preservada da reconcile.ts: linhas "unattributed" usam trader='unattributed'
-- e slug=conditionId (a DAL cria o stub de market correspondente).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS positions (
  trader               VARCHAR(64)  NOT NULL,      -- lowercase, ou 'unattributed'
  slug                 VARCHAR(255) NOT NULL,      -- → markets.slug (ou conditionId p/ unattributed)
  outcome              VARCHAR(128) NOT NULL,
  trader_shares        DECIMAL(30,8) NOT NULL DEFAULT 0,
  bot_shares           DECIMAL(30,8) NOT NULL DEFAULT 0,
  avg_entry_price      DECIMAL(12,6) NOT NULL DEFAULT 0,
  first_seen_at        DATETIME(6)  NOT NULL,
  last_updated_at      DATETIME(6)  NOT NULL,
  closed_reconciled_at DATETIME(6)  NULL,          -- marker: sumiu on-chain (redeem/liquidação externa)
  PRIMARY KEY (trader, slug, outcome),             -- = PositionKey (também serve /api/leaders group-by-trader: trader é prefixo)
  KEY idx_pos_slug (slug),                         -- usado pela FK abaixo
  -- Nota: group-by-trader (/api/leaders) já é coberto pelo prefixo do PK; o filtro
  -- bot_shares>0 é baixa seletividade numa tabela pequena e de escrita quente (rewrite
  -- por ciclo) → full scan é barato, índice próprio não compensa. Adicionar
  -- (trader, bot_shares) só se /api/leaders virar gargalo.
  CONSTRAINT fk_pos_market FOREIGN KEY (slug)
    REFERENCES markets (slug) ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- pnl_snapshots — série temporal de P&L realizado (APPEND-ONLY, 1 linha/ciclo).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pnl_snapshots (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  ts           DATETIME(6)  NOT NULL,
  realized_pnl DECIMAL(20,6) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_pnl_ts (ts)                              -- /api/pnl-history WHERE ts >= ?
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- bot_events — trilha de auditoria/log do bot (APPEND-ONLY, imutável).
-- `event_kind` indexado substitui o regex do /api/activity. `context` em JSON
-- (já redigido na borda do logger — segredos nunca chegam aqui).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bot_events (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  ts          DATETIME(6)  NOT NULL,
  level       SMALLINT     NOT NULL,               -- nível numérico do pino (30=info, 40=warn…)
  event_kind  VARCHAR(48)  NULL,                   -- classificador da atividade (NULL p/ log puro)
  msg         VARCHAR(1024) NOT NULL,
  context     JSON         NULL,
  PRIMARY KEY (id),
  KEY idx_events_ts (ts),
  KEY idx_events_level_ts (level, ts),             -- /api/log tail filtrado por nível
  KEY idx_events_kind_ts (event_kind, ts)          -- /api/activity por kind, mais novos primeiro
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- seen — IDs de source-trade já processados por trader (substitui seen.json).
-- 1 linha por (trader, trade_id); o cap de 500/trader do arquivo deixa de existir.
-- Collation _bin: trade_id é token opaco case-sensitive.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS seen (
  trader   VARCHAR(64)  NOT NULL,
  trade_id VARCHAR(120) NOT NULL,
  seen_at  DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (trader, trade_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- ---------------------------------------------------------------------------
-- redeem_skip — cooldown de condições que falharam o resgate (substitui redeem-skip.json).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS redeem_skip (
  condition_id    VARCHAR(80)  NOT NULL,
  failures        INT          NOT NULL DEFAULT 0,
  first_failed_at DATETIME(6)  NOT NULL,
  last_tried_at   DATETIME(6)  NOT NULL,
  last_error      VARCHAR(512) NULL,
  PRIMARY KEY (condition_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
