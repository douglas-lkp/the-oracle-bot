import { runBullpen, BullpenCliError } from "../bullpen/exec.js";
import {
  positionsResponseSchema,
  redeemResponseSchema,
  type Position,
} from "../bullpen/schemas.js";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { appendTradeRow, findTraderByCondition, readTrades } from "../lib/trades-journal.js";
import { dbReadRedeemSkip, dbSaveRedeemSkip } from "../db/sink.js";
import { ensureMarketEndDates, getCachedMarketDate } from "../lib/market-dates.js";
import { sleep } from "../lib/time.js";

interface SkipEntry {
  failures: number;
  firstFailedAt: string;
  lastTriedAt: string;
  lastError: string;
}
type SkipMap = Record<string, SkipEntry>;

async function loadSkipMap(): Promise<SkipMap> {
  return dbReadRedeemSkip();
}

async function saveSkipMap(map: SkipMap): Promise<void> {
  // Fonte única no DB (cutover DB-only): erro de gravação propaga, não é mascarado.
  await dbSaveRedeemSkip(map);
}

function recordFailure(map: SkipMap, cond: string, error: string): void {
  const now = new Date().toISOString();
  const prev = map[cond];
  map[cond] = {
    failures: (prev?.failures ?? 0) + 1,
    firstFailedAt: prev?.firstFailedAt ?? now,
    lastTriedAt: now,
    lastError: error.slice(0, 300),
  };
}

// Assinaturas de erro que indicam mercado legado (V1 USDC.e): o relayer/preflight
// V2 do Bullpen não conhece esses mercados (não estão em Gamma, e o money-path
// routing rejeita a wallet). Quando A falha com uma destas, escala pra
// `--on-chain-fallback --no-preflight`, que paga em USDC.e (auto-wrap converte
// no tick seguinte). Outros erros de A NÃO escalam — pra não queimar MATIC à toa.
const LEGACY_ERROR_SIGNATURES = [
  "market not found in gamma",
  "failed to validate active wallet role",
  "payoutdenominator preflight",
];

function isLegacyError(text: string): boolean {
  const lower = text.toLowerCase();
  return LEGACY_ERROR_SIGNATURES.some((sig) => lower.includes(sig));
}

