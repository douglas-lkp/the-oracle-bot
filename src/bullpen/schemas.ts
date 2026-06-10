import { z } from "zod";

export const leaderboardEntrySchema = z.object({
  wallet_address: z.string(),
  display_name: z.string().nullable().optional(),
  rank: z.number().int().optional(),
  realized_pnl_7d: z.number().optional(),
  realized_pnl_30d: z.number().optional(),
  volume_7d: z.number().optional(),
  volume_30d: z.number().optional(),
  copyability_score: z.number().optional(),
  copyability_tier: z.string().optional(),
  is_bot: z.boolean().optional(),
  is_farmer: z.boolean().optional(),
  is_whale: z.boolean().optional(),
  trading_style: z.string().optional(),
  // Sinais de qualidade adicionais que a Bullpen já devolve no payload do leaderboard
  // (confirmado ao vivo): usados pelo filtro de seleção (src/bot/leaderboard.ts) SEM
  // chamada extra. profit_factor < 1 e risk_tier="degen" marcam fontes -EV.
  profit_factor: z.number().optional(),
  risk_tier: z.string().optional(),
});

export const leaderboardResponseSchema = z.object({
  leaderboard: z.array(leaderboardEntrySchema),
});

export type LeaderboardEntry = z.infer<typeof leaderboardEntrySchema>;

export const activityEntrySchema = z.object({
  transaction_hash: z.string(),
  timestamp: z.string(),
  slug: z.string(),
  outcome: z.string(),
  side: z.enum(["BUY", "SELL"]),
  size: z.number(),
  usdc_size: z.number(),
  price: z.number(),
  condition_id: z.string(),
  event_slug: z.string().optional(),
  title: z.string().optional(),
  asset: z.string().optional(),
  type: z.string().optional(),
  proxy_wallet: z.string().optional(),
});

export const activityResponseSchema = z.object({
  activities: z.array(activityEntrySchema),
});

export type ActivityEntry = z.infer<typeof activityEntrySchema>;

export const positionSchema = z.object({
  slug: z.string(),
  outcome: z.string(),
  shares: z.number(),
  avg_price: z.number().optional(),
  current_price: z.number().optional(),
  condition_id: z.string(),
  redeemable: z.boolean().optional(),
  unrealized_pnl: z.number().optional(),
  market: z.string().optional(),
  asset: z.string().optional(),
  negative_risk: z.boolean().optional(),
});

export const positionsResponseSchema = z.object({
  positions: z.array(positionSchema),
  summary: z
    .object({
      // Metadata agregada — a Bullpen manda `null` arbitrário em campos agregados
      // (visto em `total_trades` e `win_rate`). Como o consumo já é defensivo (`?? null`)
      // e um null aqui NÃO pode invalidar a leitura inteira da carteira, todos os
      // numéricos do summary são nullable. As posições seguem estritas.
      active_count: z.number().nullable().optional(),
      cash_balance: z.number().nullable().optional(),
      realized_pnl: z.number().nullable().optional(),
      redeemable_count: z.number().nullable().optional(),
      redeemable_value: z.number().nullable().optional(),
      total_trades: z.number().nullable().optional(),
      total_value: z.number().nullable().optional(),
      unrealized_pnl: z.number().nullable().optional(),
      wallet_value: z.number().nullable().optional(),
      win_rate: z.number().nullable().optional(),
    })
    .partial()
    .optional(),
});

export type Position = z.infer<typeof positionSchema>;

// `polymarket market <slug>` — só os campos que usamos. O `category`/`tags` do
// market vêm null; a taxonomia real está no evento (ver eventDetailsSchema), por
// isso captamos só o slug do evento aqui. passthrough() tolera o resto do payload.
const marketEventRefSchema = z
  .object({ slug: z.string().nullable().optional() })
  .passthrough();

export const marketDetailsSchema = z
  .object({
    slug: z.string().optional(),
    endDateIso: z.string().nullable().optional(),
    endDate: z.string().nullable().optional(),
    events: z.array(marketEventRefSchema).nullable().optional(),
  })
  .passthrough();

export type MarketDetails = z.infer<typeof marketDetailsSchema>;

// `polymarket event <eventSlug>` — só `tags`, que carrega a taxonomia de categoria
// (ex.: ["Soccer","Sports","FIFA World Cup",...]). passthrough() tolera o resto.
export const eventDetailsSchema = z
  .object({
    slug: z.string().optional(),
    tags: z.array(z.string()).nullable().optional(),
  })
  .passthrough();

export type EventDetails = z.infer<typeof eventDetailsSchema>;

export const discoverTraderSchema = z.object({
  id: z.string(),
  title: z.string().optional(),
  volume: z.number().optional(),
});

export const discoverTradersResponseSchema = z.object({
  lens: z.string().optional(),
  events: z.array(discoverTraderSchema),
});

export type DiscoverTrader = z.infer<typeof discoverTraderSchema>;

export const buyResponseSchema = z.unknown();
export const sellResponseSchema = z.unknown();
export const redeemResponseSchema = z.unknown();
export const wrapResponseSchema = z.unknown();

// `polymarket wallet-stats <addr> --output json` — shape varia entre versões/seções
// (returns/risk/activity/reputation, chaves snake_case). Mantemos cru (z.unknown) e
// extraímos defensivamente o que o filtro de seleção usa (Sharpe) por busca de chave —
// o leaderboard já entrega copyability/profit_factor/risk_tier, então o wallet-stats só
// é chamado quando o operador liga o gate de Sharpe (SELECTION_USE_WALLET_STATS).
export const walletStatsResponseSchema = z.unknown();

// `polymarket preflight` — só os campos que o auto-wrap usa. passthrough() tolera o
// resto do payload (que é grande e varia entre versões).
export const preflightResponseSchema = z
  .object({
    balance: z.union([z.string(), z.number()]).optional(), // pUSD
    // USDC.e não-wrapped em MICROS (inteiro raw com 6 decimais, ex.: "5833722" =
    // 5.833722 USDC.e). Consumidor único: src/bot/wrapper.ts — divide por 1e6 antes
    // de passar pro `bullpen polymarket wrap`, que espera USD decimal.
    usdc_e_balance: z.union([z.string(), z.number()]).optional(),
    approvals_ok: z.boolean().optional(),
    wallet_address: z.string().optional(),
    wallet_enumeration: z
      .object({ active_eoa: z.string().optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();

export type PreflightResponse = z.infer<typeof preflightResponseSchema>;
