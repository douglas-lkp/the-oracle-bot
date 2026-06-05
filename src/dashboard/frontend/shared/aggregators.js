// Categorização, agregadores e séries sintéticas — portados do handoff.

export function categorizeMarket(market) {
  const m = (market || "").toLowerCase();
  if (/(nba|nfl|mlb|nhl|fifa|world cup|spurs|thunder|wnba|liberty|atp|navarro|psg|paris saint|spread|over\/under|o\/u|hurricanes|portlandfire|liberty|atlanta|paraguay|qatar|jordan|algeria|portugal|curaçao|curacao|tennis|soccer)/i.test(m)) return "sports";
  if (/(trump|election|biden|harris|congress|senate|democrat|republican|president|gop|dnc)/i.test(m)) return "politics";
  if (/(btc|bitcoin|eth|ethereum|sol|solana|crypto|coin|halving)/i.test(m)) return "crypto";
  if (/(grammy|oscar|emmy|cannes|netflix|spotify|movie|chart)/i.test(m)) return "culture";
  if (/(fed|cpi|gdp|inflation|recession|earnings|tesla|nvidia|aapl|stock)/i.test(m)) return "business";
  if (/(nato|article 5|war|china|russia|israel|ukraine)/i.test(m)) return "world";
  return "sports";
}

export function aggregateByCategory(positions) {
  const m = new Map();
  positions.forEach((p) => {
    const key = p.category || "sports";
    if (!m.has(key)) m.set(key, { key, count: 0, value: 0, invested: 0, pnl: 0 });
    const e = m.get(key);
    e.count += 1;
    e.value += p.currentValue;
    e.invested += p.invested;
    e.pnl += p.pnl;
  });
  return Array.from(m.values()).sort((a, b) => b.value - a.value);
}

export function bucketByExpiry(positions, now) {
  const buckets = {
    "≤ 24h": { label: "≤ 24h", value: 0, count: 0 },
    "1–7d": { label: "1–7d", value: 0, count: 0 },
    "7–30d": { label: "7–30d", value: 0, count: 0 },
    "30–90d": { label: "30–90d", value: 0, count: 0 },
    "> 90d": { label: "> 90d", value: 0, count: 0 },
  };
  positions.forEach((p) => {
    if (!p.expires) return;
    const s = Math.max(0, (p.expires - now) / 1000);
    let bucket;
    if (s <= 86400) bucket = "≤ 24h";
    else if (s <= 7 * 86400) bucket = "1–7d";
    else if (s <= 30 * 86400) bucket = "7–30d";
    else if (s <= 90 * 86400) bucket = "30–90d";
    else bucket = "> 90d";
    buckets[bucket].value += p.currentValue;
    buckets[bucket].count += 1;
  });
  return Object.values(buckets);
}

// Histograma de mirrors por hora (últimas N horas) a partir dos eventos /api/activity.
// Eventos com msg começando em "copiando COMPRA/VENDA" contam como espelhamento.
export function mirrorHistogramFromEvents(events, hours = 24, now = Date.now()) {
  const out = new Array(hours).fill(0);
  if (!Array.isArray(events)) return out;
  const cutoff = now - hours * 3600 * 1000;
  for (const ev of events) {
    const msg = typeof ev?.msg === "string" ? ev.msg : "";
    if (!msg.startsWith("copiando COMPRA") && !msg.startsWith("copiando VENDA")) continue;
    const t = typeof ev.time === "number" ? ev.time : Date.parse(ev.time ?? "");
    if (!Number.isFinite(t) || t < cutoff) continue;
    const hoursAgo = Math.floor((now - t) / (3600 * 1000));
    const bucket = hours - 1 - hoursAgo;
    if (bucket >= 0 && bucket < hours) out[bucket] += 1;
  }
  return out;
}

export const CATEGORY_PALETTE = {
  sports: "var(--c-sports)",
  politics: "var(--c-politics)",
  crypto: "var(--c-crypto)",
  culture: "var(--c-culture)",
  business: "var(--c-business)",
  world: "var(--c-world)",
};

export const CATEGORY_LABEL = {
  sports: "Desporto",
  politics: "Política",
  crypto: "Cripto",
  culture: "Cultura",
  business: "Negócios",
  world: "Mundo",
};
