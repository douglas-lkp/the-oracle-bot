/**
 * One-shot: reconcilia buys legados `status='unknown'` → `filled` (Opção A do plano,
 * passo "migração one-shot"). Roda UMA vez, como passo confirmado do `/deploy-prd` (na VPS,
 * após o `git pull`, antes do restart) — NUNCA no boot do bot/dashboard.
 *
 * Uso: `npm run db:reconcile-fills [-- --dry-run] [-- --with-onchain]`
 *
 *   --dry-run       não grava; só conta quantos unknown seriam flipados.
 *   --with-onchain  soma as posições on-chain ABERTAS (Bullpen CLI) à evidência. Rode com
 *                   isto SÓ na VPS, onde o Bullpen está apontado para a wallet de produção
 *                   — senão a evidência on-chain seria de outra wallet. Sem a flag, a
 *                   varredura usa só a evidência do ledger (fechamentos redeem/sell/loss/
 *                   expired): determinística, independente de wallet, cobre o backlog
 *                   fechado. As poucas condições só-abertas que sobrarem o reconciliador
 *                   runtime (loop.ts) flipa no ciclo de resgate seguinte.
 *
 * Banco-alvo: `config.db` (env DB_HOST/DB_PORT/DB_USER/DB_NAME) — o MESMO da app. Na VPS é o
 * de produção; local-contra-prod via túnel, aponte as envs (ver scripts dev:theoracle:db).
 *
 * Idempotente: re-rodar só pega buys ainda `unknown` (upsert por id). Não toca P&L.
 */
import { config } from "../config.js";
import { getPool } from "./pool.js";
import { runFillReconciler } from "../bot/fill-reconciler.js";

const DRY_RUN = process.argv.includes("--dry-run");
const WITH_ONCHAIN = process.argv.includes("--with-onchain");

async function main(): Promise<void> {
  const log = (s = "") => console.log(s);

  log("═".repeat(72));
  log(`  RECONCILIAÇÃO DE FILLS (unknown → filled)${DRY_RUN ? "  [DRY-RUN — não grava]" : ""}`);
  log(`  Banco-alvo : ${config.db.host}:${config.db.port}/${config.db.name}`);
  log(`  Evidência  : ledger (fechamentos)${WITH_ONCHAIN ? " + posições on-chain abertas" : " só-ledger (use --with-onchain na VPS p/ incluir abertas)"}`);
  log("═".repeat(72));

  try {
    const out = await runFillReconciler({ dryRun: DRY_RUN, includeOnchain: WITH_ONCHAIN });
    if (!out.ok) {
      log(`\n✗ Falha: ${out.error}`);
      process.exitCode = 1;
      return;
    }
    log("");
    log(`  buys 'unknown' encontrados : ${out.scanned}`);
    log(`  flipados → 'filled'        : ${out.flipped}${DRY_RUN ? "  (seriam — dry-run)" : ""}`);
    log(`  shares/preço recuperados   : ${out.backfilled}${DRY_RUN ? "  (seriam — dry-run)" : ""}`);
    log(`  sem evidência (mantidos)   : ${out.skipped}`);
    log("");
    log("═".repeat(72));
    log(
      DRY_RUN
        ? "DRY-RUN concluído — nada gravado."
        : "Concluído. Re-confira buysFilled / 'Volume negociado' no painel.",
    );
    log("═".repeat(72));
  } finally {
    await getPool().end();
  }
}

main().catch((err) => {
  console.error("Falha na reconciliação de fills:", err);
  process.exitCode = 1;
});
