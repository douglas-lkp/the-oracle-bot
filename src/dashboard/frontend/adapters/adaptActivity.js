import { mirrorHistogramFromEvents } from "../shared/aggregators.js";

// /api/activity → { events[], histogram24h: number[24], mirrorsCount }
//
// Eventos vêm do log do bot: matches em "copiando COMPRA"/"copiando VENDA"
// representam tentativas de espelhamento. Total = count desses no payload.

export function adaptActivity(raw, _prev, now = Date.now()) {
  const events = Array.isArray(raw?.events) ? raw.events : [];
  const mirrors = events.filter((e) => {
    const msg = typeof e?.msg === "string" ? e.msg : "";
    return msg.startsWith("copiando COMPRA") || msg.startsWith("copiando VENDA");
  });
  return {
    events,
    histogram24h: mirrorHistogramFromEvents(events, 24, now),
    mirrorsCount: mirrors.length,
  };
}