export async function runRedeemer(): Promise<void> {
  let redeemable;
  try {
    redeemable = await runBullpen(
      ["polymarket", "positions", "--redeemable"],
      { schema: positionsResponseSchema, mutating: false },
    );
  } catch (err) {
    const stderr = err instanceof BullpenCliError ? err.stderr : String(err);
    logger.error({ err: stderr }, "resgatador: falha ao buscar posições resgatáveis");
    return;
  }

  const allConditionIds = Array.from(
    new Set(redeemable.positions.map((p) => p.condition_id).filter(Boolean)),
  );

  if (allConditionIds.length === 0) {
    logger.debug("resgatador: nada para resgatar");
    return;
  }

  // Skip-list: condições que já falharam >= redeemMaxAttempts vezes entram em
  // cooldown (não em skip permanente) para não envenenar o ciclo. Após
  // redeemSkipCooldownMs, libera UMA nova tentativa; se falhar de novo, re-skipa.
  const skipMap = await loadSkipMap();
  const conditionIds: string[] = [];
  const skipped: string[] = [];
  const now = Date.now();
  for (const cond of allConditionIds) {
    const entry = skipMap[cond];
    if (entry && entry.failures >= config.redeemMaxAttempts) {
      // Skip NÃO é permanente: após o cooldown, libera UMA nova tentativa. Se falhar
      // de novo, recordFailure atualiza lastTriedAt → re-skipa por mais um ciclo.
      const lastTried = Date.parse(entry.lastTriedAt);
      const cooledDown =
        Number.isFinite(lastTried) && now - lastTried >= config.redeemSkipCooldownMs;
      if (!cooledDown) {
        skipped.push(cond);
        continue;
      }
    }
    conditionIds.push(cond);
  }

  if (skipped.length > 0) {
    logger.warn(
      { skipped, maxAttempts: config.redeemMaxAttempts, cooldownMs: config.redeemSkipCooldownMs },
      "resgatador: condições em cooldown após falharem repetidamente (retry automático após o cooldown; limpe data/redeem-skip.json para forçar retry imediato)",
    );
  }

  if (conditionIds.length === 0) {
    logger.debug("resgatador: nada resgatável após aplicar skip-list");
    return;
  }

  logger.info({ count: conditionIds.length }, "resgatador: resgatando posições (uma a uma)");

  let recoveredTotal = 0;
  let okCount = 0;
  let failCount = 0;
  let skipMapDirty = false;

  // Candidatos à verificação on-chain: condições onde o CLI saiu sem jogar (A ou B).
  // O sucesso real é determinado depois do batch pela ausência da condição em
  // `positions --redeemable` — em mercados legados (V1/USDC.e) o CLI dá falso
  // negativo ("payout=0/hard-failure") mesmo quando a tx on-chain foi sucesso,
  // porque ele só confere saldo pUSD/V2 e o pagamento real cai em USDC.e/V1.
  const candidatesToVerify = new Map<
    string,
    { legs: Position[]; escalated: boolean }
  >();

  // Resgata UMA condição por vez. Antes era tudo num único `redeem --condition-ids a,b`:
  // se UMA falhava, o CLI saía com erro, caía no catch e NENHUMA das bem-sucedidas era
  // registrada — o ganho realizado sumia do journal/painel. Isolando por condição, uma
  // falha não derruba as outras e cada sucesso é gravado com seu PnL.
  for (const cond of conditionIds) {
    const legs = redeemable.positions.filter((p) => p.condition_id === cond);

    // Tentativa A: caminho rápido via relayer/preflight V2 (sem gas).
    try {
      await runBullpen(
        ["polymarket", "redeem", "--condition-ids", cond],
        { schema: redeemResponseSchema, mutating: true, timeoutMs: 60_000 },
      );
      candidatesToVerify.set(cond, { legs, escalated: false });
      continue;
    } catch (errA) {
      const detailA =
        errA instanceof BullpenCliError
          ? errA.stderr || errA.stdout || errA.message
          : String(errA);

      if (!isLegacyError(detailA)) {
        // Erro não-legado: não escala pra on-chain (não vale gastar MATIC).
        // Cai na skip-list normal — o cooldown de 6h cuida do retry.
        failCount += 1;
        recordFailure(skipMap, cond, detailA);
        skipMapDirty = true;
        logger.error(
          { cond, err: detailA, failures: skipMap[cond]?.failures },
          "resgatador: condição falhou (não-legado; sem escalar)",
        );
        continue;
      }

      // Tentativa B: rota on-chain direta (queima MATIC na owner EOA). Paga em
      // USDC.e/V1; o auto-wrap do tick seguinte converte em pUSD. `--no-preflight`
      // pula o lookup Gamma que já tinha falhado em A.
      logger.warn(
        { cond, errA: detailA },
        "resgatador: erro de legado — escalando pra --on-chain-fallback",
      );
      try {
        await runBullpen(
          [
            "polymarket",
            "redeem",
            "--condition-ids",
            cond,
            "--on-chain-fallback",
            "--no-preflight",
          ],
          { schema: redeemResponseSchema, mutating: true, timeoutMs: 180_000 },
        );
        candidatesToVerify.set(cond, { legs, escalated: true });
      } catch (errB) {
        const detailB =
          errB instanceof BullpenCliError
            ? errB.stderr || errB.stdout || errB.message
            : String(errB);
        // B também jogou — mas o CLI dá falso negativo em legados. A verificação
        // on-chain abaixo é quem decide se foi sucesso de verdade. Por enquanto,
        // adiciona candidato com nota de erro pra cair em recordFailure se
        // verify confirmar; se verify mostrar sucesso, grava PnL e ignora errB.
        candidatesToVerify.set(cond, { legs, escalated: true });
        logger.warn(
          { cond, errA: detailA, errB: detailB },
          "resgatador: B jogou erro — verificação on-chain decide sucesso",
        );
      }
    }
  }

  // Verificação on-chain do batch: o CLI mente em legados (reporta
  // "payout=0/hard-failure" mesmo após sucesso). A verdade vem de re-consultar
  // `positions --redeemable`: se a condição sumiu, o resgate aconteceu de fato.
  if (candidatesToVerify.size > 0) {
    // Janela curta pra o indexador acompanhar a tx (mediana ~1-3s em Polygon).
    await sleep(2000);

    let stillRedeemableSet: Set<string> | null = null;
    try {
      const updated = await runBullpen(
        ["polymarket", "positions", "--redeemable"],
        { schema: positionsResponseSchema, mutating: false },
      );
      stillRedeemableSet = new Set(
        updated.positions.map((p) => p.condition_id).filter(Boolean),
      );
    } catch (err) {
      const detail =
        err instanceof BullpenCliError ? err.stderr || err.message : String(err);
      logger.warn(
        { err: detail, candidates: candidatesToVerify.size },
        "resgatador: verificação on-chain falhou — conservador, todos contam como falha",
      );
    }

    if (stillRedeemableSet === null) {
      // Sem verificação: não grava PnL fantasma. Tudo vai pra skip-list.
      for (const cond of candidatesToVerify.keys()) {
        failCount += 1;
        recordFailure(
          skipMap,
          cond,
          "verificação on-chain indeterminada (positions --redeemable falhou)",
        );
        skipMapDirty = true;
      }
    } else {
      for (const [cond, entry] of candidatesToVerify) {
        if (!stillRedeemableSet.has(cond)) {
          // Sucesso verdadeiro: condição sumiu de --redeemable.
          // Share vencedora paga $1 → proceeds ≈ soma das shares; PnL = proceeds − custo.
          const proceeds = entry.legs.reduce((sum, p) => sum + p.shares, 0);
          const costBasis = entry.legs.reduce(
            (sum, p) => sum + p.shares * (p.avg_price ?? 0),
            0,
          );
          const pnl = proceeds - costBasis;
          const first: Position | undefined = entry.legs[0];
          // Atribui o resgate ao trader de origem (dominante por notional de buy nesta
          // condição) p/ computeStatsByTrader contar o P&L realizado. Best-effort: se o
          // lookup falhar, cai em null (comportamento histórico) sem travar a saída.
          const attributedTrader = await findTraderByCondition(cond).catch(() => null);

          try {
            await appendTradeRow({
              // ID determinístico `redeem-<cond>` (sem outcome): um replay/retry colapsa na
              // MESMA linha via PK (ON DUPLICATE KEY), em vez de duplicar o P&L realizado
              // entre ticks. Esquema IDÊNTICO ao do backfill (src/db/backfill.ts) — antes o
              // runtime usava `redeem-<cond>-<outcome>` e o backfill `redeem-<cond>`, IDs
              // divergentes que NÃO colapsavam → o backfill somava uma 2ª linha do mesmo
              // resgate (dupla contagem). Unificado aqui pra nunca mais colidir.
              id: `redeem-${cond}`,
              ts: new Date().toISOString(),
              trader: attributedTrader,
              market: first?.slug ?? cond,
              title: first?.market ?? null,
              outcome: first?.outcome ?? "-",
              side: "redeem",
              sharesRequested: 0,
              sharesFilled: proceeds,
              fillPriceAvg: 1,
              notionalUsd: proceeds,
              status: "redeem",
              pnlRealizedUsd: pnl,
              conditionId: cond,
            });
          } catch (err) {
            // O resgate JÁ foi confirmado on-chain (dinheiro recuperado). Se o registro no
            // DB falha, NÃO trava os outros resgates do batch: loga error (não warn) e segue.
            // O backfill reconstrói redeems da fonte on-chain autoritativa (id determinístico
            // colapsa via PK), então a linha é recuperável.
            logger.error(
              { err: String(err), cond, proceeds, pnl },
              "resgatador: resgate confirmado on-chain mas FALHOU ao gravar no ledger (seguindo)",
            );
          }

          recoveredTotal += proceeds;
          okCount += 1;
          if (skipMap[cond]) {
            delete skipMap[cond];
            skipMapDirty = true;
          }
          logger.info(
            { cond, proceeds, pnl, escalated: entry.escalated },
            "resgatador: condição resgatada (confirmada on-chain)",
          );
        } else {
          // CLI sumiu mas a condição continua redeemable: tx revertou ou falso positivo.
          failCount += 1;
          recordFailure(
            skipMap,
            cond,
            "verificação on-chain: condição ainda redeemable após CLI sucesso (falso positivo)",
          );
          skipMapDirty = true;
          logger.error(
            { cond, escalated: entry.escalated, failures: skipMap[cond]?.failures },
            "resgatador: CLI sucesso mas condição ainda redeemable (falso positivo)",
          );
        }
      }
    }
  }

  if (skipMapDirty) await saveSkipMap(skipMap);
  logger.info({ okCount, failCount, recoveredTotal }, "resgatador: concluído");
}

