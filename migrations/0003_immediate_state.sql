-- ============================================================================
-- 0003_immediate_state.sql — estado de runtime da regra "Mercados Imediatos".
--
-- A regra reserva X% da banca para BUYs em mercados de vencimento curto e libera a
-- reserva após Y horas sem sinal de stalkeado. O ÚNICO estado persistente é o
-- timestamp do último sinal imediato (last_signal_ms) — DERIVADO, não-dinheiro —
-- guardado só para a reserva não "reativar do zero" a cada restart. A reserva
-- ativa/libera é recomputada em runtime a partir desse timestamp.
--
-- Modelo: deposits_scan_state (0002) — tabela de 1 linha fixa (id=1). Princípios
-- herdados de 0001/0002: InnoDB + utf8mb4, DATETIME(6) UTC, idempotência via
-- CREATE TABLE IF NOT EXISTS. Reaplicar é no-op.
-- ============================================================================

CREATE TABLE IF NOT EXISTS immediate_state (
  id             TINYINT UNSIGNED NOT NULL DEFAULT 1,
  last_signal_ms BIGINT           NULL,  -- epoch ms do último BUY classificado como imediato; NULL = nunca houve sinal
  updated_at     DATETIME(6)      NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
