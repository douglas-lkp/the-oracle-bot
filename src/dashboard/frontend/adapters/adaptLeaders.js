// /api/leaders → TRADERS[]
//
// O design espera handle/short/pnl/winrate. O backend devolve wallet (lowercase),
// pnlRealizedUsd e tradesCopied. winrate por trader não é exposto hoje — devolvemos null.

export function adaptLeaders(raw) {
  const list = Array.isArray(raw?.leaders) ? raw.leaders : [];
  const items = list.map((l) => {
    const wallet = l.wallet || "";
    const short = wallet.length >= 10 ? `${wallet.slice(0, 6)}…${wallet.slice(-4)}` : wallet;
    return {
      handle: wallet,
      short,
      pnl: typeof l.pnlRealizedUsd === "number" ? l.pnlRealizedUsd : 0,
      winrate: null,
      tradesCopied: l.tradesCopied ?? 0,
      marketsHeld: l.marketsHeld ?? 0,
      effective: !!l.effective,
    };
  });
  return {
    items,
    total: raw?.total ?? items.length,
    effectiveTotal: raw?.effectiveTotal ?? items.filter((i) => i.effective).length,
  };
}
