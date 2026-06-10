import { useMemo, useState } from "react";
import { AreaChart, Donut, Gauge, Histogram } from "./shared/svg.jsx";
import {
  aggregateByCategory, bucketByExpiry,
  CATEGORY_PALETTE, CATEGORY_LABEL,
} from "./shared/aggregators.js";
import { fmtUSD, fmtAge } from "./shared/format.js";
import { usePoll } from "./adapters/api.js";
import { adaptStats } from "./adapters/adaptStats.js";
import { adaptPositions } from "./adapters/adaptPositions.js";
import { adaptLeaders } from "./adapters/adaptLeaders.js";
import { adaptActivity } from "./adapters/adaptActivity.js";

const PNL_WINDOWS = ["1d", "7d", "30d", "ytd", "all"];
const PNL_WINDOW_LABEL = { "1d": "1D", "7d": "7D", "30d": "30D", "ytd": "Ano", "all": "Tudo" };
const PNL_AXIS = {
  "1d": ["−24h", "agora"],
  "7d": ["−7d", "hoje"],
  "30d": ["−30d", "hoje"],
  "ytd": ["início do ano", "hoje"],
  "all": ["início", "hoje"],
};

const LENSES = [
  ["composicao", "Composição"],
  ["horizonte",  "Horizonte"],
  ["qualidade",  "Qualidade"],
  ["atividade",  "Atividade"],
];

