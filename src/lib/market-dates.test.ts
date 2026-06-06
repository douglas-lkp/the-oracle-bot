/**
 * Teste puro da seleção de vencimento (pickEndDate) — sem DB, sem rede.
 * Trava a regressão na FONTE: o campo escolhido deve carregar a HORA quando há,
 * senão a classificação imediata trata mercados como vencidos o dia inteiro.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickEndDate } from "./market-dates.js";

test("pickEndDate: prefere endDate (com hora) ao endDateIso (só dia)", () => {
  assert.equal(
    pickEndDate({ endDateIso: "2026-06-06", endDate: "2026-06-06T20:45:00Z" }),
    "2026-06-06T20:45:00Z",
  );
});

test("pickEndDate: sem endDate, cai p/ endDateIso", () => {
  assert.equal(pickEndDate({ endDateIso: "2026-06-06T20:45:00Z" }), "2026-06-06T20:45:00Z");
  assert.equal(pickEndDate({ endDateIso: "2026-06-06", endDate: null }), "2026-06-06");
});

test("pickEndDate: ambos ausentes → null", () => {
  assert.equal(pickEndDate({}), null);
  assert.equal(pickEndDate({ endDateIso: null, endDate: null }), null);
});
