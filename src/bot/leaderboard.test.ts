/**
 * Testes puros do filtro de qualidade da seleção e do extrator de Sharpe — sem DB/rede.
 * Cobrem a filosofia fail-open (sinal ausente NUNCA exclui) e cada critério barato.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  passesQualityFilter,
  findNumberByKey,
  type QualityFilterConfig,
  type TopTrader,
} from "./leaderboard.js";

const base: TopTrader = {
  wallet: "0xAbC",
  displayName: null,
  rank: 1,
  pnl7d: 100,
  volume7d: 1000,
  source: "data-leaderboard",
};

const cfg = (over: Partial<QualityFilterConfig> = {}): QualityFilterConfig => ({
  excludeBot: true,
  excludeFarmer: true,
  tierDenylist: ["bot", "not_recommended"],
  riskDenylist: [],
  minCopyabilityScore: 0,
  minProfitFactor: 0,
  ...over,
});

// ---------- passesQualityFilter ----------

test("aprova trader sem sinais (fail-open: undefined nunca exclui)", () => {
  assert.equal(passesQualityFilter(base, cfg()), true);
});

test("exclui is_bot=true quando excludeBot", () => {
  assert.equal(passesQualityFilter({ ...base, isBot: true }, cfg()), false);
  assert.equal(passesQualityFilter({ ...base, isBot: true }, cfg({ excludeBot: false })), true);
});

test("exclui is_farmer=true quando excludeFarmer", () => {
  assert.equal(passesQualityFilter({ ...base, isFarmer: true }, cfg()), false);
});

test("exclui copyability_tier na denylist (case-insensitive)", () => {
  assert.equal(passesQualityFilter({ ...base, copyabilityTier: "BOT" }, cfg()), false);
  assert.equal(passesQualityFilter({ ...base, copyabilityTier: "recommended" }, cfg()), true);
});

test("exclui risk_tier na denylist quando configurada", () => {
  const c = cfg({ riskDenylist: ["degen"] });
  assert.equal(passesQualityFilter({ ...base, riskTier: "degen" }, c), false);
  assert.equal(passesQualityFilter({ ...base, riskTier: "low" }, c), true);
  // sem denylist de risco → não avalia
  assert.equal(passesQualityFilter({ ...base, riskTier: "degen" }, cfg()), true);
});

test("minCopyabilityScore: exclui só quando presente E abaixo; ausente é fail-open", () => {
  const c = cfg({ minCopyabilityScore: 5 });
  assert.equal(passesQualityFilter({ ...base, copyabilityScore: 2 }, c), false);
  assert.equal(passesQualityFilter({ ...base, copyabilityScore: 9 }, c), true);
  assert.equal(passesQualityFilter({ ...base }, c), true); // ausente → mantém
});

test("minProfitFactor: corta PF<1 quando presente; ausente é fail-open", () => {
  const c = cfg({ minProfitFactor: 1 });
  assert.equal(passesQualityFilter({ ...base, profitFactor: 0.1 }, c), false);
  assert.equal(passesQualityFilter({ ...base, profitFactor: 1.2 }, c), true);
  assert.equal(passesQualityFilter({ ...base }, c), true); // ausente → mantém
});

// ---------- findNumberByKey (extrator de Sharpe defensivo) ----------

test("findNumberByKey acha campo top-level por regex", () => {
  assert.equal(findNumberByKey({ sharpe_ratio: -1.42, foo: 3 }, /sharpe/i), -1.42);
});

test("findNumberByKey acha campo aninhado em seções", () => {
  const ws = { returns: { profit_factor: 0.5 }, risk: { sharpe: 0.9 } };
  assert.equal(findNumberByKey(ws, /sharpe/i), 0.9);
});

test("findNumberByKey devolve null quando não há chave numérica casando", () => {
  assert.equal(findNumberByKey({ sharpe: "n/a", foo: 1 }, /sharpe/i), null);
  assert.equal(findNumberByKey(null, /sharpe/i), null);
  assert.equal(findNumberByKey({ other: 1 }, /sharpe/i), null);
});
