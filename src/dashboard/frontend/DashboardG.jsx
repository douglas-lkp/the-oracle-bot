import { useMemo, useState } from "react";
import {
  Donut, AreaChart, Histogram, Gauge,
} from "./shared/svg.jsx";
import {
  aggregateByCategory, bucketByExpiry,
  CATEGORY_PALETTE, CATEGORY_LABEL,
} from "./shared/aggregators.js";

const PNL_WINDOWS = ["1d", "7d", "30d", "ytd", "all"];
const PNL_WINDOW_LABEL = { "1d": "1D", "7d": "7D", "30d": "30D", "ytd": "Ano", "all": "Tudo" };
const PNL_AXIS_LABELS = {
  "1d": ["−24h", "−18h", "−12h", "−6h", "agora"],
  "7d": ["−7d", "−5d", "−3d", "−1d", "hoje"],
  "30d": ["−30d", "−24d", "−18d", "−12d", "−6d", "hoje"],
  "ytd": ["início do ano", "hoje"],
  "all": ["início", "hoje"],
};
import { fmtUSD, fmtRelFuture, fmtAge } from "./shared/format.js";
import { usePoll } from "./adapters/api.js";
import { adaptStats } from "./adapters/adaptStats.js";
import { adaptPositions } from "./adapters/adaptPositions.js";
import { adaptLeaders } from "./adapters/adaptLeaders.js";
import { adaptActivity } from "./adapters/adaptActivity.js";