export function DashboardM2() {
  const [pnlWindow, setPnlWindow] = useState("7d");
  const [lens, setLens] = useState("composicao");

  // Mesmo polling do desktop — o cache do browser deduplica fetches paralelos.
  const statsState = usePoll("/api/stats", 5000, adaptStats);
  const positionsState = usePoll("/api/positions", 15000, adaptPositions);
  const leadersState = usePoll("/api/leaders", 30000, adaptLeaders);
  const activityState = usePoll("/api/activity?limit=200", 10000, adaptActivity);
  const pnlHistoryState = usePoll(`/api/pnl-history?window=${pnlWindow}`, 5000);

  const stats = statsState.data;
  const positions = positionsState.data?.items ?? [];
  const leaders = leadersState.data;
  const activity = activityState.data;

  // ── derivações ───────────────────────────────────────────────
  const realized = stats?.kpis?.pnlRealized ?? 0;
  const realizedPrev = stats?.kpis?.pnlRealizedPrev ?? realized;
  const realizedDelta = realized - realizedPrev;
  const walletTotal = stats?.wallet?.total ?? null;
  const cash = stats?.wallet?.cash ?? null;
  const unrealized = stats?.wallet?.unrealized ?? null;
  const positionsValue = stats?.wallet?.positionsValue ?? null;

  // ── hero: P&L TOTAL + reconciliação Bullpen (ver DashboardG p/ a lógica completa) ──
  const totalUsd = stats?.kpis?.pnlTotalUsd ?? null;
  const haveTotal = totalUsd != null;
  const heroValue = haveTotal ? totalUsd : realized;
  const bullpenRealized = stats?.wallet?.bullpenRealized ?? null;
  const bullpenTotal = (bullpenRealized != null && unrealized != null) ? bullpenRealized + unrealized : null;
  const reconFee = bullpenRealized != null ? realized - bullpenRealized : null;
  const showRecon = haveTotal && bullpenTotal != null;

  const totalValue = positions.reduce((a, p) => a + (p.currentValue || 0), 0);
  const cats = useMemo(() => aggregateByCategory(positions), [positions]);
  const now = Date.now();
  const exp = useMemo(() => bucketByExpiry(positions, now), [positions, now]);
  const expMax = Math.max(...exp.map((b) => b.value), 1);

  const equity = Array.isArray(pnlHistoryState.data?.series) ? pnlHistoryState.data.series : [];

  // 1ª carga: ainda não chegou nem o histórico nem o stats que decide a mensagem
  // "rodando vs. parado". Distingue "carregando" de "vazio/bot parado".
  const chartLoading = (pnlHistoryState.loading && !pnlHistoryState.data)
    || (statsState.loading && !statsState.data);

  const winrate = stats?.kpis?.winrate;
  const totalNotional = stats?.kpis?.totalNotionalUsd;
  // ROI por giro: P&L *realizado* por dólar girado (volume de buys executados).
  // Stricto sensu — só dinheiro que completou o ciclo entra; não-realizado é posição
  // parada, não girou. Bipolar — pode ser negativo, sem Math.min mascarando.
  const edgePerTurn = totalNotional > 0 ? realized / totalNotional : null;
  const wins = stats?.kpis?.wins ?? 0;
  const losses = stats?.kpis?.losses ?? 0;
  const effectiveLeaders = leaders?.effectiveTotal ?? 0;

  const mirrors24h = activity?.histogram24h ?? new Array(24).fill(0);
  const mirrorsTotal24h = mirrors24h.reduce((a, b) => a + b, 0);
  const mirrorsPeak = Math.max(0, ...mirrors24h);
  const mirrorsAvg = mirrorsTotal24h / 24;

  // ── banners — só erros de canal (TopNav já comunica rodando/parado) ──
  const banners = [];
  const w = stats?.wallet;
  if (w?.authExpired) {
    // Alerta máximo: sessão da Bullpen expirou — bot parado e carteira sem atualizar.
    banners.push({ kind: "crit", msg: `🔴 SESSÃO EXPIRADA — faça login novamente: rode  bullpen login  no servidor.` });
  } else if (w?.error && w?.stale && w?.lastSuccessAt) {
    banners.push({ kind: "warn", msg: `⚠ Carteira desatualizada — exibindo snapshot de ${fmtAge(w.lastSuccessAt)}. Causa: ${w.error}` });
  } else if (w?.error) {
    banners.push({ kind: "neg", msg: `⚠ Sem dados de carteira: ${w.error}` });
  }
  // Painel sem conexão (túnel caído) é avisado globalmente pelo TopNav (main.jsx),
  // que cobre todas as abas — não duplicar aqui.

  const cashLow = cash != null && stats?.bot?.betSize != null && cash < stats.bot.betSize;

  return (
    <div className="ds dm2">
      {banners.map((b, i) => (
        <div key={i} className={`ds-banner ${b.kind}`}>{b.msg}</div>
      ))}

      <div className="dm2-body">

        {/* ── HERO ───────────────────────────────────────── */}
        <section className="dm2-hero">
          <div className="head">
            <div className="l">
              <div className="k">{haveTotal ? "P&L total · acumulado" : "P&L realizado · acumulado"}</div>
              <div className={`v ${heroValue < 0 ? "neg" : "pos"}`}>{fmtUSD(heroValue)}</div>
              <div className="delta">
                {haveTotal ? (
                  <>
                    <span>realizado </span>
                    <span className={realized < 0 ? "n-neg" : "n-pos"}>{fmtUSD(realized)}</span>
                    <span className="sep">·</span>
                    <span>não-realizado </span>
                    <span className={unrealized < 0 ? "n-neg" : "n-pos"}>{fmtUSD(unrealized)}</span>
                  </>
                ) : (
                  <>
                    {Number.isFinite(realizedDelta) && realizedDelta !== 0 && (
                      <span className={realizedDelta > 0 ? "pos" : "neg"}>
                        {realizedDelta > 0 ? "▲ " : "▼ "}
                        {fmtUSD(Math.abs(realizedDelta))}
                      </span>
                    )}
                    <span>desde o ciclo anterior</span>
                  </>
                )}
              </div>
            </div>
            <div className="r">
              <div className="k">Espelhando</div>
              <div className="v amber">{effectiveLeaders || "—"}</div>
              <div className="s">leaderboard semanal</div>
            </div>
          </div>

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

          <div className="chart">
            {equity.length >= 2 ? (
              <AreaChart data={equity} h={90} padX={2} fmt={fmtUSD} />
            ) : (
              <div className="empty-chart">
                {chartLoading ? "Carregando…" : stats?.bot?.running ? "coletando dados…" : "bot parado — sem novos snapshots"}
              </div>
            )}
            <div className="axis">
              {PNL_AXIS[pnlWindow].map((l) => (
                <span key={l}>{l}</span>
              ))}
            </div>
          </div>

          <div className="wallet">
            <div className="c">
              <div className="l">Carteira</div>
              <div className="v">{fmtUSD(walletTotal)}</div>
            </div>
            <div className="c">
              <div className="l">Não-realizado</div>
              <div className={`v ${unrealized != null ? (unrealized < 0 ? "neg" : "pos") : ""}`}>
                {fmtUSD(unrealized)}
              </div>
            </div>
            <div className="c">
              <div className="l">Dinheiro livre</div>
              <div className={`v ${cashLow ? "neg" : ""}`}>{fmtUSD(cash)}</div>
            </div>
            <div className="c">
              <div className="l">Capital em risco</div>
              <div className="v">{fmtUSD(positionsValue)}</div>
            </div>
          </div>

          {showRecon && (
            <div className="dm2-recon">
              <div className="rc-title">reconciliação Bullpen</div>
              <div className="rc-row">
                <span className="rc-lbl">P&L Bullpen</span>
                <span className={`rc-val ${bullpenTotal < 0 ? "neg" : "pos"}`}>{fmtUSD(bullpenTotal)}</span>
              </div>
              <div className="rc-row">
                <span className="rc-lbl">Taxa compra das vencedoras</span>
                <span className="rc-val neg">{fmtUSD(reconFee)}</span>
              </div>
              <div className="rc-sep" />
              <div className="rc-row rc-total">
                <span className="rc-lbl">Nosso P&L (real)</span>
                <span className={`rc-val ${heroValue < 0 ? "neg" : "pos"}`}>{fmtUSD(heroValue)}</span>
              </div>
            </div>
          )}
        </section>

        {/* ── SEGMENTED CONTROL ──────────────────────────── */}
        <div className="dm2-seg" role="tablist">
          {LENSES.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={lens === id}
              className={`s ${lens === id ? "active" : ""}`}
              onClick={() => setLens(id)}
            >
              {label}
            </button>
          ))}
        </div>

        {/* ── LENS PANEL ─────────────────────────────────── */}
        <section className="dm2-lens">
          {lens === "composicao" && (
            <>
              <header>
                <h3>Composição da carteira</h3>
                <span className="meta">
                  {totalValue > 0 ? `${fmtUSD(totalValue)} · ${cats.length} categoria${cats.length === 1 ? "" : "s"}` : "sem posições"}
                </span>
              </header>
              <div className="pad">
                {cats.length === 0 ? (
                  <div className="empty">sem categorias.</div>
                ) : (
                  <div className="composicao">
                    <Donut
                      data={cats}
                      size={140}
                      thickness={16}
                      centerLabel={`$${totalValue.toFixed(0)}`}
                      centerSub="exposto"
                      palette={CATEGORY_PALETTE}
                    />
                    <div className="legend">
                      {cats.map((c) => (
                        <div className="row" key={c.key}>
                          <span className="sw" style={{ background: CATEGORY_PALETTE[c.key] ?? "var(--ink-dim)" }} />
                          <span className="lbl">{CATEGORY_LABEL[c.key] ?? c.key}</span>
                          <span className="val">${c.value.toFixed(2)}</span>
                          <span className="pct">{totalValue > 0 ? `${(c.value / totalValue * 100).toFixed(0)}%` : "—"}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {lens === "horizonte" && (
            <>
              <header>
                <h3>Horizonte de resolução</h3>
                <span className="meta">{positions.length} posiç{positions.length === 1 ? "ão" : "ões"}</span>
              </header>
              <div className="pad">
                {totalValue === 0 ? (
                  <div className="empty">sem posições com valor.</div>
                ) : (
                  <div className="horizonte">
                    {exp.map((b) => {
                      const w = (b.value / expMax) * 100;
                      const color = b.label === "≤ 24h" ? "var(--neg)"
                        : b.label === "1–7d" ? "var(--warn)"
                        : b.label === "7–30d" ? "var(--info)"
                        : b.label === "30–90d" ? "var(--matrix)"
                        : "var(--c-culture)";
                      return (
                        <div className="row" key={b.label}>
                          <div className="lbl">{b.label}</div>
                          <div className="track"><div className="f" style={{ width: `${w}%`, background: color }} /></div>
                          <div className="meta"><b>{fmtUSD(b.value)}</b> · {b.count}</div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}

          {lens === "qualidade" && (
            <>
              <header>
                <h3>Qualidade do espelhamento</h3>
                <span className="meta">acumulado</span>
              </header>
              <div className="pad">
                <div className="qualidade">
                  <div className="g">
                    <Gauge value={winrate} size={120} thickness={12} label="acerto" color="var(--matrix)" />
                    <div className="sub">{wins} de {wins + losses} resolvidos</div>
                  </div>
                  <div className="g">
                    <div
                      className="roi"
                      style={{
                        fontSize: 34, lineHeight: 1.05, paddingTop: 14, fontWeight: 500,
                        fontFamily: "ui-monospace, Menlo, monospace",
                        color: edgePerTurn == null ? "var(--ink-dim)" : edgePerTurn < 0 ? "var(--neg)" : "var(--matrix)",
                      }}
                    >
                      {edgePerTurn == null
                        ? "—"
                        : `${edgePerTurn < 0 ? "−" : edgePerTurn > 0 ? "+" : ""}${Math.abs(edgePerTurn * 100).toFixed(0)}%`}
                    </div>
                    <div style={{ fontSize: 9.5, color: "var(--ink-faint)", textTransform: "uppercase", letterSpacing: ".1em", marginTop: 6 }}>roi por dólar</div>
                    <div style={{ fontSize: 9.5, color: "var(--ink-faint)", textAlign: "center", marginTop: 2 }}>
                      {edgePerTurn == null
                        ? "—"
                        : `(cada $1 girado ${edgePerTurn >= 0 ? "virou" : "devolveu"} ${fmtUSD(1 + edgePerTurn)})`}
                    </div>
                    <div className="sub">
                      {edgePerTurn == null
                        ? "realizado por giro"
                        : `${fmtUSD(realized)} realizado · ${fmtUSD(totalNotional)} girados`}
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}

          {lens === "atividade" && (
            <>
              <header>
                <h3>Atividade · últimas 24h</h3>
                <span className="meta">espelhamentos / hora</span>
              </header>
              <div className="pad atividade">
                <div className="head-row">
                  <div>
                    <div className="lbl">Total</div>
                    <div className="big">{mirrorsTotal24h}<span className="u">espelhamentos</span></div>
                  </div>
                  <div className="col"><div className="lbl">Pico</div><div className="v">{mirrorsPeak}/h</div></div>
                  <div className="col"><div className="lbl">Médio</div><div className="v">{mirrorsAvg.toFixed(1)}/h</div></div>
                </div>
                <Histogram data={mirrors24h} h={60} color="var(--matrix)" />
                <div className="axis">
                  <span>−24h</span><span>−18h</span><span>−12h</span><span>−6h</span><span>agora</span>
                </div>
              </div>
            </>
          )}
        </section>

      </div>
    </div>
  );
}
