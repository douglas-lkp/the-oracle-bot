// BottomTabs v3 — barra inferior sticky com as 4 abas do painel.
// Só aparece em viewports ≤720px (controlado por CSS). Cada toque delega ao
// botão legacy correspondente (button.tab[data-view=…]) — assim o roteamento
// do app.js (showView, refresh de Logs, etc.) continua sendo a fonte única
// de verdade.

const TABS = [
  { id: "config",    label: "Jack In",  ic: "≡" },
  { id: "history",   label: "Passado",  ic: "◉" },
  { id: "overview",  label: "Presente", ic: "◐" },
  { id: "positions", label: "Futuro",   ic: "$" },
  { id: "extrato",   label: "Extrato",  ic: "≣" },
];

function goTab(view) {
  const btn = document.querySelector(`button.tab[data-view="${view}"]`);
  if (btn instanceof HTMLElement) btn.click();
}

export function BottomTabs({ activeView = "overview", positionsCount = 0 }) {
  const activeIndex = TABS.findIndex((t) => t.id === activeView);
  return (
    <nav className="ds-mb-tabs" role="tablist">
      <span
        className="ds-mb-ind"
        aria-hidden="true"
        style={{ "--idx": activeIndex < 0 ? 0 : activeIndex, opacity: activeIndex < 0 ? 0 : 1 }}
      />
      {TABS.map((t) => {
        const active = activeView === t.id;
        const badge = t.id === "positions" && positionsCount > 0 ? positionsCount : null;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={active}
            aria-label={t.label}
            className={`tab ${active ? "active" : ""}`}
            onClick={() => !active && goTab(t.id)}
          >
            <span className="ic">{t.ic}</span>
            {badge != null && <span className="badge">{badge}</span>}
          </button>
        );
      })}
    </nav>
  );
}