export function DashboardG() {
  // O TopNav vive fora de #view-overview (mountado em #v3-topnav-root) e tem
  // seu próprio poll de /api/stats. O cache do browser deduplica a URL —
  // sem duplicação de requisição enquanto o intervalo é igual.
  const [pnlWindow, setPnlWindow] = useState("7d");
  const statsState = usePoll("/api/stats", 5000, adaptStats);
  const positionsState = usePoll("/api/positions", 15000, adaptPositions);
  const leadersState = usePoll("/api/leaders", 30000, adaptLeaders);
  const activityState = usePoll("/api/activity?limit=200", 10000, adaptActivity);
  const pnlHistoryState = usePoll(`/api/pnl-history?window=${pnlWindow}`, 5000);

  const stats = statsState.data;
  const positions = positionsState.data?.items ?? [];
  const leaders = leadersState.data;
  const activity = activityState.data;

  // ── derivations
  const realized = stats?.kpis?.pnlRealized ?? 0;
  const realizedPrev = stats?.kpis?.pnlRealizedPrev ?? realized;
  const realizedDelta = realized - realizedPrev;
  const walletTotal = stats?.wallet?.total ?? null;
  const cash = stats?.wallet?.cash ?? null;
  const unrealized = stats?.wallet?.unrealized ?? null;
  const positionsValue = stats?.wallet?.positionsValue ?? null;

  // ── hero: P&L TOTAL (realizado + não-realizado) e reconciliação Bullpen ──
  // O herói passa a ser o TOTAL — mesma métrica que a Bullpen mostra no topo dela.
  // pnlTotalUsd vem null quando o não-realizado é desconhecido (carteira fora do ar):
  // aí o herói cai pro realizado e o rótulo volta a "realizado" (sem inventar total).
  const totalUsd = stats?.kpis?.pnlTotalUsd ?? null;
  const haveTotal = totalUsd != null;
  const heroValue = haveTotal ? totalUsd : realized;
  // bullpenRealized = realizado da Bullpen (preço × cotas, SEM a taxa de compra). O nosso
  // realizado (ledger) conta o USDC bruto, taxa incluída → mais negativo. A diferença é a
  // taxa das vencedoras que a Bullpen não desconta. fee = nosso − Bullpen (sempre ≤ 0 aqui).
  const bullpenRealized = stats?.wallet?.bullpenRealized ?? null;
  const bullpenTotal = (bullpenRealized != null && unrealized != null) ? bullpenRealized + unrealized : null;
  const reconFee = bullpenRealized != null ? realized - bullpenRealized : null;
  const showRecon = haveTotal && bullpenTotal != null;

  const totalValue = positions.reduce((a, p) => a + (p.currentValue || 0), 0);

  const cats = useMemo(() => aggregateByCategory(positions), [positions]);
  const now = Date.now();
  const exp = useMemo(() => bucketByExpiry(positions, now), [positions, now]);

  const equity = Array.isArray(pnlHistoryState.data?.series) ? pnlHistoryState.data.series : [];

  // 1ª carga: ainda não chegou nem o histórico nem o stats que decide a mensagem
  // "rodando vs. parado". Distingue "carregando" de "vazio/bot parado".
  const chartLoading = (pnlHistoryState.loading && !pnlHistoryState.data)
    || (statsState.loading && !statsState.data);

  const expMax = Math.max(...exp.map((e) => e.value), 1);
  const topExposed = [...positions].sort((a, b) => b.currentValue - a.currentValue).slice(0, 4);
  const topMax = topExposed[0]?.currentValue || 1;
  const upcoming = [...positions]
    .filter((p) => p.expires && (p.expires - now) > 0)
    .sort((a, b) => a.expires - b.expires)
    .slice(0, 3);

  const winrate = stats?.kpis?.winrate;
  const trades30Buys = stats?.kpis?.buysFilled ?? 0;
  const marketsBought = stats?.kpis?.marketsBought ?? 0;
  const wins = stats?.kpis?.wins ?? 0;
  const losses = stats?.kpis?.losses ?? 0;
  const positionsCount = stats?.wallet?.positionsCount ?? positions.length;
  const redeemableCount = stats?.wallet?.redeemable ?? 0;
  const totalNotional = stats?.kpis?.totalNotionalUsd;
  // ROI por giro: P&L *realizado* por dólar girado (volume de buys executados).
  // Stricto sensu — só dinheiro que completou o ciclo entra; não-realizado é posição
  // parada, não girou. Bipolar — pode ser negativo, sem Math.min mascarando.
  const edgePerTurn = totalNotional > 0 ? realized / totalNotional : null;

  const mirrors24h = activity?.histogram24h ?? new Array(24).fill(0);
  const mirrorsTotal24h = mirrors24h.reduce((a, b) => a + b, 0);
  const mirrorsPeak = Math.max(0, ...mirrors24h);
  const effectiveLeaders = leaders?.effectiveTotal ?? 0;

  const fmtMoney = (v) => fmtUSD(v);

  // ── banners (1.4 edge cases)
  // O status pill no TopNav já comunica "rodando/parado/sem fundos" — banners
  // ficam só para erros de canal (CLI ou painel sem servidor).
  const banners = [];
  const w = stats?.wallet;
  if (w?.authExpired) {
    // Alerta máximo: sessão da Bullpen expirou — o bot parou de operar e a carteira não
    // atualiza até reautenticar. Tem prioridade sobre o aviso de stale comum.
    banners.push({ kind: "crit", msg: `🔴 SESSÃO EXPIRADA — o bot parou de operar e a carteira não atualiza. Faça login novamente: rode  bullpen login  no servidor.` });
  } else if (w?.error && w?.stale && w?.lastSuccessAt) {
    banners.push({ kind: "warn", msg: `⚠ Carteira desatualizada — exibindo snapshot de ${fmtAge(w.lastSuccessAt)}. Causa: ${w.error}` });
  } else if (w?.error) {
    banners.push({ kind: "neg", msg: `⚠ Sem dados de carteira: ${w.error}` });
  }
  // Painel sem conexão (túnel caído) é avisado globalmente pelo TopNav (main.jsx),
  // que cobre todas as abas — não duplicar aqui.

  return (
    <div className="ds">
      {banners.map((b, i) => (
        <div key={i} className={`ds-banner ${b.kind}`}>{b.msg}</div>
      ))}

      <div className="dg-body">

        {/* ── HERO ───────────────────────────────────────── */}
        <section className={showRecon ? "dg-hero has-recon" : "dg-hero"}>
          <div className="dg-hero-l">
            <div className="k">{haveTotal ? "P&L total · acumulado" : "P&L realizado · acumulado"}</div>
            <div className={`v ${heroValue < 0 ? "neg" : "pos"}`}>{fmtMoney(heroValue)}</div>
            {!haveTotal && (
              <div className="delta">
                {Number.isFinite(realizedDelta) && realizedDelta !== 0 && (
                  <span className={realizedDelta > 0 ? "pos" : "neg"}>
                    {realizedDelta > 0 ? "▲ " : "▼ "}
                    {fmtMoney(Math.abs(realizedDelta))}
                  </span>
                )}
                <span>desde o ciclo anterior</span>
              </div>
            )}
            <div className="breakdown">
              <div className="col">
                <div className="lbl">Carteira total</div>
                <div className="num">{fmtMoney(walletTotal)}</div>
              </div>
              <div className="col">
                <div className="lbl">Não-realizado</div>
                <div className={`num ${unrealized != null ? (unrealized < 0 ? "neg" : "pos") : ""}`}>
                  {fmtMoney(unrealized)}
                </div>
              </div>
              <div className="col">
                <div className="lbl">Dinheiro livre</div>
                <div className={`num ${cash != null && stats?.bot?.betSize != null && cash < stats.bot.betSize ? "neg" : ""}`}>
                  {fmtMoney(cash)}
                </div>
              </div>
              <div className="col">
                <div className="lbl">Capital em risco</div>
                <div className="num">{fmtMoney(positionsValue)}</div>
              </div>
            </div>
          </div>
          {showRecon && (
            <div className="dg-hero-recon">
              <div className="rc-row">
                <span className="rc-lbl">realizado</span>
                <span className={`rc-val ${realized < 0 ? "neg" : "pos"}`}>{fmtMoney(realized)}</span>
              </div>
              <div className="rc-row">
                <span className="rc-lbl">não-realizado</span>
                <span className={`rc-val ${unrealized < 0 ? "neg" : "pos"}`}>{fmtMoney(unrealized)}</span>
              </div>
              <div className="rc-sep" />
              <div className="rc-title">reconciliação Bullpen</div>
              <div className="rc-row">
                <span className="rc-lbl">P&L Bullpen</span>
                <span className={`rc-val ${bullpenTotal < 0 ? "neg" : "pos"}`}>{fmtMoney(bullpenTotal)}</span>
              </div>
              <div className="rc-row">
                <span className="rc-lbl">Taxa compra das vencedoras</span>
                <span className="rc-val neg">{fmtMoney(reconFee)}</span>
              </div>
              <div className="rc-sep" />
              <div className="rc-row rc-total">
                <span className="rc-lbl">Nosso P&L (real)</span>
                <span className={`rc-val ${heroValue < 0 ? "neg" : "pos"}`}>{fmtMoney(heroValue)}</span>
              </div>
            </div>
          )}
          <div className="dg-hero-r">
            <div className="pchooser">
              {PNL_WINDOWS.map((w) => (
                <span
                  key={w}
                  className={pnlWindow === w ? "active" : ""}
                  onClick={() => setPnlWindow(w)}
                >
                  {PNL_WINDOW_LABEL[w]}
                </span>
              ))}
            </div>
            <div style={{ marginTop: 24 }}>
              {equity.length >= 2 ? (
                <AreaChart data={equity} h={140} fmt={fmtMoney} />
              ) : (
                <div className="dg-empty-chart">
                  {chartLoading ? "Carregando…" : stats?.bot?.running ? "coletando dados…" : "bot parado — sem novos snapshots"}
                </div>
              )}
              <div className="dg-axis">
                {PNL_AXIS_LABELS[pnlWindow].map((l) => (
                  <span key={l}>{l}</span>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ── KPI STRIP ─────────────────────────────────── */}
        <div className="dg-kpis">
          <div className="dg-kpi">
            <div className="k">Trades · journal</div>
            <div className="v">{marketsBought || "—"}<span className="u">mercados</span></div>
            <div className="s">
              <span className="pos">{wins}V</span> · {losses}D
              {positionsCount > 0 ? ` · ${positionsCount} em aberto` : ""}
            </div>
          </div>
          <div className="dg-kpi">
            <div className="k">Taxa de acerto</div>
            <div className={`v ${winrate != null ? (winrate >= 0.5 ? "pos" : "neg") : ""}`}>
              {winrate == null ? "—" : `${(winrate * 100).toFixed(0)}%`}
            </div>
            <div className="s">apenas resolvidos</div>
          </div>
          <div className="dg-kpi">
            <div className="k">Volume negociado</div>
            <div className="v">{fmtMoney(totalNotional)}</div>
            <div className="s">{trades30Buys} orde{trades30Buys === 1 ? "m" : "ns"} · {marketsBought} mercado{marketsBought === 1 ? "" : "s"}</div>
          </div>
          <div className="dg-kpi">
            <div className="k">Posições</div>
            <div className="v">{positionsCount ?? "—"}</div>
            <div className="s">{redeemableCount} resgatáve{redeemableCount === 1 ? "l" : "is"}</div>
          </div>
          <div className="dg-kpi">
            <div className="k">Espelhando</div>
            <div className="v amber">{effectiveLeaders || "—"}</div>
            <div className="s">leaderboard semanal</div>
          </div>
        </div>

        {/* ── WIDGET GRID ROW 1 ─────────────────────────── */}
        <div className="dg-grid">

          <section className="dg-widget">
            <header>
              <h3>Maiores exposições</h3>
              <span className="meta">{topExposed.length === 0 ? "sem posições" : `top ${topExposed.length}`}</span>
            </header>
            <div className="pad">
              {topExposed.length === 0 ? (
                <div className="empty">sem posições em aberto.</div>
              ) : (
                <div className="dg-expo">
                  {topExposed.map((p) => {
                    const w = p.currentValue / topMax * 100;
                    const color = CATEGORY_PALETTE[p.category] ?? "var(--ink-dim)";
                    return (
                      <div className="row" key={p.slug}>
                        <div className="name" title={p.market}>
                          <span className="cat" style={{ background: color }} />
                          {p.market}
                        </div>
                        <div className="bar"><div className="f" style={{ width: `${w}%`, background: color }} /></div>
                        <div className="val">
                          {fmtMoney(p.currentValue)}
                          <span className={`pnl ${p.pnl >= 0 ? "pos" : "neg"}`}>
                            {p.pnl >= 0 ? "+" : "−"}${Math.abs(p.pnl).toFixed(2)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          <section className="dg-widget">
            <header>
              <h3>Composição por categoria</h3>
              <span className="meta">{cats.length} ativa{cats.length === 1 ? "" : "s"}</span>
            </header>
            <div className="pad" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
              {cats.length === 0 ? (
                <div className="empty">sem categorias.</div>
              ) : (
                <>
                  <Donut
                    data={cats}
                    size={120}
                    thickness={16}
                    centerLabel={`$${totalValue.toFixed(2)}`}
                    centerSub="exposto"
                    palette={CATEGORY_PALETTE}
                  />
                  <div className="dg-legend" style={{ width: "100%" }}>
                    {cats.map((c) => (
                      <div className="row" key={c.key}>
                        <span className="sw" style={{ background: CATEGORY_PALETTE[c.key] ?? "var(--ink-dim)" }} />
                        <span className="lbl">{CATEGORY_LABEL[c.key] ?? c.key}</span>
                        <span className="val">${c.value.toFixed(2)}</span>
                        <span className="pct">{totalValue > 0 ? `${(c.value / totalValue * 100).toFixed(0)}%` : "—"}</span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          </section>

          <section className="dg-widget">
            <header>
              <h3>Horizonte de resolução</h3>
              <span className="meta">por vencimento</span>
            </header>
            <div className="pad">
              {totalValue === 0 ? (
                <div className="empty">sem posições com valor.</div>
              ) : (
                <div className="dg-expiry">
                  {exp.map((b) => {
                    const w = b.value / expMax * 100;
                    const color = b.label === "≤ 24h" ? "var(--neg)"
                      : b.label === "1–7d" ? "var(--warn)"
                      : b.label === "7–30d" ? "var(--info)"
                      : b.label === "30–90d" ? "var(--matrix)"
                      : "var(--c-culture)";
                    return (
                      <div className="row" key={b.label}>
                        <div className="lbl">{b.label}</div>
                        <div className="track"><div className="fill" style={{ width: `${w}%`, background: color }} /></div>
                        <div className="meta"><b>{fmtMoney(b.value)}</b> · {b.count}</div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

        </div>

        {/* ── WIDGET GRID ROW 2 ─────────────────────────── */}
        <div className="dg-grid" style={{ gridTemplateColumns: "1fr 1fr 1.2fr" }}>

          <section className="dg-widget">
            <header>
              <h3>Qualidade do espelhamento</h3>
              <span className="meta">acumulado</span>
            </header>
            <div className="pad">
              <div className="dg-rates">
                <div className="g">
                  <Gauge value={winrate} label="acerto" color="var(--matrix)" size={104} thickness={10} />
                  <div className="sub">{wins} de {wins + losses} resolvidos</div>
                </div>
                <div className="g">
                  <div
                    className="roi"
                    style={{
                      fontSize: 30, lineHeight: 1.05, paddingTop: 12, fontWeight: 500,
                      fontFamily: "ui-monospace, Menlo, monospace",
                      color: edgePerTurn == null ? "var(--ink-dim)" : edgePerTurn < 0 ? "var(--neg)" : "var(--matrix)",
                    }}
                  >
                    {edgePerTurn == null
                      ? "—"
                      : `${edgePerTurn < 0 ? "−" : edgePerTurn > 0 ? "+" : ""}${Math.abs(edgePerTurn * 100).toFixed(0)}%`}
                  </div>
                  <div style={{ fontSize: 9, color: "var(--ink-faint)", textTransform: "uppercase", letterSpacing: ".1em", marginTop: 6 }}>roi por dólar</div>
                  <div style={{ fontSize: 9, color: "var(--ink-faint)", textAlign: "center", marginTop: 2 }}>
                    {edgePerTurn == null
                      ? "—"
                      : `(cada $1 girado ${edgePerTurn >= 0 ? "virou" : "devolveu"} ${fmtMoney(1 + edgePerTurn)})`}
                  </div>
                  <div className="sub">
                    {edgePerTurn == null
                      ? "realizado por giro"
                      : `${fmtMoney(realized)} realizado · ${fmtMoney(totalNotional)} girados`}
                  </div>
                </div>
              </div>
            </div>
          </section>

          <section className="dg-widget">
            <header>
              <h3>Atividade · últimas 24h</h3>
              <span className="meta">espelhamentos / hora</span>
            </header>
            <div className="pad">
              <div className="dg-act-grid">
                <div>
                  <div className="dg-act-lbl">Total</div>
                  <div className="big">{mirrorsTotal24h}<span className="u">espelhamentos</span></div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div className="dg-act-lbl">Pico</div>
                  <div className="dg-act-peak">{mirrorsPeak}/h</div>
                </div>
              </div>
              <div style={{ marginTop: 10 }}>
                <Histogram data={mirrors24h} h={52} color="var(--matrix)" />
              </div>
              <div className="dg-axis">
                <span>−24h</span><span>−18h</span><span>−12h</span><span>−6h</span><span>agora</span>
              </div>
            </div>
          </section>

          <section className="dg-widget">
            <header>
              <h3>Próximas resoluções</h3>
              <span className="meta">{upcoming.length} próxim{upcoming.length === 1 ? "a" : "as"}</span>
            </header>
            {upcoming.length === 0 ? (
              <div className="empty">nenhuma posição com vencimento futuro.</div>
            ) : (
              <div className="dg-sched">
                {upcoming.map((p) => (
                  <div className="row" key={p.slug}>
                    <div className="when">{fmtRelFuture(p.expires).replace("em ", "")}</div>
                    <div className="name">
                      {p.market}
                      <span className="out">{p.outcome} · {fmtMoney(p.invested)} investido</span>
                    </div>
                    <div className="val">
                      {fmtMoney(p.currentValue)}
                      <span className={p.pnl >= 0 ? "pos" : "neg"}>
                        {p.pnl >= 0 ? "+" : "−"}${Math.abs(p.pnl).toFixed(2)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

        </div>

      </div>
    </div>
  );
}
