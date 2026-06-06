/**
 * Testes puros da regra "Mercados Imediatos" — sem DB, sem rede, determinísticos.
 * Cobrem os caminhos que o sandbox read-only NÃO consegue exercitar (cap cheio,
 * reserva ativa não-invadida), além de classificação e fail-open.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  aggregateExposureByBucket,
  checkAndSizeBuy,
  classifyMarket,
  computeReserveActive,
  type ImmediateConfig,
} from "./immediate-markets.js";
import type { PositionRecord, PositionsMap } from "./state.js";

const NOW = 1_700_000_000_000; // epoch ms fixo
const TTL = 120; // min → 2h = 7_200_000 ms
const iso = (deltaMs: number): string => new Date(NOW + deltaMs).toISOString();

const cfg = (over: Partial<ImmediateConfig> = {}): ImmediateConfig => ({
  enabled: true,
  pctFreeCash: 20,
  ttlMin: TTL,
  idleHours: 2,
  ...over,
});

// ---------- classifyMarket ----------

test("classifyMarket: endDate ausente/ inválido → unknown", () => {
  assert.equal(classifyMarket("s", null, NOW, TTL), "unknown");
  assert.equal(classifyMarket("s", "não-é-data", NOW, TTL), "unknown");
});

test("classifyMarket: vence dentro do TTL → immediate (incl. limite exato e passado)", () => {
  assert.equal(classifyMarket("s", iso(60 * 60 * 1000), NOW, TTL), "immediate"); // +1h
  assert.equal(classifyMarket("s", iso(TTL * 60_000), NOW, TTL), "immediate"); // +2h exato (<=)
  assert.equal(classifyMarket("s", iso(-60_000), NOW, TTL), "immediate"); // já vencido
});

test("classifyMarket: vence além do TTL → normal", () => {
  assert.equal(classifyMarket("s", iso(3 * 60 * 60 * 1000), NOW, TTL), "normal"); // +3h
});

// Regressão do bug "endDate truncado": mercado que vence HOJE À NOITE (timestamp com
// hora) não pode cair em "immediate" o dia inteiro. Com a fonte agora preferindo o
// endDate com hora, classifyMarket recebe o instante real — fora da janela é "normal".
test("classifyMarket: vence hoje à noite, manhã do mesmo dia, ttl=240 → normal", () => {
  const manha = Date.parse("2026-06-06T15:00:00Z"); // ~12:00 BRT
  assert.equal(classifyMarket("dota2", "2026-06-06T20:45:00Z", manha, 240), "normal"); // faltam ~345min
});

test("classifyMarket: vence hoje à noite, já dentro da janela ttl=240 → immediate", () => {
  const tarde = Date.parse("2026-06-06T17:00:00Z"); // faltam 225min < 240
  assert.equal(classifyMarket("dota2", "2026-06-06T20:45:00Z", tarde, 240), "immediate");
});

// ---------- computeReserveActive ----------

test("computeReserveActive: null → false; recente → true; antigo → false", () => {
  assert.equal(computeReserveActive(null, NOW, 2), false);
  assert.equal(computeReserveActive(NOW - 60 * 60 * 1000, NOW, 2), true); // 1h atrás < 2h
  assert.equal(computeReserveActive(NOW - 3 * 60 * 60 * 1000, NOW, 2), false); // 3h atrás >= 2h
  // limite exato: idle == janela → não está mais "dentro" (estritamente <)
  assert.equal(computeReserveActive(NOW - 2 * 60 * 60 * 1000, NOW, 2), false);
});

// ---------- aggregateExposureByBucket ----------

const rec = (over: Partial<PositionRecord>): PositionRecord => ({
  traderShares: 0,
  botShares: 0,
  avgEntryPrice: 0,
  firstSeenAt: iso(0),
  lastUpdatedAt: iso(0),
  ...over,
});

test("aggregateExposureByBucket: separa por bucket e ignora posições sem custo do bot", () => {
  const positions: PositionsMap = {
    "0xt::mkt-imm::Yes": rec({ botShares: 10, avgEntryPrice: 0.5 }), // notional 5 → immediate
    "0xt::mkt-norm::Yes": rec({ botShares: 20, avgEntryPrice: 0.4 }), // notional 8 → normal
    "0xt::mkt-unk::Yes": rec({ botShares: 4, avgEntryPrice: 0.5 }), // notional 2 → unknown (sem data)
    "0xt::mkt-zero::Yes": rec({ botShares: 0, avgEntryPrice: 0.9 }), // ignorada (botShares 0)
    "0xt::mkt-free::Yes": rec({ botShares: 5, avgEntryPrice: 0 }), // ignorada (avg 0)
  };
  const dates: Record<string, string | null> = {
    "mkt-imm": iso(60 * 60 * 1000), // +1h
    "mkt-norm": iso(3 * 60 * 60 * 1000), // +3h
    "mkt-unk": null,
  };
  const out = aggregateExposureByBucket(positions, (slug) => dates[slug] ?? null, NOW, TTL);
  assert.equal(out.immediateUsd, 5);
  assert.equal(out.normalUsd, 8);
  assert.equal(out.unknownUsd, 2);
});

// ---------- checkAndSizeBuy ----------

test("checkAndSizeBuy: regra OFF → passthrough normal no tamanho pedido", () => {
  const d = checkAndSizeBuy({
    cfg: cfg({ enabled: false }),
    bankrollUsd: 100,
    immediateExposureUsd: 999,
    normalExposureUsd: 999,
    desiredUsd: 5,
    marketClass: "immediate",
    reserveActive: true,
  });
  assert.equal(d.track, "normal");
  assert.equal(d.sizeUsd, 5);
});

test("checkAndSizeBuy: marketClass unknown → fail-open (normal, tamanho cheio)", () => {
  const d = checkAndSizeBuy({
    cfg: cfg(),
    bankrollUsd: 100,
    immediateExposureUsd: 0,
    normalExposureUsd: 0,
    desiredUsd: 5,
    marketClass: "unknown",
    reserveActive: false,
  });
  assert.equal(d.track, "normal");
  assert.equal(d.sizeUsd, 5);
});

test("checkAndSizeBuy: imediato dentro do cap executa; no limite exato ainda executa", () => {
  const base = { cfg: cfg(), bankrollUsd: 100, normalExposureUsd: 0, desiredUsd: 5, marketClass: "immediate" as const, reserveActive: true };
  // cap = 100 * 0.20 = 20
  assert.equal(checkAndSizeBuy({ ...base, immediateExposureUsd: 10 }).track, "immediate"); // 15 <= 20
  const atCap = checkAndSizeBuy({ ...base, immediateExposureUsd: 15 }); // 20 <= 20 (não estoura)
  assert.equal(atCap.track, "immediate");
  assert.equal(atCap.sizeUsd, 5);
});

test("checkAndSizeBuy: imediato estoura o cap → skip", () => {
  const d = checkAndSizeBuy({
    cfg: cfg(),
    bankrollUsd: 100,
    immediateExposureUsd: 18,
    normalExposureUsd: 0,
    desiredUsd: 5, // 23 > 20
    marketClass: "immediate",
    reserveActive: true,
  });
  assert.equal(d.track, "skip");
});

test("checkAndSizeBuy: normal com reserva ATIVA não invade a reserva", () => {
  // reserva ativa → disponível = 100 - 20 - normalExposure
  const cabe = checkAndSizeBuy({
    cfg: cfg(), bankrollUsd: 100, immediateExposureUsd: 0, normalExposureUsd: 10,
    desiredUsd: 5, marketClass: "normal", reserveActive: true,
  }); // disp = 70
  assert.equal(cabe.track, "normal");

  const naoCabe = checkAndSizeBuy({
    cfg: cfg(), bankrollUsd: 100, immediateExposureUsd: 0, normalExposureUsd: 78,
    desiredUsd: 5, marketClass: "normal", reserveActive: true,
  }); // disp = 2 < 5
  assert.equal(naoCabe.track, "skip");
});

test("checkAndSizeBuy: reserva LIBERADA dá mais headroom ao normal (pool 100%)", () => {
  // mesmo normalExposure=78 que falhava com reserva ativa, agora passa: disp = 100 - 78 = 22
  const d = checkAndSizeBuy({
    cfg: cfg(), bankrollUsd: 100, immediateExposureUsd: 0, normalExposureUsd: 78,
    desiredUsd: 5, marketClass: "normal", reserveActive: false,
  });
  assert.equal(d.track, "normal");
  assert.equal(d.sizeUsd, 5);

  const naoCabe = checkAndSizeBuy({
    cfg: cfg(), bankrollUsd: 100, immediateExposureUsd: 0, normalExposureUsd: 98,
    desiredUsd: 5, marketClass: "normal", reserveActive: false,
  }); // disp = 2 < 5
  assert.equal(naoCabe.track, "skip");
});
