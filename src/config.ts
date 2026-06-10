import "dotenv/config";
import path from "node:path";

function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  if (Number.isNaN(n)) throw new Error(`Variável de ambiente ${name} não é um número: ${v}`);
  return n;
}

function str(name: string, fallback: string): string {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
}

function bool(name: string, fallback: boolean): boolean {
  const v = process.env[name];
  if (v === undefined || v === "") return fallback;
  return v === "1" || v.toLowerCase() === "true";
}

const dataDir = path.resolve(str("DATA_DIR", "./data"));

export const config = {
  bullpenBin: process.env.BULLPEN_BIN ?? "",
  // Modo read-only: a CLI Bullpen bloqueia todo comando mutating globalmente quando
  // BULLPEN_READ_ONLY está setado. Espelhamos a flag aqui para um guard redundante no
  // nosso código (src/bullpen/exec.ts) — defesa em profundidade, não depender só da CLI
  // externa — e para a badge SANDBOX do dashboard.
  bullpenReadOnly: bool("BULLPEN_READ_ONLY", false),
  pollIntervalMs: num("POLL_INTERVAL_MS", 30_000),
  copyAmountUsd: num("COPY_AMOUNT_USD", 1),
  topNTraders: num("TOP_N_TRADERS", 10),
  leaderboardPeriod: str("LEADERBOARD_PERIOD", "7d"),

  // Filtro de QUALIDADE da seleção (opt-in). OFF (default) = universo = top-N por P&L-7d
  // puro, idêntico ao histórico. Quando ON, descarta da seleção (antes do .slice top-N) os
  // traders cujos sinais da Bullpen indicam -EV/bot. Filosofia fail-open: só exclui quando
  // há EVIDÊNCIA positiva de ruim (sinal presente e abaixo do limiar); sinal ausente NUNCA
  // exclui — não esvazia o universo por falta de dado. A maioria dos sinais já vem no payload
  // do leaderboard (custo zero); só o Sharpe exige wallet-stats por trader (gate separado).
  selectionFilterEnabled: bool("SELECTION_FILTER_ENABLED", false),
  selectionExcludeBot: bool("SELECTION_EXCLUDE_BOT", true),
  selectionExcludeFarmer: bool("SELECTION_EXCLUDE_FARMER", true),
  // copyability_tier em denylist (CSV, case-insensitive). "" desativa o critério.
  selectionTierDenylist: str("SELECTION_TIER_DENYLIST", "bot,not_recommended"),
  // risk_tier em denylist (CSV, case-insensitive). "" desativa. Ex.: "degen".
  selectionRiskDenylist: str("SELECTION_RISK_DENYLIST", ""),
  // copyability_score mínimo. 0 desativa o critério.
  selectionMinCopyabilityScore: num("SELECTION_MIN_COPYABILITY_SCORE", 0),
  // profit_factor mínimo (já vem do leaderboard). 0 desativa. Ex.: 1 corta PF<1.
  selectionMinProfitFactor: num("SELECTION_MIN_PROFIT_FACTOR", 0),
  // Enriquecimento RICO: liga a chamada wallet-stats por trader p/ filtrar por Sharpe.
  // OFF (default) → só os sinais do leaderboard. Custa 1 chamada/trader, cacheada N ticks.
  selectionUseWalletStats: bool("SELECTION_USE_WALLET_STATS", false),
  // Sharpe mínimo (via wallet-stats). Só aplica se selectionUseWalletStats. Sharpe ausente
  // → fail-open (não exclui). Ex.: 0 corta Sharpe negativo.
  selectionMinSharpe: num("SELECTION_MIN_SHARPE", 0),
  selectionWalletStatsRefreshEveryNTicks: num("SELECTION_WALLET_STATS_REFRESH_EVERY_N_TICKS", 20),
  redeemEveryNTicks: num("REDEEM_EVERY_N_TICKS", 20),
  // Após N falhas consecutivas, uma condição entra na skip-list e deixa de ser
  // resgatada por um tempo (evita que uma condição quebrada — ex.: "market not found
  // in Gamma" — envenene todo ciclo de resgate). O skip não é permanente: após
  // redeemSkipCooldownMs, libera UMA nova tentativa automaticamente. Limpe
  // data/redeem-skip.json para forçar retry imediato.
  redeemMaxAttempts: num("REDEEM_MAX_ATTEMPTS", 5),
  // Cooldown da skip-list: uma condição que atingiu redeemMaxAttempts volta a ser
  // retentada após este tempo (ms), em vez de ficar presa para sempre. Sem isso uma
  // falha transitória (ex.: lag de indexação) viraria skip permanente. Default 6h.
  redeemSkipCooldownMs: num("REDEEM_SKIP_COOLDOWN_MS", 6 * 60 * 60 * 1000),
  // Auto-wrap: a cada tick, se houver >= este valor de USDC.e não-wrapped (ex.: proceeds
  // de resgate), o bot wrapa em pUSD antes dos buys. Senão o capital fica parado e os
  // buys falham com "Insufficient pUSD; wrap required". 0 = desativa o auto-wrap.
  wrapMinUsd: num("WRAP_MIN_USD", 1),
  // Frequência do preflight do auto-wrap. O preflight é um subprocesso (~caro) que rodava
  // TODO tick no caminho crítico antes dos buys. O wrap só importa quando há USDC.e parado,
  // que surge sobretudo após um resgate — esse caso é coberto SEMPRE (o tick logo após um
  // redeem dispara um wrap, independente deste valor). Este N controla os wraps *periódicos*
  // que pegam aportes manuais de USDC.e feitos fora do ciclo de resgate. Trade-off: com N
  // alto + aporte manual, o wrap pode atrasar até N ticks (buys falham com "Insufficient
  // pUSD" nesse intervalo, mas o short-circuit só pula os buys do tick — não quebra). 1 =
  // wrap todo tick (comportamento antigo).
  wrapEveryNTicks: num("WRAP_EVERY_N_TICKS", 10),

  // Filtros: descarta trades cujo timestamp é mais velho que X ms (mercados de 5min/15min
  // já expiraram quando o bot chega neles). 0 = sem filtro.
  maxTradeAgeMs: num("MAX_TRADE_AGE_MS", 5 * 60 * 1000),
  // Filtros: descarta slugs contendo qualquer destes (case-insensitive, separados por vírgula).
  // Padrão: mercados ultra-rápidos updown de cripto.
  skipSlugContains: str("SKIP_SLUG_CONTAINS", "updown-5m,updown-15m"),
  // Filtro: descarta BUYs cujo mercado vence depois de N dias. 0 = sem filtro.
  // Default 2 dias (48h) — capital roda rápido em vez de ficar preso semanas.
  maxMarketDurationDays: num("MAX_MARKET_DURATION_DAYS", 2),

  // Modo balanceado (opt-in). Quando OFF (default), o bot copia cada trade com
  // copyAmountUsd fixo, igual ao comportamento histórico — nenhuma lógica nova
  // entra no caminho crítico. Quando ON, antes de cada BUY o balancer agrega
  // exposições atuais (por mercado, por trader, global) e decide executar /
  // escalar para baixo / pular conforme caps em % do bankroll.
  balancerEnabled: bool("BALANCER_ENABLED", false),
  balancerCapMarketPct: num("BALANCER_CAP_MARKET_PCT", 5),
  balancerCapTraderPct: num("BALANCER_CAP_TRADER_PCT", 15),
  balancerCapGlobalPct: num("BALANCER_CAP_GLOBAL_PCT", 80),
  // Idade máxima do wallet-snapshot.json antes de tratar como stale → balancer
  // entra em fail-open (pula apenas neste tick, BUYs prosseguem como hoje).
  balancerStaleMs: num("BALANCER_STALE_MS", 300_000),
  // Camada 2 do modo balanceado (opt-in dentro do opt-in). Quando ON além de
  // balancerEnabled, antes de cada BUY o bot busca o portfolio atual do trader e
  // calcula um teto adicional por mercado proporcional ao peso da posição no
  // portfolio dele. Sem balancerEnabled, este toggle não tem efeito.
  balancerLayer2Enabled: bool("BALANCER_LAYER2_ENABLED", false),
  // Refresh do cache de targets por trader: a cada N ticks o bot rebusca o
  // portfolio. Default 20 → ~10min com pollIntervalMs=30s. Cache evita custo
  // de fetchTraderPositions a cada BUY.
  balancerTargetRefreshEveryNTicks: num("BALANCER_TARGET_REFRESH_EVERY_N_TICKS", 20),

  // Mercados imediatos (opt-in, ortogonal ao balanceado). Quando ON, reserva
  // immediateMarketsPctFreeCash% da banca para BUYs em mercados de vencimento curto
  // (≤ immediateMarketsTtlMin minutos) e impede o track normal de invadir essa reserva.
  // A reserva fica ativa enquanto um stalkeado opera em mercado curto; após
  // immediateMarketsIdleHours sem sinal, é liberada e o normal volta a 100% do free cash.
  // OFF (default) = nenhuma lógica nova entra no caminho crítico do tick.
  immediateMarketsEnabled: bool("IMMEDIATE_MARKETS_ENABLED", false),
  immediateMarketsPctFreeCash: num("IMMEDIATE_MARKETS_PCT_FREE_CASH", 20),
  immediateMarketsTtlMin: num("IMMEDIATE_MARKETS_TTL_MIN", 120),
  immediateMarketsIdleHours: num("IMMEDIATE_MARKETS_IDLE_HOURS", 2),

  // Persistir trades falhados (buy/sell que não executaram) na tabela `operations`.
  // Default OFF: falhas não têm impacto em P&L/KPIs e dominavam a tabela. Mesmo OFF,
  // a falha continua auditada em bot_events (aba Atividade). Toggle no painel (Jack In).
  logFailedTrades: bool("LOG_FAILED_TRADES", false),

  // Poda das tabelas-log que crescem sem retenção (bot_events por idade, seen por
  // contagem/trader). Roda DENTRO do loop, ~1×/dia, ancorada em tempo real (≥
  // pruneIntervalHours desde a última poda; marcador em memória → também dispara no boot).
  // Default OFF (opt-in): a poda roda DELETE no caminho do loop — ligar só após validar no
  // DB de dev. Ver docs/plans/poda-tabelas-log.md.
  pruneEnabled: bool("PRUNE_ENABLED", false),
  // bot_events: reter por IDADE. Observabilidade — nenhum KPI/P&L lê a tabela; o feed
  // (/api/activity) só mostra as ≤200 mais recentes, então a retenção é invisível a ele.
  botEventsRetentionDays: num("BOT_EVENTS_RETENTION_DAYS", 30),
  // seen: reter por CONTAGEM/trader. ⚠ money-safe: pruneSeenByCount clampa ao piso da
  // janela de fetch (SEEN_MIN_RETENTION=25); 500 = folga 20×. Reter < janela duplicaria trade.
  seenRetentionPerTrader: num("SEEN_RETENTION_PER_TRADER", 500),
  pruneIntervalHours: num("PRUNE_INTERVAL_HOURS", 24),

  dataDir,
  // ⚠ Arquivos LEGADOS de estado/ledger — após o cutover DB-only (Fase 6), o runtime NÃO
  // lê nem escreve nestes. Permanecem como ENTRADA do backfill de migração único
  // (src/db/backfill.ts, `npm run db:backfill`), que importa arquivo→DB. Depois do backfill
  // podem ser arquivados. NÃO reintroduzir leitura/escrita destes no caminho do bot/painel.
  tradesFile: path.resolve(str("TRADES_FILE", path.join(dataDir, "trades.json"))),
  tradesJsonlFile: path.resolve(
    str("TRADES_JSONL_FILE", path.join(dataDir, "trades.jsonl")),
  ),
  pnlHistoryFile: path.resolve(
    str("PNL_HISTORY_FILE", path.join(dataDir, "pnl-history.jsonl")),
  ),
  seenStateFile: path.resolve(str("SEEN_STATE_FILE", path.join(dataDir, "seen.json"))),
  positionStateFile: path.resolve(
    str("POSITION_STATE_FILE", path.join(dataDir, "positions.json")),
  ),
  redeemSkipFile: path.resolve(
    str("REDEEM_SKIP_FILE", path.join(dataDir, "redeem-skip.json")),
  ),
  // Log operacional do pino (NÃO é ledger): segue em arquivo, fora da migração. Lido por
  // /api/log e seguido pelo process-manager.
  copybotLog: path.resolve(str("COPYBOT_LOG", path.join(dataDir, "copybot.log"))),

  dashboardPort: num("DASHBOARD_PORT", 3000),
  // Interface em que o dashboard escuta. Default 127.0.0.1 (só esta máquina) —
  // os endpoints controlam dinheiro real e NÃO têm autenticação. Só exponha em
  // 0.0.0.0 atrás de auth + TLS (reverse proxy) ou túnel SSH (ex.: VPS).
  dashboardHost: str("DASHBOARD_HOST", "127.0.0.1"),
  // Origens extras aceitas nos POSTs do painel além do loopback. CSV. Use quando
  // acessar via Tailnet/SSH-tunel com hostname custom (ex.: "http://oracle.ts.net:3000").
  // Os defaults (127.0.0.1/localhost/[::1] na porta do painel) são adicionados em runtime.
  dashboardAllowedOrigins: str("DASHBOARD_ALLOWED_ORIGINS", "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  // Enriquecimento de categoria do quadro "Composição da carteira" (chamadas extra
  // `polymarket event` no processo do dashboard, fora do caminho do buy). Válvula
  // p/ desligar todo esse tráfego: "off" → o front cai em "Outros". Default on.
  categoryEnrichment: str("CATEGORY_ENRICHMENT", "on") !== "off",
  logLevel: str("LOG_LEVEL", "info"),
  // Conexão MySQL — fonte ÚNICA de verdade (cutover DB-only). Segredos só via .env.
  db: {
    host: str("DB_HOST", "127.0.0.1"),
    port: num("DB_PORT", 3306),
    user: str("DB_USER", "oracle"),
    password: process.env.DB_PASSWORD ?? "",
    name: str("DB_NAME", "the_oracle_bot"),
    connectionLimit: num("DB_CONNECTION_LIMIT", 10),
  },
  // Varredura on-chain de depósitos (aporte) p/ o extrato. Tabela `deposits` +
  // job de 24h (src/db/deposits-scan.ts). A carteira de depósito vem do .env do
  // usuário (DEPOSIT_WALLET) — sem default versionado.
  deposits: {
    wallet: str("DEPOSIT_WALLET", "").toLowerCase(),
    rpcUrl: str("DEPOSITS_RPC_URL", "https://matic.drpc.org"),
    // USDC.e e pUSD na Polygon. O scanner conta só USDC.e
    // (pUSD recebido = wrap 1:1, não é aporte), mas mantemos ambos p/ referência.
    usdceContract: str("DEPOSITS_USDCE_CONTRACT", "0x2791bca1f2de4661ed88a30c99a7a9449aa84174").toLowerCase(),
    pusdContract: str("DEPOSITS_PUSD_CONTRACT", "0xc011a7e12a19f7b1f670d46f03b03f3342e82dfb").toLowerCase(),
    // Piso da varredura: configure DEPOSITS_START_BLOCK para o bloco logo após o
    // seu último depósito semeado, p/ o job não re-encontrar depósitos já semeados
    // (sem dupla contagem). Proceeds de resgate posteriores são barrados pela
    // denylist `internalFrom` abaixo, não pelo piso.
    startBlock: num("DEPOSITS_START_BLOCK", 87298091),
    // ⚠ Trava de segurança (dinheiro): contar proceeds reciclados como aporte
    // inflaria a banca (mesma família do viés de sobrevivência). Por isso o job
    // automático fica DESLIGADO por padrão — o operador roda `npm run scan:deposits`
    // (dry-run), valida as contrapartes, e só então liga este flag. Ver Riscos no
    // plano docs/plans/extrato-aba-5.md §B/§Riscos.
    scanEnabled: bool("DEPOSITS_SCAN_ENABLED", false),
    // Denylist de contrapartes INTERNAS (CSV, lowercase): transferências USDC.e
    // vindas destes endereços NÃO são aporte — são proceeds de resgate Polymarket
    // voltando como USDC.e. Preencha via DEPOSITS_INTERNAL_FROM após inspecionar o
    // dry-run (`npm run scan:deposits`): os endereços cujos envios batem (horário+
    // valor) com redeems do seu ledger entram aqui.
    internalFrom: str("DEPOSITS_INTERNAL_FROM", "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  },
} as const;

export type Config = typeof config;
