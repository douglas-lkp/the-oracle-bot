/**
 * Testes puros de state.ts — hidratação de venda (destrava handleSell quando a memória
 * perdeu as shares) e a proporção de venda. Sem DB/rede.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeBotSharesToSell, hydrateBotSharesForSell } from "./state.js";

// ---------- hydrateBotSharesForSell ----------

test("hidrata do on-chain quando a memória está zerada", () => {
  const got = hydrateBotSharesForSell({
    trackedBotShares: 0,
    onchainShares: 10,
    onchainAvgPrice: 0.42,
    siblingTrackedBotShares: 0,
  });
  assert.deepEqual(got, { botShares: 10, avgEntryPrice: 0.42 });
});

test("não hidrata se a memória já tem shares (não sobrescreve)", () => {
  assert.equal(
    hydrateBotSharesForSell({
      trackedBotShares: 5,
      onchainShares: 10,
      onchainAvgPrice: 0.4,
      siblingTrackedBotShares: 0,
    }),
    null,
  );
});

test("não hidrata sem posição on-chain", () => {
  assert.equal(
    hydrateBotSharesForSell({
      trackedBotShares: 0,
      onchainShares: 0,
      onchainAvgPrice: 0,
      siblingTrackedBotShares: 0,
    }),
    null,
  );
});

test("desconta shares já atribuídas a keys irmãos (não vende mais que o detido)", () => {
  // on-chain agrega 10; um irmão já rastreia 6 → este key recebe só os 4 não cobertos.
  const got = hydrateBotSharesForSell({
    trackedBotShares: 0,
    onchainShares: 10,
    onchainAvgPrice: 0.5,
    siblingTrackedBotShares: 6,
  });
  assert.deepEqual(got, { botShares: 4, avgEntryPrice: 0.5 });
});

test("irmãos cobrindo todo o on-chain → nada a hidratar", () => {
  assert.equal(
    hydrateBotSharesForSell({
      trackedBotShares: 0,
      onchainShares: 10,
      onchainAvgPrice: 0.5,
      siblingTrackedBotShares: 10,
    }),
    null,
  );
});

// ---------- computeBotSharesToSell (proporção) ----------

test("vende a fração equivalente à da fonte (floor)", () => {
  // fonte vendeu metade de 20 → bot vende metade de 9 = 4 (floor de 4.5)
  assert.equal(computeBotSharesToSell(9, 20, 10), 4);
});

test("aborta (0) quando o bot não tem posição", () => {
  assert.equal(computeBotSharesToSell(0, 20, 10), 0);
});
