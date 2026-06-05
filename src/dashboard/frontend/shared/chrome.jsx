// TopNav universal v3 — vive fora de qualquer view, mesma chrome em todas as
// abas (Jack In / Passado / Presente / Futuro). Sem botão Iniciar (mora só no
// Jack In). Quando o bot está rodando, mostra a config ativa (valor, vencimento,
// modo balanceado, mercados imediatos) e o botão Parar de emergência.

const TABS = [
  { id: "config",    label: "Jack In" },
  { id: "history",   label: "Passado" },
  { id: "overview",  label: "Presente" },
  { id: "positions", label: "Futuro" },
  { id: "extrato",   label: "Extrato" },
];

export function TopNavUniversal({ activeView = "overview", version, isSandbox, bot, offline = false, positionsCount = 0 }) {
  const running = bot?.status === "running";
  // Offline: o dado do bot está velho/inalcançável — não confiar nele. Dot cinza
  // neutro e label "sem conexão"; o alerta forte mora no banner vermelho do TopNavApp.
  const statusLabel = offline ? "sem conexão" : running ? "rodando" : "parado";
  const dotClass = offline ? "off" : running ? "" : "off";

  // Delega navegação para a aba legacy correspondente — o handler do app.js
  // (showView) cuida do toggle de classes e do refresh de Logs.
  function goTab(view) {
    const btn = document.querySelector(`button.tab[data-view="${view}"]`);
    if (btn instanceof HTMLElement) btn.click();
  }

  async function handleStop() {
    try {
      if (window.theOracleBot?.stop) await window.theOracleBot.stop();
      else await fetch("/api/stop", { method: "POST" });
    } catch (err) {
      console.error("stop falhou", err);
    }
  }

  return (
    <nav className="ds-nav">
      <div className="brand">
        <div className="name">
          The Oracle
        </div>
      </div>
      {isSandbox && <div className="sb">SANDBOX</div>}
      <div className="tabs">
        {TABS.map((t) => (
          <div
            key={t.id}
            className={`tab ${activeView === t.id ? "active" : ""}`}
            onClick={() => activeView !== t.id && goTab(t.id)}
          >
            {t.label}
            {t.id === "positions" && positionsCount > 0 && (
              <span className="badge">{positionsCount}</span>
            )}
          </div>
        ))}
      </div>
      <div className="right">
        <span className="status">
          <span className={`ds-dot-status ${dotClass}`} />
          {statusLabel}
        </span>
        {running && !offline && (
          <button className="ds-btn danger" onClick={handleStop}>Parar</button>
        )}
      </div>
    </nav>
  );
}

/**
 * Strip de configuração tabular — só aparece quando o bot está rodando.
 * Mostra os valores vivos vindos de /api/stats (autoritativos).
 */
export function ConfigStrip({ bot, runtime }) {
  if (bot?.status !== "running") return null;
  return (
    <div className="ds-runstrip">
      <div className="item">
        <span className="k">Valor</span>
        <span className="v">${fmtBet(runtime?.copyAmountUsd)}</span>
      </div>
      <div className="item">
        <span className="k">Venc</span>
        <span className="v">{fmtDays(runtime?.maxMarketDurationDays)}</span>
      </div>
      <div className="item">
        <span className="k">Balanceado</span>
        <span className="v">
          {runtime?.balancerEnabled == null ? "—" : runtime.balancerEnabled ? "on" : "off"}
        </span>
      </div>
      <div className="item">
        <span className="k">Merc.imed.</span>
        <span className="v">
          {runtime?.immediateMarketsEnabled == null
            ? "—"
            : runtime.immediateMarketsEnabled
              ? "on"
              : "off"}
        </span>
      </div>
    </div>
  );
}

function fmtBet(v) {
  return typeof v === "number" && Number.isFinite(v) ? v.toFixed(2) : "—";
}
function fmtDays(v) {
  return typeof v === "number" && Number.isFinite(v) ? `${v}d` : "—";
}
