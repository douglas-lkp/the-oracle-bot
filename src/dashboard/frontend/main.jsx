import { StrictMode, useSyncExternalStore, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { DashboardG } from "./DashboardG.jsx";
import { DashboardM2 } from "./DashboardM2.jsx";
import { TopNavUniversal, ConfigStrip } from "./shared/chrome.jsx";
import { BottomTabs } from "./shared/mobile-chrome.jsx";
import { Extrato } from "./extrato/Extrato.jsx";
import { usePoll } from "./adapters/api.js";
import { adaptStats } from "./adapters/adaptStats.js";
import { fmtTimeShort } from "./shared/format.js";
import "./styles/v3.css";

const MOBILE_BREAKPOINT = 720;

// Quanto tempo (ms) sem NENHUM poll bem-sucedido antes de declarar o painel
// offline. 3 ciclos do poll de 5s — tolera uma oscilação curta de rede sem
// piscar o alerta a cada hiccup.
const OFFLINE_MS = 15000;

function subscribeViewport(cb) {
  window.addEventListener("resize", cb);
  return () => window.removeEventListener("resize", cb);
}
function getIsMobile() {
  return window.innerWidth <= MOBILE_BREAKPOINT;
}

/**
 * Observa qual view legacy está com a classe .active — assim a TopNav pode
 * destacar a aba certa quando o user navega via clique nas próprias tabs do v3
 * (que delegam para os botões legacy via .click()).
 */
function useActiveView() {
  const [active, setActive] = useState(() => detectActiveView());
  useEffect(() => {
    const obs = new MutationObserver(() => setActive(detectActiveView()));
    document.querySelectorAll(".view").forEach((v) => {
      obs.observe(v, { attributes: true, attributeFilter: ["class"] });
    });
    return () => obs.disconnect();
  }, []);
  return active;
}

function detectActiveView() {
  const el = document.querySelector(".view.active");
  if (!el) return "overview";
  return el.id.replace(/^view-/, "");
}

const IS_SANDBOX = typeof document !== "undefined" && document.documentElement.classList.contains("sandbox-mode");

function TopNavApp() {
  const active = useActiveView();
  // Alimenta a TopNav com /api/stats (5s) — basta para refletir Valor/Venc/Balanceado
  // quando o bot está rodando. O DashboardG faz seu próprio poll separado (cache do
  // browser deduplica a URL para evitar dois GETs em paralelo).
  const statsState = usePoll("/api/stats", 5000, adaptStats);
  const runtime = {
    copyAmountUsd: statsState.data?.bot?.betSize ?? null,
    maxMarketDurationDays: statsState.data?.bot?.maxExpiry ?? null,
    balancerEnabled: statsState.data?.bot?.balancerEnabled ?? null,
    immediateMarketsEnabled: statsState.data?.bot?.immediateMarketsEnabled ?? null,
  };
  // Painel offline: nenhum /api/stats bem-sucedido há >= OFFLINE_MS. Vale mesmo
  // com `data` antigo em tela (túnel SSH caído depois de carregar) — é o cenário
  // que congelava o painel sem avisar. Re-render a cada poll (5s) reavalia o agora.
  const offline =
    statsState.errorSince != null && Date.now() - statsState.errorSince >= OFFLINE_MS;
  const sinceLabel = statsState.lastOkAt ? ` desde ${fmtTimeShort(new Date(statsState.lastOkAt))}` : "";
  return (
    <>
      <TopNavUniversal
        activeView={active}
        version={statsState.data?.bot?.oracleVersion}
        isSandbox={IS_SANDBOX}
        bot={statsState.data?.bot}
        offline={offline}
        positionsCount={statsState.data?.wallet?.positionsCount ?? 0}
      />
      {offline && (
        <div className="ds-banner neg">
          {`⚠ Sem conexão com o servidor${sinceLabel} — túnel fechou? Os dados na tela estão congelados.`}
        </div>
      )}
      {active === "overview" && (
        <ConfigStrip bot={statsState.data?.bot} runtime={runtime} />
      )}
    </>
  );
}

function PresenteApp() {
  const isMobile = useSyncExternalStore(subscribeViewport, getIsMobile, () => false);
  return isMobile ? <DashboardM2 /> : <DashboardG />;
}

function BottomTabsApp() {
  const active = useActiveView();
  // /api/stats traz wallet.activePositions — usado pra mostrar o contador na
  // aba "Futuro" da barra inferior. Polling 5s só pra contador é OK porque o
  // mesmo URL já é polado pelo TopNav e pelo DashboardG/M2, o browser
  // deduplica os GETs paralelos.
  const statsState = usePoll("/api/stats", 5000, adaptStats);
  const positionsCount = statsState.data?.wallet?.positionsCount ?? 0;
  return <BottomTabs activeView={active} positionsCount={positionsCount} />;
}

// Extrato — extrato no tema padrão do dashboard. Montado SEMPRE: o container
// pai (#view-extrato) já fica escondido por CSS (.view{display:none}) quando a
// aba não está ativa, então não aparece por cima das outras. Manter montado faz
// os filtros (período + ordenação) persistirem entre idas/voltas — e como não
// há polling em background (useFetchOnVisible: busca no load + revalida só
// quando a aba reabre), não há custo de "montado-mas-invisível".
function ExtratoApp() {
  return <Extrato />;
}

const topnavRoot = document.getElementById("v3-topnav-root");
if (topnavRoot) {
  createRoot(topnavRoot).render(
    <StrictMode>
      <TopNavApp />
    </StrictMode>,
  );
}

const presenteRoot = document.getElementById("v3-presente-root");
if (presenteRoot) {
  createRoot(presenteRoot).render(
    <StrictMode>
      <PresenteApp />
    </StrictMode>,
  );
}

const bottomTabsRoot = document.getElementById("v3-bottomtabs-root");
if (bottomTabsRoot) {
  createRoot(bottomTabsRoot).render(
    <StrictMode>
      <BottomTabsApp />
    </StrictMode>,
  );
}

const extratoRoot = document.getElementById("v3-extrato-root");
if (extratoRoot) {
  createRoot(extratoRoot).render(
    <StrictMode>
      <ExtratoApp />
    </StrictMode>,
  );
}
