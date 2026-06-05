/**
 * Teste puro do piso money-safe da poda do `seen` — sem DB, sem rede, determinístico.
 * Prova o invariante que protege dinheiro: a retenção do `seen` NUNCA cai abaixo da janela
 * de fetchTraderTrades (25). Reter menos faria um trade ainda na janela cair do `seen` →
 * re-cópia → trade duplicado. A poda em si (SQL por-trader) é exercida no teste de
 * integração atrás de DB_TEST_URL.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { safeSeenKeep, SEEN_MIN_RETENTION } from "./seen-repo.js";

test("SEEN_MIN_RETENTION cobre a janela de fetchTraderTrades (25)", () => {
  assert.ok(SEEN_MIN_RETENTION >= 25, "piso deve cobrir a janela de fetch (25)");
});

test("safeSeenKeep: valores >= piso passam intactos (com floor)", () => {
  assert.equal(safeSeenKeep(500), 500);
  assert.equal(safeSeenKeep(SEEN_MIN_RETENTION), SEEN_MIN_RETENTION);
  assert.equal(safeSeenKeep(500.9), 500); // inteiro
});

test("safeSeenKeep: valores abaixo do piso são clampados (money-safe)", () => {
  assert.equal(safeSeenKeep(10), SEEN_MIN_RETENTION);
  assert.equal(safeSeenKeep(0), SEEN_MIN_RETENTION);
  assert.equal(safeSeenKeep(-5), SEEN_MIN_RETENTION);
});
