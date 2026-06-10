import { config } from "../config.js";
import { logger, logEvent } from "../logger.js";
import { sleep } from "../lib/time.js";
import { ensureMarketEndDates, getCachedMarketDate } from "../lib/market-dates.js";
import { computeStats } from "../lib/trades-journal.js";
import { appendPnlSnapshot } from "../lib/pnl-history.js";
import { fetchTopTraders } from "./leaderboard.js";
import { fetchTraderTrades, fetchTraderPositions, type NormalizedTrade } from "./trades.js";
import { handleTradeEvent, type CopyContext } from "./copier.js";
import { runRedeemer, runLossSweep } from "./redeemer.js";
import { runFillReconciler } from "./fill-reconciler.js";
import { runWrapper } from "./wrapper.js";
import { dbPruneEvents, dbPruneSeen } from "../db/sink.js";
import {
  aggregateExposures,
  checkAndSizeBuy,
  computeTraderTargets,
  loadWalletSnapshot,
  refreshWalletSnapshot,
  type TraderTargets,
  type WalletSnapshot,
} from "./balancer.js";
import {
  aggregateExposureByBucket,
  checkAndSizeBuy as checkImmediateBuy,
  classifyMarket,
  computeReserveActive,
} from "./immediate-markets.js";

function buildSkipSlugList(): string[] {
  return config.skipSlugContains
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

const SKIP_SLUG_LIST = buildSkipSlugList();
const DAY_MS = 24 * 60 * 60 * 1000;

type SkipDecision = null | { reason: string; persist: boolean };

function shouldSkipTrade(
  t: NormalizedTrade,
  opts?: { bypassBlocklist?: boolean },
): SkipDecision {
  if (config.maxTradeAgeMs > 0) {
    const ageMs = Date.now() - new Date(t.ts).getTime();
    if (ageMs > config.maxTradeAgeMs) {
      return {
        reason: `trade muito antigo (${Math.round(ageMs / 1000)}s > ${config.maxTradeAgeMs / 1000}s)`,
        persist: true,
      };
    }
  }
  // Mercados imediatos: quando a regra ON classifica este mercado como imediato, a
  // blocklist (SKIP_SLUG_CONTAINS, ex.: updown-5m/15m) é ignorada seletivamente —
  // senão os mercados-alvo da regra morreriam aqui no passo 1. Não muda a config global.
  if (!opts?.bypassBlocklist && SKIP_SLUG_LIST.length > 0) {
    const slug = t.slug.toLowerCase();
    const hit = SKIP_SLUG_LIST.find((needle) => slug.includes(needle));
    if (hit) return { reason: `slug contém "${hit}"`, persist: true };
  }
  // Filtro de vencimento aplica-se SÓ a BUYs — SELLs sempre passam (senão
  // posições em aberto em mercados longos ficariam presas).
  if (t.side === "buy" && config.maxMarketDurationDays > 0) {
    const entry = getCachedMarketDate(t.slug);
    if (!entry || !entry.ok || !entry.endDateIso) {
      // endDate indisponível → fail-close mas NÃO marca seen: próximo tick reavalia
      // se a API se recuperar.
      return { reason: "endDate indisponível", persist: false };
    }
    const endMs = new Date(entry.endDateIso).getTime();
    if (Number.isNaN(endMs)) {
      return { reason: "endDate inválido", persist: false };
    }
    const daysAhead = (endMs - Date.now()) / DAY_MS;
    if (daysAhead > config.maxMarketDurationDays) {
      return {
        reason: `mercado vence em ${daysAhead.toFixed(2)}d > ${config.maxMarketDurationDays}d`,
        persist: true,
      };
    }
  }
  return null;
}
import {
  hasSeen,
  isSeenBootstrapEmpty,
  loadImmediateSignalMs,
  loadPositions,
  loadSeen,
  markSeen,
  positionKey,
  saveImmediateSignalMs,
  saveSeen,
  savePositions,
  upsertPosition,
  type SeenMap,
} from "./state.js";

export interface LoopController {
  stop: () => void;
  running: () => boolean;
}

// Cache in-memory de targets por trader (camada 2). Chave: trader.toLowerCase().
// Vive entre ticks; refresh a cada balancerTargetRefreshEveryNTicks. Trader sem
// entrada (ou cache stale) → refetcha portfolio na próxima necessidade.
const traderTargetsCache = new Map<
  string,
  { targets: TraderTargets; refreshedAtTick: number }
>();

// Mercados imediatos: timestamp (epoch ms) do último BUY classificado como imediato.
// Vive entre ticks; carregado do DB no boot (sobrevive a restart) e persistido ao fim
// do tick quando muda. null = nunca houve sinal → reserva liberada (fail-open).
let lastImmediateSignalMs: number | null = null;

// Poda das tabelas-log: timestamp (epoch ms) da última poda. Marcador em MEMÓRIA, não
// persistido (padrão do lastImmediateSignalMs): zera no reinício → a poda dispara no boot
// + a cada pruneIntervalHours vivo. Idempotente e barata, então reinício frequente é
// inofensivo. NÃO usar contagem de ticks (tickN zera no reinício e nunca atingiria 1 dia).
let lastPrunedAt: number | null = null;

/**
 * Poda best-effort das tabelas-log, no MÁXIMO 1× por pruneIntervalHours. Chamada como
 * ÚLTIMO passo do tick, DEPOIS do saveSeen: o `seen` espelha o map em memória re-gravado
 * a cada tick (INSERT IGNORE), então podar ANTES do saveSeen ressuscitaria as linhas
 * deletadas com seen_at novo. Fail-open (DELETE de observabilidade não derruba o tick);
 * loga affectedRows (uma poda que sempre falha não pode passar despercebida — H9 do plano).
 * O marcador é cravado ANTES do try → uma falha não vira retry a cada tick (sem hammer no DB).
 */
async function maybePruneLogs(now: number): Promise<void> {
  if (!config.pruneEnabled) return;
  const intervalMs = config.pruneIntervalHours * 60 * 60 * 1000;
  if (lastPrunedAt !== null && now - lastPrunedAt < intervalMs) return;
  lastPrunedAt = now;
  try {
    const botEventsDeleted = await dbPruneEvents(config.botEventsRetentionDays);
    const seenDeleted = await dbPruneSeen(config.seenRetentionPerTrader);
    logger.info({ botEventsDeleted, seenDeleted }, "poda das tabelas-log concluída");
  } catch (err) {
    logger.warn({ err: String(err) }, "poda das tabelas-log falhou (seguindo)");
  }
}

export function startLoop(): LoopController {
  let stopped = false;
  let tickCount = 0;

  const run = async () => {
    // Carga única do estado da reserva no boot. Fail-open: um blip de leitura (DB já
    // pingado em index.ts) deixa lastImmediateSignalMs=null — reserva liberada neste boot.
    if (config.immediateMarketsEnabled) {
      try {
        lastImmediateSignalMs = await loadImmediateSignalMs();
        logger.info({ lastImmediateSignalMs }, "mercados imediatos: estado da reserva carregado");
      } catch (err) {
        logger.warn(
          { err: String(err) },
          "mercados imediatos: falha ao carregar estado da reserva (seguindo com null)",
        );
        lastImmediateSignalMs = null;
      }
    }
    while (!stopped) {
      const tickStart = Date.now();
      try {
        tickCount += 1;
        await tick(tickCount);
      } catch (err) {
        logger.error({ err: String(err) }, "ciclo falhou");
      } finally {
        // Cadência real = pollIntervalMs (não pollIntervalMs + duração do tick): desconta o
        // tempo já gasto. Tick mais longo que o intervalo → sleep 0 (próximo tick imediato).
        // Medido aqui (não no tookMs interno do tick) para cobrir também ticks que lançaram.
        const elapsed = Date.now() - tickStart;
        await sleep(Math.max(0, config.pollIntervalMs - elapsed));
      }
    }
    logger.info("ciclo principal parado");
  };

  void run();

  return {
    stop: () => {
      stopped = true;
    },
    running: () => !stopped,
  };
}

async function tick(tickN: number): Promise<void> {
  const startedAt = Date.now();
  // Snapshot do estado da reserva no início do tick — persistimos no fim só se mudou.
  const immediateSignalBefore = lastImmediateSignalMs;
  let seen = await loadSeen();
  let positions = await loadPositions();
  const bootstrap = isSeenBootstrapEmpty(seen);

  const topTraders = await fetchTopTraders(tickN);
  logger.info(
    { tick: tickN, traders: topTraders.length, bootstrap },
    "início do ciclo",
  );

  // Auto-wrap antes dos buys: converte USDC.e parado (ex.: proceeds de resgate) em pUSD,
  // senão o bot trava em "Insufficient pUSD; wrap required" com capital não-wrapped.
  // O preflight do wrapper é um subprocesso caro; em vez de rodá-lo TODO tick, rodamos:
  //   (a) sempre no tick logo após um resgate — redeem roda no fim do tick N e seus proceeds
  //       (USDC.e) só existem no tick N+1, daí (tickN-1) % redeemEveryNTicks === 0; e
  //   (b) periodicamente a cada wrapEveryNTicks (pega aportes manuais feitos fora do redeem).
  const justRedeemed =
    config.redeemEveryNTicks > 0 &&
    tickN > 1 &&
    (tickN - 1) % config.redeemEveryNTicks === 0;
  const periodicWrap =
    config.wrapEveryNTicks > 0 && tickN % config.wrapEveryNTicks === 0;
  if (config.wrapMinUsd > 0 && (justRedeemed || periodicWrap)) {
    await runWrapper();
  }

  // short-circuit de saldo é tick-scoped: uma vez setado, persiste pra todos
  // os traders restantes deste tick. Reseta no próximo tick.
  let tickSkipBuysReason: string | undefined;

  // Modo balanceado — só entra no caminho crítico se o toggle estiver ON. Senão,
  // balancerActiveThisTick fica false e nenhuma lógica nova roda: cada BUY
  // continua usando config.copyAmountUsd fixo, idêntico ao histórico.
  // Snapshot da carteira (banca) é compartilhado pelo modo balanceado E pela regra de
  // imediatos. Carrega quando QUALQUER um dos dois está ON e valida uma vez (ausente/
  // stale/banca<=0 → fail-open neste ciclo, ambos passam direto). Cada regra ativa só
  // se seu toggle estiver ON E o snapshot for usável.
  let balancerActiveThisTick = false;
  let immediateActiveThisTick = false;
  let balancerSnapshot: WalletSnapshot | null = null;
  if (config.balancerEnabled || config.immediateMarketsEnabled) {
    balancerSnapshot = await loadWalletSnapshot();
    let now = Date.now();
    // Auto-refresh headless: se o snapshot do dashboard está ausente ou stale, o próprio
    // bot recalcula a banca direto da Bullpen e regrava o arquivo. Sem isto, rodar sem o
    // dashboard derrubaria silenciosamente (fail-open) os caps que o usuário ligou. Quando
    // o dashboard está vivo e o snapshot fresco, este ramo nem executa (custo zero).
    if (!balancerSnapshot || now - balancerSnapshot.updatedAt > config.balancerStaleMs) {
      const refreshed = await refreshWalletSnapshot();
      if (refreshed) {
        balancerSnapshot = refreshed;
        now = Date.now();
      }
    }
    let snapshotUsable = false;
    if (!balancerSnapshot) {
      logger.warn({ tick: tickN }, "snapshot da carteira ausente — fail-open neste ciclo (balanceado/imediato)");
    } else if (now - balancerSnapshot.updatedAt > config.balancerStaleMs) {
      logger.warn(
        {
          tick: tickN,
          ageMs: now - balancerSnapshot.updatedAt,
          maxMs: config.balancerStaleMs,
        },
        "snapshot da carteira desatualizado — fail-open neste ciclo (balanceado/imediato)",
      );
    } else if (balancerSnapshot.totalValue <= 0) {
      logger.warn(
        { tick: tickN, totalValue: balancerSnapshot.totalValue },
        "banca <= 0 — fail-open neste ciclo (balanceado/imediato)",
      );
    } else {
      snapshotUsable = true;
    }
    balancerActiveThisTick = config.balancerEnabled && snapshotUsable;
    immediateActiveThisTick = config.immediateMarketsEnabled && snapshotUsable;
    if (balancerActiveThisTick) {
      logger.info(
        {
          tick: tickN,
          bankroll: balancerSnapshot!.totalValue,
          capMarketPct: config.balancerCapMarketPct,
          capTraderPct: config.balancerCapTraderPct,
          capGlobalPct: config.balancerCapGlobalPct,
          layer2: config.balancerLayer2Enabled,
        },
        "modo balanceado ativo neste ciclo",
      );
    }
    if (immediateActiveThisTick) {
      logger.info(
        {
          tick: tickN,
          bankroll: balancerSnapshot!.totalValue,
          pctFreeCash: config.immediateMarketsPctFreeCash,
          ttlMin: config.immediateMarketsTtlMin,
          idleHours: config.immediateMarketsIdleHours,
          reserveActive: computeReserveActive(lastImmediateSignalMs, now, config.immediateMarketsIdleHours),
        },
        "mercados imediatos ativos neste ciclo",
      );
    }
  }
  const layer2ActiveThisTick = balancerActiveThisTick && config.balancerLayer2Enabled;

  // Pré-aquece o cache de endDate das posições abertas (botShares > 0) uma vez por tick,
  // para a agregação por bucket (imediato vs normal) enxergar a exposição já mantida —
  // getCachedMarketDate é só-leitura. Slug sem data cacheada cai em "unknown" (fail-open).
  if (immediateActiveThisTick) {
    const openSlugs = Object.entries(positions)
      .filter(([, rec]) => rec.botShares > 0)
      .map(([key]) => key.split("::")[1])
      .filter((s): s is string => Boolean(s));
    if (openSlugs.length) {
      try {
        await ensureMarketEndDates(openSlugs);
      } catch (err) {
        logger.warn(
          { err: String(err) },
          "mercados imediatos: falha ao pré-carregar endDates das posições (agregação por duração em fail-open)",
        );
      }
    }
  }

  // Fetch das activities é leitura idempotente e independente por trader → paralelizamos só
  // a DESCOBERTA (allSettled preserva a ordem do array de entrada). O processamento abaixo
  // segue SERIAL e na mesma ordem: handleTradeEvent muta seen/positions e depende da ordem
  // (short-circuit skipBuysReason) — paralelizar escritas de dinheiro real seria inseguro.
  const fetchResults = await Promise.allSettled(
    topTraders.map((t) => fetchTraderTrades(t.wallet, 25)),
  );

  for (let i = 0; i < topTraders.length; i++) {
    const trader = topTraders[i]!;
    const fetched = fetchResults[i]!;
    if (fetched.status === "rejected") {
      logger.error(
        { trader: trader.wallet, err: String(fetched.reason) },
        "falha ao buscar trades",
      );
      continue;
    }
    const trades = fetched.value;

    if (bootstrap) {
      // marca tudo como visto, sem copiar; também semeia traderShares via positions
      for (const t of trades) {
        seen = markSeen(seen, trader.wallet, t.id);
      }
      try {
        const traderPos = await fetchTraderPositions(trader.wallet);
        for (const p of traderPos) {
          const k = positionKey(trader.wallet, p.slug, p.outcome);
          positions = upsertPosition(positions, k, { traderShares: p.shares });
        }
      } catch (err) {
        logger.warn(
          { trader: trader.wallet, err: String(err) },
          "inicialização: falha ao buscar posições (ignorável)",
        );
      }
      continue;
    }

    // ordena por timestamp ascendente
    const fresh = trades
      .filter((t) => !hasSeen(seen, trader.wallet, t.id))
      .sort((a, b) => a.ts.localeCompare(b.ts));

    if (fresh.length === 0) continue;

    logger.info({ trader: trader.wallet, fresh: fresh.length }, "novos trades detectados");

    // Pré-aquece cache de endDate dos BUYs frescos deste trader. Cache 6h é
    // compartilhado com o dashboard e entre traders/ticks — 1 call por slug novo.
    // Imediatos também precisa do endDate (classificação + bypass da blocklist).
    if (config.maxMarketDurationDays > 0 || config.immediateMarketsEnabled) {
      const buySlugs = fresh.filter((t) => t.side === "buy").map((t) => t.slug);
      if (buySlugs.length) {
        try {
          await ensureMarketEndDates(buySlugs);
        } catch (err) {
          logger.warn(
            { err: String(err), trader: trader.wallet },
            "falha ao pré-carregar endDates (filtro vai operar em fail-close)",
          );
        }
      }
    }

    // Camada 2 do modo balanceado: garante targets do trader no cache antes
    // de processar os BUYs frescos. Só roda se layer2 ativo neste tick E o
    // trader tem pelo menos uma BUY fresca (não vale gastar uma chamada de
    // bullpen pra trader que só fez SELL/sem trades).
    let traderTargets: TraderTargets | null = null;
    if (layer2ActiveThisTick && balancerSnapshot && fresh.some((t) => t.side === "buy")) {
      const traderKey = trader.wallet.toLowerCase();
      const cached = traderTargetsCache.get(traderKey);
      const stale =
        !cached ||
        tickN - cached.refreshedAtTick >= config.balancerTargetRefreshEveryNTicks;
      if (stale) {
        try {
          const portfolio = await fetchTraderPositions(trader.wallet);
          const targets = computeTraderTargets(
            portfolio,
            balancerSnapshot.totalValue,
            config.balancerCapMarketPct,
            config.balancerCapTraderPct,
          );
          traderTargetsCache.set(traderKey, { targets, refreshedAtTick: tickN });
          traderTargets = targets;
        } catch (err) {
          logger.warn(
            { trader: trader.wallet, err: String(err) },
            "modo balanceado camada 2: falha ao carregar portfolio — usando cache anterior se houver",
          );
          traderTargets = cached?.targets ?? null;
        }
      } else {
        traderTargets = cached!.targets;
      }
    }

    const ctx: CopyContext = { positions, skipBuysReason: tickSkipBuysReason };
    for (const t of fresh) {
      // Imediatos: se a regra ON classifica este mercado como imediato, a blocklist
      // (ex.: updown-5m/15m) é ignorada seletivamente neste trade — senão os
      // mercados-alvo morreriam no filtro. Mercado não-cacheado → "unknown" → sem bypass.
      const bypassBlocklist =
        config.immediateMarketsEnabled &&
        classifyMarket(
          t.slug,
          getCachedMarketDate(t.slug)?.endDateIso ?? null,
          Date.now(),
          config.immediateMarketsTtlMin,
        ) === "immediate";
      const decision = shouldSkipTrade(t, { bypassBlocklist });
      if (decision) {
        logger.info(
          {
            trader: trader.wallet,
            tradeId: t.id,
            slug: t.slug,
            side: t.side,
            reason: decision.reason,
            persistSeen: decision.persist,
          },
          "trade filtrado",
        );
        if (decision.persist) seen = markSeen(seen, trader.wallet, t.id);
        continue;
      }
      if (t.side === "buy" && ctx.skipBuysReason) {
        logEvent(
          "info",
          "buy_skipped",
          { trader: trader.wallet, tradeId: t.id, slug: t.slug, reason: ctx.skipBuysReason },
          "COMPRA pulada (short-circuit do ciclo)",
        );
        // não marca seen — vai tentar de novo no próximo tick quando o flag resetar
        continue;
      }
      // Mercados imediatos — decide o track e o tamanho-base ANTES do balanceador (que,
      // se ON, aplica seus caps por cima). Só para BUYs e só se ativo neste tick. Quando
      // a regra não toca neste BUY, effectiveDesiredUsd segue == copyAmountUsd (histórico).
      let effectiveDesiredUsd = config.copyAmountUsd;
      if (t.side === "buy" && immediateActiveThisTick && balancerSnapshot) {
        const now = Date.now();
        const marketClass = classifyMarket(
          t.slug,
          getCachedMarketDate(t.slug)?.endDateIso ?? null,
          now,
          config.immediateMarketsTtlMin,
        );
        // Sinal de stalkeado em mercado curto: arma/renova a reserva mesmo que o cap
        // bloqueie ESTE buy — é o sinal, não a execução, que mantém a reserva ativa.
        if (marketClass === "immediate") lastImmediateSignalMs = now;
        const reserveActive = computeReserveActive(
          lastImmediateSignalMs,
          now,
          config.immediateMarketsIdleHours,
        );
        // recalc por BUY (positions muta dentro do for, como o balanceador faz).
        const buckets = aggregateExposureByBucket(
          positions,
          (slug) => getCachedMarketDate(slug)?.endDateIso ?? null,
          now,
          config.immediateMarketsTtlMin,
        );
        const decision = checkImmediateBuy({
          cfg: {
            enabled: config.immediateMarketsEnabled,
            pctFreeCash: config.immediateMarketsPctFreeCash,
            ttlMin: config.immediateMarketsTtlMin,
            idleHours: config.immediateMarketsIdleHours,
          },
          bankrollUsd: balancerSnapshot.totalValue,
          immediateExposureUsd: buckets.immediateUsd,
          normalExposureUsd: buckets.normalUsd,
          desiredUsd: config.copyAmountUsd,
          marketClass,
          reserveActive,
        });
        if (decision.track === "skip") {
          logEvent(
            "info",
            "buy_skipped",
            {
              trader: trader.wallet,
              tradeId: t.id,
              slug: t.slug,
              outcome: t.outcome,
              reason: decision.reason,
            },
            "COMPRA pulada (mercados imediatos)",
          );
          // marca seen — o cap/free-cash não some no próximo tick; reprocessar seria ruído.
          seen = markSeen(seen, trader.wallet, t.id);
          continue;
        }
        effectiveDesiredUsd = decision.sizeUsd;
        logger.info(
          {
            trader: trader.wallet,
            slug: t.slug,
            track: decision.track,
            sizeUsd: decision.sizeUsd,
            reserveActive,
            immediateUsd: buckets.immediateUsd,
            normalUsd: buckets.normalUsd,
          },
          "mercados imediatos: COMPRA classificada",
        );
      }

      // Modo balanceado — só para BUYs e só se ativo neste tick. Caso contrário
      // este bloco inteiro é pulado, e o fluxo abaixo segue idêntico ao de hoje.
      if (t.side === "buy" && balancerActiveThisTick && balancerSnapshot) {
        // exposures recalculado a cada BUY: positions muta dentro do for, então
        // o BUY N vê o efeito acumulado dos BUYs 1..N-1 deste mesmo tick.
        const exposures = aggregateExposures(positions);
        // Camada 2: target USD para este mercado se o trader tem a posição
        // mapeada no portfolio. Trader sem essa posição → target indefinido →
        // só camada 1 vale (limMarket original prevalece).
        const targetForMarket = traderTargets
          ? traderTargets.get(`${t.slug}::${t.outcome}`) ?? null
          : null;
        const decision = checkAndSizeBuy({
          desiredUsd: effectiveDesiredUsd,
          trader: trader.wallet,
          slug: t.slug,
          outcome: t.outcome,
          exposures,
          caps: {
            bankrollUsd: balancerSnapshot.totalValue,
            capMarketPct: config.balancerCapMarketPct,
            capTraderPct: config.balancerCapTraderPct,
            capGlobalPct: config.balancerCapGlobalPct,
          },
          targetForMarket,
        });
        if (decision.kind === "skip") {
          logEvent(
            "info",
            "buy_skipped",
            {
              trader: trader.wallet,
              tradeId: t.id,
              slug: t.slug,
              outcome: t.outcome,
              reason: decision.reason,
            },
            "COMPRA pulada (modo balanceado)",
          );
          // marca seen — o cap não vai sumir no próximo tick; reprocessar seria barulho.
          seen = markSeen(seen, trader.wallet, t.id);
          continue;
        }
        // execute (full ou scaled): seta override para o handleBuy consumir.
        ctx.overrideBuySizeUsd = decision.sizeUsd;
        if (decision.reason === "scaled") {
          logger.info(
            {
              trader: trader.wallet,
              slug: t.slug,
              outcome: t.outcome,
              desiredUsd: config.copyAmountUsd,
              sizedUsd: decision.sizeUsd,
            },
            "COMPRA escalada (modo balanceado)",
          );
        }
      }
      try {
        positions = await handleTradeEvent(ctx, trader.wallet, t);
        ctx.positions = positions;
      } catch (err) {
        logger.error(
          { err: String(err), tradeId: t.id },
          "erro inesperado em handleTradeEvent",
        );
      }
      seen = markSeen(seen, trader.wallet, t.id);
    }
    // propaga skipBuysReason recém-setado para o próximo trader deste tick
    if (ctx.skipBuysReason && !tickSkipBuysReason) {
      tickSkipBuysReason = ctx.skipBuysReason;
    }
  }

  await Promise.all([saveSeen(seen), savePositions(positions)]);

  // Persiste o estado da reserva só se um sinal imediato chegou neste tick (fail-open
  // no sink — derivado, não-dinheiro; não pode travar o tick por um blip de DB).
  if (
    config.immediateMarketsEnabled &&
    lastImmediateSignalMs !== null &&
    lastImmediateSignalMs !== immediateSignalBefore
  ) {
    await saveImmediateSignalMs(lastImmediateSignalMs);
  }

  try {
    const stats = await computeStats();
    await appendPnlSnapshot({
      ts: new Date().toISOString(),
      realizedPnl: stats.realizedPnl,
    });
  } catch (err) {
    logger.warn({ err: String(err) }, "pnl-history: falha ao gravar snapshot (ignorando)");
  }

  if (tickN > 0 && tickN % config.redeemEveryNTicks === 0) {
    logger.info({ tick: tickN }, "executando resgate de posições");
    await runRedeemer();
    // Mesma cadência: registra no ledger as posições que resolveram perdendo (zumbis a
    // zero que o resgate nunca vê). Sem isto o realizedPnl ficaria menos negativo que a
    // realidade entre backfills. Falha não derruba o tick (loga e segue).
    await runLossSweep();
    // Ainda na mesma cadência (e DEPOIS do lossSweep, que pode ter gravado novos fechamentos
    // = evidência fresca): flipa buys 'unknown' → 'filled' quando a condição tem posição
    // on-chain aberta OU fechamento no ledger. Corrige o backlog de unknowns que congelavam
    // buysFilled/volume/executedTrades. Não toca P&L. Loga e segue se falhar.
    await runFillReconciler();
  }

  // ÚLTIMO passo do tick: poda das tabelas-log. Depois do saveSeen (:Promise.all acima) e
  // do bloco de resgate — nada re-grava `seen` daqui pra frente, então a poda converge.
  await maybePruneLogs(Date.now());

  const seenSnapshot = seen as SeenMap;
  logger.info(
    {
      tick: tickN,
      tookMs: Date.now() - startedAt,
      seenTraders: Object.keys(seenSnapshot).length,
    },
    "fim do ciclo",
  );
}