/**
 * Varredura de perdas (REGRA 1/3 do CLAUDE.md): registra no ledger as posições que
 * resolveram PERDENDO. Diferente do resgate, a perda no Polymarket NÃO emite evento
 * on-chain — a posição vira "zumbi": continua listada em `positions` com `current_price`
 * em ZERO, sem nunca sair da carteira. O `runRedeemer` (vencedoras) jamais a vê, porque
 * uma posição perdedora não é resgatável. Sem esta varredura, o prejuízo só entrava no
 * journal via `db:backfill` manual — e o `realizedPnl` ficava MENOS negativo que a
 * realidade (viés de sobrevivência) entre um backfill e outro.
 *
 * Critério de "resolveu perdendo" (estrito, pra não fabricar perda de longshot vivo):
 *   - detida on-chain (shares > 0), E
 *   - `current_price === 0` EXATO — longshots vivos ficam em 0.001+, nunca 0, então o
 *     zero estrito separa o cemitério das poeiras vivas (confirmado nos dados de prod), E
 *   - NÃO resgatável (vencedoras vão pelo runRedeemer), E
 *   - vencimento do mercado já PASSOU (confirma a resolução; cache de market-dates).
 *
 * Idempotente: grava `id = loss-<cond>` (IDÊNTICO ao backfill) com `ts = vencimento`
 * (determinístico) → re-rodar todo ciclo colapsa na MESMA linha via PK, sem duplicar.
 */
