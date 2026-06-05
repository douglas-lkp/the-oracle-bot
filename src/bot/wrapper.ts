import { runBullpen, BullpenCliError } from "../bullpen/exec.js";
import { preflightResponseSchema, wrapResponseSchema } from "../bullpen/schemas.js";
import { config } from "../config.js";
import { logger } from "../logger.js";

function toNum(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (typeof v === "string") {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function errText(err: unknown): string {
  if (err instanceof BullpenCliError) return err.stderr || err.stdout || err.message;
  return String(err);
}

/**
 * Auto-wrap: converte USDC.e não-wrapped (ex.: proceeds de resgate) em pUSD para que o
 * capital fique disponível para os buys. Sem isso o bot trava em "Insufficient pUSD;
 * wrap required" com dinheiro parado. Roda no início de cada tick, antes das compras.
 *
 * É best-effort e nunca lança: qualquer falha é logada e o tick segue normalmente.
 */
export async function runWrapper(): Promise<void> {
  if (config.wrapMinUsd <= 0) return; // auto-wrap desativado

  let pre;
  try {
    pre = await runBullpen(["polymarket", "preflight"], {
      schema: preflightResponseSchema,
      mutating: false,
      timeoutMs: 30_000,
    });
  } catch (err) {
    logger.warn({ err: errText(err) }, "wrapper: preflight falhou — pulando wrap neste ciclo");
    return;
  }

  // `usdc_e_balance` vem do preflight em MICROS (inteiro raw com 6 decimais, estilo
  // on-chain — ex.: "5833722" = 5.833722 USDC.e). Já `bullpen polymarket wrap <amount>`
  // espera USD decimal. Sem essa divisão, todo wrap pós-resgate falha em silêncio.
  const usdcE = toNum(pre.usdc_e_balance) / 1e6;
  if (usdcE < config.wrapMinUsd) {
    if (usdcE > 0) {
      logger.debug({ usdcE, min: config.wrapMinUsd }, "wrapper: USDC.e abaixo do mínimo — sem wrap");
    }
    return;
  }

  // Trunca a 6 casas (micros) para nunca pedir mais do que existe por arredondamento.
  const amount = (Math.floor(usdcE * 1e6) / 1e6).toString();
  const ownerEoa = pre.wallet_enumeration?.active_eoa;
  const args = ["polymarket", "wrap", amount];
  // Fixa o signer no EOA ativo para evitar corrida de seleção de carteira em automação.
  if (ownerEoa) args.push("--wallet", ownerEoa);

  logger.info({ amount, ownerEoa }, "wrapper: wrapando USDC.e → pUSD");
  try {
    await runBullpen(args, { schema: wrapResponseSchema, mutating: true, timeoutMs: 90_000 });
    logger.info({ amount }, "wrapper: wrap concluído");
  } catch (err) {
    logger.error({ err: errText(err), amount }, "wrapper: wrap falhou");
  }
}