export async function runLossSweep(): Promise<void> {
  let resp;
  try {
    resp = await runBullpen(["polymarket", "positions"], {
      schema: positionsResponseSchema,
      mutating: false,
      timeoutMs: 60_000,
    });
  } catch (err) {
    const stderr = err instanceof BullpenCliError ? err.stderr : String(err);
    logger.error({ err: stderr }, "varredura de perdas: falha ao buscar posições");
    return;
  }

  const candidates = resp.positions.filter(
    (p) =>
      p.shares > 0 &&
      p.current_price === 0 &&
      p.redeemable !== true &&
      Boolean(p.condition_id),
  );
  if (candidates.length === 0) {
    logger.debug("varredura de perdas: nenhuma posição a zero");
    return;
  }

  // Conds que JÁ têm saída registrada como vencedora/venda. Uma perna NEG_RISK resgatada
  // ou uma venda parcial deixa a outra perna/resto a zero — mas o desfecho dessa condição
  // já está no ledger; gravar `loss-<cond>` em cima duplicaria a saída. Mesmo critério de
  // exclusão do backfill (redeemByCond/sellConds → continue). Idempotência: como o id é
  // `loss-<cond>`, uma loss já gravada por nós colapsa via PK — só precisamos barrar a
  // colisão com redeem/sell, que têm id de PK diferente.
  let closedConds: Set<string>;
  try {
    const existing = await readTrades();
    closedConds = new Set(
      existing
        .filter((r) => (r.side === "redeem" || r.side === "sell") && r.conditionId)
        .map((r) => r.conditionId as string),
    );
  } catch (err) {
    // Sem conseguir ler o ledger não dá pra garantir a não-colisão → aborta a varredura
    // (conservador: não grava perda às cegas). O próximo ciclo tenta de novo.
    logger.error({ err: String(err) }, "varredura de perdas: falha ao ler ledger — abortando");
    return;
  }

  // Refresca o endDate das candidatas: mercados antigos podem ter saído do TTL do cache;
  // a Gamma ainda devolve o endDate de mercados já resolvidos. Falha aqui não trava a
  // varredura — cada candidata sem endDate confiável cai no skip conservador abaixo.
  try {
    await ensureMarketEndDates(candidates.map((p) => p.slug));
  } catch (err) {
    logger.warn({ err: String(err) }, "varredura de perdas: falha ao carregar endDates");
  }

  const now = Date.now();
  let booked = 0;
  let skipped = 0;
  for (const p of candidates) {
    const cond = p.condition_id;
    // Já fechada como vencedora/venda → o desfecho está no ledger; não grava loss em cima.
    if (closedConds.has(cond)) {
      skipped += 1;
      continue;
    }
    const entry = getCachedMarketDate(p.slug);
    const endMs = entry?.endDateIso ? Date.parse(entry.endDateIso) : NaN;
    // Sem vencimento confiável OU ainda no futuro → NÃO grava (não fabrica perda de
    // posição possivelmente viva). Filosofia "flag, não fabrica" do backfill.
    if (!Number.isFinite(endMs) || endMs > now) {
      skipped += 1;
      logger.warn(
        { cond, slug: p.slug, endDateIso: entry?.endDateIso ?? null },
        "varredura de perdas: posição a zero sem vencimento confirmado no passado — não gravada",
      );
      continue;
    }
    const cost = p.shares * (p.avg_price ?? 0);
    if (!(cost > 0)) {
      // avg_price ausente/zero → custo indeterminado. Não fabrica pnl fantasma.
      skipped += 1;
      logger.warn(
        { cond, slug: p.slug, shares: p.shares, avgPrice: p.avg_price ?? null },
        "varredura de perdas: custo indeterminado (avg_price ausente) — não gravada",
      );
      continue;
    }
    // Atribui a perda ao trader de origem (dominante por notional de buy) → o P&L
    // realizado negativo passa a contar por trader. Best-effort: fallback null.
    const attributedTrader = await findTraderByCondition(cond).catch(() => null);
    try {
      await appendTradeRow({
        // Mesmo id e shape do backfill (src/db/backfill.ts) → colapsa via PK, nunca duplica.
        id: `loss-${cond}`,
        ts: new Date(endMs).toISOString(), // marco de resolução = vencimento (determinístico)
        trader: attributedTrader,
        market: p.slug || cond,
        title: p.market ?? null,
        outcome: p.outcome,
        side: "loss",
        sharesRequested: 0,
        sharesFilled: 0,
        fillPriceAvg: 0,
        notionalUsd: cost,
        status: "redeem",
        pnlRealizedUsd: -cost,
        conditionId: cond,
      });
      booked += 1;
    } catch (err) {
      logger.error(
        { err: String(err), cond, cost },
        "varredura de perdas: falha ao gravar linha de perda no ledger (seguindo)",
      );
    }
  }

  logger.info(
    { candidates: candidates.length, booked, skipped },
    "varredura de perdas concluída",
  );
}
