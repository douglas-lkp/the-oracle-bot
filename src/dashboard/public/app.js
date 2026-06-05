const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

// ---------- View switching ----------
function showView(name) {
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${name}`));
  $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.view === name));
  if (name === "config") {
    if (!isLogsCollapsed()) {
      refreshLog();
      setupLogAuto();
    }
    requestAnimationFrame(syncLogsHeight);
  } else {
    if (logTimer) { clearInterval(logTimer); logTimer = null; }
  }
}
$$(".tab").forEach((t) => t.addEventListener("click", () => showView(t.dataset.view)));

// Aba Jack In: força o card de Logs (direita) a ter a mesma altura do card
// de configuração (esquerda). Sem isso, o conteúdo natural do log (centenas
// de linhas) estoura a linha do grid e o card direito fica maior que o esquerdo.
// ResizeObserver pega expansão/colapso do Trade Avançado, banner image load,
// resize de janela, etc.
let syncLogsHeight = () => {};
function isLogsCollapsed() {
  return !!$("#logsCard")?.classList.contains("collapsed");
}
{
  const left = $("#view-config .jackin-layout > .card:first-of-type");
  const right = $("#logsCard");
  if (left && right && left !== right) {
    syncLogsHeight = () => {
      if (right.classList.contains("collapsed")) return;
      const h = left.offsetHeight;
      if (h > 0) right.style.height = `${h}px`;
    };
    new ResizeObserver(syncLogsHeight).observe(left);
  }
}


// ---------- Persistência simples ----------
(function restoreMaxDuration() {
  const saved = localStorage.getItem("maxDurationDays");
  if (saved !== null && saved !== "") {
    const n = Number(saved);
    if (Number.isFinite(n) && n >= 0 && n <= 365) {
      $("#maxDurationDays").value = String(n);
    }
  }
})();
(function restoreBetAmount() {
  const saved = localStorage.getItem("betAmountUsd");
  if (saved !== null && saved !== "") {
    const n = Number(saved);
    if (Number.isFinite(n) && n >= 0.25 && n <= 5) {
      $("#betAmountUsd").value = String(n);
    }
  }
})();
(function restoreBalancer() {
  const enabled = localStorage.getItem("balancerEnabled");
  if (enabled === "true") {
    $("#balancerEnabled").checked = true;
    $("#capFields").classList.remove("hidden");
    $("#layer2Fields").classList.remove("hidden");
  }
  for (const [storageKey, inputId, min, max] of [
    ["capMarketPct", "#capMarketPct", 0, 100],
    ["capTraderPct", "#capTraderPct", 0, 100],
    ["capGlobalPct", "#capGlobalPct", 0, 100],
  ]) {
    const saved = localStorage.getItem(storageKey);
    if (saved !== null && saved !== "") {
      const n = Number(saved);
      if (Number.isFinite(n) && n >= min && n <= max) {
        $(inputId).value = String(n);
      }
    }
  }
  if (localStorage.getItem("balancerLayer2Enabled") === "true") {
    $("#balancerLayer2Enabled").checked = true;
  }
})();
(function restoreImmediateMarkets() {
  if (localStorage.getItem("immediateMarketsEnabled") === "true") {
    $("#immediateMarketsEnabled").checked = true;
    $("#immediateFields").classList.remove("hidden");
  }
  const pct = localStorage.getItem("immediatePctFreeCash");
  if (pct !== null && pct !== "") {
    const n = Number(pct);
    if (Number.isFinite(n) && n >= 0 && n <= 100) $("#immediatePctFreeCash").value = String(n);
  }
  const ttl = localStorage.getItem("immediateTtlMin");
  if (ttl !== null && ["5", "30", "60", "120", "240"].includes(ttl)) {
    $("#immediateTtlMin").value = ttl;
  }
  const idle = localStorage.getItem("immediateIdleHours");
  if (idle !== null && idle !== "") {
    const n = Number(idle);
    if (Number.isFinite(n) && n >= 0 && n <= 168) $("#immediateIdleHours").value = String(n);
  }
})();
(function restoreLogFailedTrades() {
  if (localStorage.getItem("logFailedTrades") === "true") {
    $("#logFailedTrades").checked = true;
  }
})();

// Toggle de visibilidade dos campos de caps + camada 2 acompanha a checkbox principal.
// Camada 2 só faz sentido se camada 1 estiver ON, então também esconde o bloco.
$("#balancerEnabled").addEventListener("change", () => {
  const on = $("#balancerEnabled").checked;
  $("#capFields").classList.toggle("hidden", !on);
  $("#layer2Fields").classList.toggle("hidden", !on);
});

// Toggle de visibilidade dos campos da regra de mercados imediatos.
$("#immediateMarketsEnabled").addEventListener("change", () => {
  $("#immediateFields").classList.toggle("hidden", !$("#immediateMarketsEnabled").checked);
});

// ---------- Formatadores ----------
function fmtUsd(n) {
  if (n === undefined || n === null || Number.isNaN(n)) return "—";
  const sign = n < 0 ? "-" : "";
  return `${sign}$${Math.abs(n).toFixed(2)}`;
}
function fmtUsdFull(n) {
  if (n === undefined || n === null || Number.isNaN(n)) return "—";
  const sign = n < 0 ? "-" : "";
  return `${sign}$${Math.abs(n).toFixed(4)}`;
}
function fmtTime(iso) {
  try { return new Date(iso).toLocaleTimeString(); } catch { return iso; }
}
// Para o Histórico: data + hora, no mesmo padrão de fmtEndDate ("dd/mm HH:MM").
// O Stalker continua usando fmtTime (só HH:MM:SS) — janela curta, hora basta.
function fmtDateTime(iso) {
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    const dd = String(d.getDate()).padStart(2, "0");
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const HH = String(d.getHours()).padStart(2, "0");
    const MIN = String(d.getMinutes()).padStart(2, "0");
    return `${dd}/${mm} ${HH}:${MIN}`;
  } catch {
    return iso;
  }
}
function fmtAge(ts) {
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s atrás`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m atrás`;
  const h = Math.round(min / 60);
  return `${h}h atrás`;
}
function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
// Link p/ Polymarket. Preferimos /event/<eventSlug> (página com todos os outcomes,
// que é o que o trader original viu). Quando o eventSlug ainda não voltou do
// enriquecimento (primeiro poll após nova posição), cai em /market/<slug>.
function polymarketMarketLinkHtml(p) {
  const label = p.market ?? p.slug ?? "";
  const slug = p.slug ?? "";
  const href = p.event_slug
    ? `https://polymarket.com/event/${encodeURIComponent(p.event_slug)}`
    : (slug ? `https://polymarket.com/market/${encodeURIComponent(slug)}` : null);
  const inner = `<span class="ellipsis" title="${escapeHtml(slug)}">${escapeHtml(label)}</span>`;
  if (!href) return inner;
  return `<a class="market-link" href="${href}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
}
function fmtEndDate(iso, negRisk, opts = {}) {
  if (!iso) return "—";
  const isoStr = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T23:59:59Z` : iso;
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return escapeHtml(iso);
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const HH = String(d.getHours()).padStart(2, "0");
  const MIN = String(d.getMinutes()).padStart(2, "0");
  const dateStr = `${dd}/${mm} ${HH}:${MIN}`;
  const days = Math.round((d.getTime() - Date.now()) / 86400000);
  let rel;
  if (days > 0) rel = `em ${days}d`;
  else if (days === 0) rel = "hoje";
  else rel = `há ${-days}d`;
  const negNote = negRisk ? " — neg-risk: pode resolver antes" : "";

  // Badge "vence em breve" (opcional): pill colorida quando 0 ≤ days ≤ 7,
  // tornando óbvio o que destrava em poucos dias na tabela de Posições.
  const highlight = opts.highlightShortDeadline === true;
  if (highlight && days >= 0 && days <= 7) {
    const cls = days === 0 ? "deadline-today" : days <= 3 ? "deadline-danger" : "deadline-warn";
    return `${dateStr} <span class="tag ${cls}">${rel}</span>` +
      (negNote ? `<span class="muted-2" title="${escapeHtml(negNote)}"> *</span>` : "");
  }
  return `${dateStr} <span class="muted" style="font-size:.7rem">(${rel})</span>` +
    (negNote ? `<span class="muted-2" title="${escapeHtml(negNote)}"> *</span>` : "");
}

function setColTotal(sel, value, formatter = fmtUsd) {
  const el = $(sel);
  if (!el) return;
  if (value === null || value === undefined) {
    el.textContent = "—";
    el.classList.remove("pos", "neg");
    return;
  }
  el.textContent = `(${formatter(value)})`;
  el.classList.toggle("pos", value >= 0);
  el.classList.toggle("neg", value < 0);
}

function renderWalletBanner(w) {
  const el = $("#walletBanner");
  if (!el) return;
  if (w && w.error && w.stale && w.lastSuccessAt) {
    el.style.display = "block";
    el.className = "banner warn";
    el.textContent = `⚠ Carteira desatualizada — exibindo snapshot de ${fmtAge(w.lastSuccessAt)}. Causa: ${w.error}`;
  } else if (w && w.error) {
    el.style.display = "block";
    el.className = "banner err";
    el.textContent = `⚠ Sem dados de carteira: ${w.error}`;
  } else {
    el.style.display = "none";
  }
}

// ---------- Helpers numéricos ----------
function pnlClass(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "muted";
  if (n > 0) return "pos";
  if (n < 0) return "neg";
  return "muted";
}

// Aplica classe pos/neg/muted no .value de um KPI inteiro (visual mais forte que o sub).
function colorizeKpiValue(kpiSel, n) {
  const kpi = $(kpiSel);
  if (!kpi) return;
  const isPos = typeof n === "number" && n > 0;
  const isNeg = typeof n === "number" && n < 0;
  kpi.classList.toggle("pos", isPos);
  kpi.classList.toggle("neg", isNeg);
}

// ---------- /api/stats ----------
async function refreshStats() {
  try {
    const stats = await fetch("/api/stats").then((r) => r.json());
    const w = stats.wallet ?? {};

    if (stats.version && $("#brandVersion")) $("#brandVersion").textContent = `v${stats.version}`;
    if (stats.version && $("#jackInTitle")) $("#jackInTitle").textContent = `Jack In - The Oracle v${stats.version}`;

    // ----- Linha 1: estado da carteira -----
    // KPI antigos vivem em #view-overview, que agora é dono do bundle v3 (React).
    // Quando o React monta, #tWallet some — pulamos toda a seção pra não jogar
    // exceções no console e impedir o resto da função de rodar.
    if ($("#tWallet")) {
    // Carteira total = cash + posições. Mostra a equação contábil explícita no sub.
    $("#tWallet").textContent = w.totalValue != null ? fmtUsd(w.totalValue) : "—";
    const cashStr = w.cashBalance != null ? fmtUsd(w.cashBalance) : "—";
    const posStr = w.walletValue != null ? fmtUsd(w.walletValue) : "—";
    $("#tWalletSub").textContent = `Dinheiro ${cashStr} · Posições ${posStr}`;

    // P/L total = realizado + não-realizado (a métrica que importa pra um gestor).
    const pnlTotal = stats.pnlTotalUsd;
    $("#tPnlTotal").textContent = pnlTotal != null ? fmtUsd(pnlTotal) : "—";
    colorizeKpiValue("#kPnlTotal", pnlTotal);
    const realiz = $("#tPnlRealiz");
    realiz.textContent = fmtUsd(stats.realizedPnl);
    realiz.className = pnlClass(stats.realizedPnl);
    const unreal = $("#tPnlUnrealiz");
    unreal.textContent = w.unrealizedPnl != null ? fmtUsd(w.unrealizedPnl) : "—";
    unreal.className = pnlClass(w.unrealizedPnl);

    // Capital em risco = mark-to-market das posições abertas (não inclui cash).
    $("#tCapitalRisk").textContent = stats.capitalAtRisk != null ? fmtUsd(stats.capitalAtRisk) : "—";
    const openCount = typeof w.activePositions === "number" ? w.activePositions : 0;
    const buckets = stats.deadlineBuckets;
    const le7Bucket = buckets?.le7d?.valueUsd ?? 0;
    const le7Note = buckets && le7Bucket > 0 ? ` · vence ≤7d: ${fmtUsd(le7Bucket)}` : "";
    $("#tCapitalRiskSub").textContent = `em ${openCount} posiç${openCount === 1 ? "ão" : "ões"} aberta${openCount === 1 ? "" : "s"}${le7Note}`;

    // ----- Linha 2: operação -----
    // Trades fechados (sells+redeems executados) é a base honesta do winRate.
    const closed = stats.closedTrades ?? 0;
    $("#tClosed").textContent = closed;
    $("#tW").textContent = stats.winners ?? 0;
    $("#tL").textContent = stats.losers ?? 0;
    $("#tWin").textContent = stats.winRate == null ? "—" : `${(stats.winRate * 100).toFixed(1)}%`;
    const pct = stats.winRate == null ? 0 : Math.max(0, Math.min(100, stats.winRate * 100));
    $("#winBar").style.width = `${pct}%`;
    // "Honestidade ativa": aponta quantas posições ainda estão em risco para
    // o gestor não ler "100%" como "o bot nunca perde".
    const warnEl = $("#tOpenWarning");
    if (openCount > 0 && closed > 0) {
      warnEl.style.display = "";
      warnEl.textContent = `⚠ ${openCount} aberta${openCount === 1 ? "" : "s"} pendente${openCount === 1 ? "" : "s"}`;
    } else {
      warnEl.style.display = "none";
    }

    // Em aberto: contagem + P/L não-realizado + capital empregado.
    $("#tOpen").textContent = openCount || "—";
    const tOpenPnl = $("#tOpenPnl");
    tOpenPnl.textContent = w.unrealizedPnl != null ? fmtUsd(w.unrealizedPnl) : "—";
    tOpenPnl.className = pnlClass(w.unrealizedPnl);
    $("#tOpenCapital").textContent = w.walletValue != null ? fmtUsd(w.walletValue) : "—";
    $("#tRedeem").textContent = w.redeemableCount ?? 0;
    $("#navPosCount").textContent = openCount;

    // Total negociado = sum(notionalUsd) sobre todas as compras filled/partial.
    const totalNotional = stats.totalNotionalUsd;
    const buys = stats.buysFilled ?? 0;
    $("#tTotalNotional").textContent = totalNotional != null ? fmtUsd(totalNotional) : "—";
    $("#tTotalNotionalSub").textContent = `${buys} compra${buys === 1 ? "" : "s"} executada${buys === 1 ? "" : "s"} · desde o início`;
    } // fim do guard #tWallet (bloco KPI antigo da Visão Geral)

    // ----- bot status + botões -----
    const status = $("#botStatus");
    status.classList.toggle("running", !!stats.botRunning);
    status.textContent = stats.botRunning ? "rodando" : "parado";
    $("#btnStop").disabled = !stats.botRunning;
    $("#btnStartInline").disabled = !!stats.botRunning;
    $("#btnStopInline").disabled = !stats.botRunning;

    // Motivo da última saída: quando o bot NÃO está rodando e morreu sozinho (não foi
    // o usuário que parou), expõe o porquê — senão "Iniciar" parece "não fazer nada"
    // (ex.: aborta no boot por MySQL indisponível). 0.5s no boot é o caso clássico.
    const exitMsg = $("#botExitMsg");
    if (exitMsg) {
      const ex = stats.botLastExit;
      const showExit = !stats.botRunning && ex && ex.reason && ex.reason !== "parado pelo usuário";
      exitMsg.style.display = showExit ? "" : "none";
      exitMsg.textContent = showExit ? `⚠ ${ex.reason}` : "";
      status.title = showExit ? ex.reason : "";
    }
    const configStatus = $("#configBotStatus");
    configStatus.classList.toggle("running", !!stats.botRunning);
    configStatus.textContent = stats.botRunning ? "rodando" : "parado";
    const dInput = $("#maxDurationDays");
    dInput.readOnly = !!stats.botRunning;
    dInput.classList.toggle("locked", !!stats.botRunning);
    if (stats.botRunning && typeof stats.maxMarketDurationDays === "number") {
      dInput.value = String(stats.maxMarketDurationDays);
    }
    const bInput = $("#betAmountUsd");
    bInput.readOnly = !!stats.botRunning;
    bInput.classList.toggle("locked", !!stats.botRunning);
    if (stats.botRunning && typeof stats.copyAmountUsd === "number") {
      bInput.value = String(stats.copyAmountUsd);
    }
    // Lock dos campos do modo balanceado enquanto o bot estiver rodando — mesma
    // lógica de "trava ao iniciar" dos campos básicos. Reflete o estado real do
    // bot quando ele expõe os valores via /api/stats.
    const balancerCheckbox = $("#balancerEnabled");
    balancerCheckbox.disabled = !!stats.botRunning;
    if (stats.botRunning && typeof stats.balancerEnabled === "boolean") {
      balancerCheckbox.checked = stats.balancerEnabled;
      $("#capFields").classList.toggle("hidden", !stats.balancerEnabled);
      $("#layer2Fields").classList.toggle("hidden", !stats.balancerEnabled);
    }
    for (const [field, statKey] of [
      ["#capMarketPct", "balancerCapMarketPct"],
      ["#capTraderPct", "balancerCapTraderPct"],
      ["#capGlobalPct", "balancerCapGlobalPct"],
    ]) {
      const el = $(field);
      el.readOnly = !!stats.botRunning;
      el.classList.toggle("locked", !!stats.botRunning);
      if (stats.botRunning && typeof stats[statKey] === "number") {
        el.value = String(stats[statKey]);
      }
    }
    const layer2Checkbox = $("#balancerLayer2Enabled");
    layer2Checkbox.disabled = !!stats.botRunning;
    if (stats.botRunning && typeof stats.balancerLayer2Enabled === "boolean") {
      layer2Checkbox.checked = stats.balancerLayer2Enabled;
    }
    const logFailedCheckbox = $("#logFailedTrades");
    logFailedCheckbox.disabled = !!stats.botRunning;
    if (stats.botRunning && typeof stats.logFailedTrades === "boolean") {
      logFailedCheckbox.checked = stats.logFailedTrades;
    }
    // Lock dos campos de mercados imediatos enquanto o bot roda — espelha o estado real.
    const immediateCheckbox = $("#immediateMarketsEnabled");
    immediateCheckbox.disabled = !!stats.botRunning;
    if (stats.botRunning && typeof stats.immediateMarketsEnabled === "boolean") {
      immediateCheckbox.checked = stats.immediateMarketsEnabled;
      $("#immediateFields").classList.toggle("hidden", !stats.immediateMarketsEnabled);
    }
    for (const [field, statKey] of [
      ["#immediatePctFreeCash", "immediateMarketsPctFreeCash"],
      ["#immediateIdleHours", "immediateMarketsIdleHours"],
    ]) {
      const el = $(field);
      el.readOnly = !!stats.botRunning;
      el.classList.toggle("locked", !!stats.botRunning);
      if (stats.botRunning && typeof stats[statKey] === "number") {
        el.value = String(stats[statKey]);
      }
    }
    // TTL é um <select> (sem readOnly): trava via disabled e reflete o valor do bot.
    const ttlSelect = $("#immediateTtlMin");
    ttlSelect.disabled = !!stats.botRunning;
    if (stats.botRunning && typeof stats.immediateMarketsTtlMin === "number") {
      ttlSelect.value = String(stats.immediateMarketsTtlMin);
    }

    renderWalletBanner(w);
    renderDeadlineBuckets(stats.deadlineBuckets);
    // navPosCount vive na nav legacy (visível quando o user sai da aba Presente).
    if ($("#navPosCount")) {
      const openCount = typeof w.activePositions === "number" ? w.activePositions : 0;
      $("#navPosCount").textContent = openCount;
    }
  } catch (err) {
    console.error("stats refresh failed", err);
  }
}

// ---------- "Por vencimento" (sidebar) ----------
const DEADLINE_ROWS = [
  { key: "le7d",   label: "≤ 7d",      cls: "deadline-danger" },
  { key: "d8to30", label: "8–30d",     cls: "deadline-warn" },
  { key: "d31to90",label: "31–90d",    cls: "deadline-mid" },
  { key: "gt90",   label: "> 90d",     cls: "deadline-far" },
  { key: "unknown",label: "sem data",  cls: "deadline-unknown" },
];

function renderDeadlineBuckets(buckets) {
  const el = $("#deadlineList");
  if (!el) return; // overview substituída por v3 React — sem deadline card legado.
  if (!buckets) {
    el.innerHTML = `<div class="empty">sem posições com valor.</div>`;
    $("#deadlineInfo").textContent = "";
    return;
  }
  const total = DEADLINE_ROWS.reduce((s, b) => s + (buckets[b.key]?.valueUsd ?? 0), 0);
  if (total <= 0) {
    el.innerHTML = `<div class="empty">sem posições com valor.</div>`;
    $("#deadlineInfo").textContent = "";
    return;
  }
  $("#deadlineInfo").textContent = fmtUsd(total);

  el.innerHTML = DEADLINE_ROWS
    .filter((row) => (buckets[row.key]?.valueUsd ?? 0) > 0 || (buckets[row.key]?.count ?? 0) > 0)
    .map((row) => {
      const b = buckets[row.key] ?? { count: 0, valueUsd: 0 };
      const pct = total > 0 ? (b.valueUsd / total) * 100 : 0;
      return `<div class="deadline-row">
        <div class="deadline-label"><span class="tag ${row.cls}">${row.label}</span></div>
        <div class="deadline-bar"><div class="deadline-fill ${row.cls}" style="width:${pct.toFixed(2)}%"></div></div>
        <div class="deadline-meta">${fmtUsd(b.valueUsd)} <span class="muted-2">· ${pct.toFixed(0)}%</span></div>
      </div>`;
    }).join("");
}

// ---------- /api/positions ----------
let positionsCache = [];
let positionsFilter = "all";
// Escopado a subtabs com data-filter (Posições). Há 2 conjuntos de botões
// (Visão Geral + aba Posições): clicar num sincroniza o ativo em ambos
// — marcamos por valor de data-filter, não por identidade do elemento.
$$(".subtab[data-filter]").forEach((b) => b.addEventListener("click", () => {
  $$(".subtab[data-filter]").forEach((x) => x.classList.toggle("active", x.dataset.filter === b.dataset.filter));
  positionsFilter = b.dataset.filter;
  renderPositions();
}));

async function refreshPositions() {
  try {
    const r = await fetch("/api/positions").then((r) => r.json());
    positionsCache = r.positions ?? [];
    renderPositions();
    renderComposition();
  } catch (err) {
    console.error("positions refresh failed", err);
  }
}

function filteredPositions() {
  switch (positionsFilter) {
    case "up": return positionsCache.filter((p) => typeof p.unrealized_pnl === "number" && p.unrealized_pnl > 0);
    case "redeem": return positionsCache.filter((p) => p.redeemable);
    default: return positionsCache;
  }
}

// ---------- Ordenação das posições (client-side, compartilhada pelas 2 tabelas) ----------
// Accessors espelham os guards de rowsHtmlForPositions: devolvem null exatamente
// onde o render mostra "—", pra esses valores caírem sempre no fim da ordenação.
const POS_ACCESSORS = {
  market: (p) => p.market ?? p.slug ?? "",
  outcome: (p) => p.outcome ?? "",
  invested: (p) => (typeof p.shares === "number" && typeof p.avg_price === "number") ? p.shares * p.avg_price : null,
  shares: (p) => typeof p.shares === "number" ? p.shares : null,
  current_price: (p) => typeof p.current_price === "number" ? p.current_price : null,
  value: (p) => (typeof p.shares === "number" && typeof p.current_price === "number") ? p.shares * p.current_price : null,
  unrealized_pnl: (p) => typeof p.unrealized_pnl === "number" ? p.unrealized_pnl : null,
  end_date_iso: (p) => {
    if (!p.end_date_iso) return null;
    // mesma normalização de fmtEndDate: YYYY-MM-DD puro vira fim do dia em UTC
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(p.end_date_iso) ? `${p.end_date_iso}T23:59:59Z` : p.end_date_iso;
    const t = Date.parse(iso);
    return Number.isNaN(t) ? null : t;
  },
  redeemable: (p) => p.redeemable ? 1 : 0,
};
const POS_TEXT_KEYS = new Set(["market", "outcome"]);
const POS_SORT_SEED = { key: "end_date_iso", dir: 1 }; // "Vence" crescente (vence primeiro no topo)

function restorePosSort() {
  try {
    const raw = localStorage.getItem("posSort");
    if (raw) {
      const s = JSON.parse(raw);
      if (s && POS_ACCESSORS[s.key] && (s.dir === 1 || s.dir === -1)) return { key: s.key, dir: s.dir };
    }
  } catch { /* valor corrompido → cai no seed */ }
  return { ...POS_SORT_SEED };
}
let posSort = restorePosSort();

function isEmptyVal(v) {
  return v === null || v === undefined || v === "" || (typeof v === "number" && Number.isNaN(v));
}

function applyPosSort(arr) {
  const get = POS_ACCESSORS[posSort.key];
  if (!get) return arr.slice();
  const isText = POS_TEXT_KEYS.has(posSort.key);
  const dir = posSort.dir;
  return arr.slice().sort((a, b) => {
    const va = get(a), vb = get(b);
    const ea = isEmptyVal(va), eb = isEmptyVal(vb);
    if (ea && eb) return 0;
    if (ea) return 1;   // nulos/ausentes sempre por último, independente da direção
    if (eb) return -1;
    const cmp = isText ? String(va).localeCompare(String(vb)) : (va - vb);
    return cmp * dir;
  });
}

// Reflete posSort nos dois cabeçalhos (classe + aria-sort), derivado do estado.
function syncPosHeaders() {
  $$(".tbl-pos thead th[data-sort-key]").forEach((th) => {
    const active = th.dataset.sortKey === posSort.key;
    th.classList.toggle("sort-asc", active && posSort.dir === 1);
    th.classList.toggle("sort-desc", active && posSort.dir === -1);
    if (active) th.setAttribute("aria-sort", posSort.dir === 1 ? "ascending" : "descending");
    else th.removeAttribute("aria-sort");
  });
}

// Clique no cabeçalho: mesma coluna inverte; nova coluna usa default por tipo
// (num/data começam desc, texto começa asc). Persiste e re-renderiza.
$$(".tbl-pos thead").forEach((thead) => {
  thead.addEventListener("click", (e) => {
    const th = e.target.closest("th[data-sort-key]");
    if (!th) return;
    const key = th.dataset.sortKey;
    if (key === posSort.key) {
      posSort.dir = -posSort.dir;
    } else {
      posSort.key = key;
      posSort.dir = th.dataset.sortType === "text" ? 1 : -1;
    }
    try { localStorage.setItem("posSort", JSON.stringify(posSort)); } catch { /* quota cheia */ }
    renderPositions();
  });
});

// `variant` = "full" (aba Posições, 9 colunas) ou "mini" (Visão Geral, 6 colunas
// sem Outcome/Cotas/Preço). Mesma fonte de dados; só o subset de células muda.
function rowsHtmlForPositions(positions, variant = "full") {
  const isMini = variant === "mini";
  const colspan = isMini ? 6 : 9;
  if (!positions.length) {
    return `<tr><td colspan="${colspan}" class="empty">Nenhuma posição.</td></tr>`;
  }
  return positions.map((p) => {
    const invested = (typeof p.shares === "number" && typeof p.avg_price === "number") ? p.shares * p.avg_price : null;
    const cur = (typeof p.shares === "number" && typeof p.current_price === "number") ? p.shares * p.current_price : null;
    const upnl = typeof p.unrealized_pnl === "number" ? p.unrealized_pnl : null;
    const statusTag = p.redeemable
      ? `<span class="tag resgatavel">Resgatável</span>`
      : `<span class="tag aberto">Aberta</span>`;
    const cellMercado = `<td data-label="Mercado">${polymarketMarketLinkHtml(p)}</td>`;
    const cellInvestido = `<td data-label="Investido">${invested == null ? "—" : fmtUsd(invested)}</td>`;
    const cellValor = `<td data-label="Valor">${cur == null ? "—" : fmtUsd(cur)}</td>`;
    const cellPnl = `<td data-label="P/L" class="${upnl != null && upnl > 0 ? "pos" : upnl != null && upnl < 0 ? "neg" : ""}">${upnl == null ? "—" : fmtUsdFull(upnl)}</td>`;
    const cellVence = `<td data-label="Vence">${fmtEndDate(p.end_date_iso, p.negative_risk, { highlightShortDeadline: true })}</td>`;
    const cellStatus = `<td data-label="Status">${statusTag}</td>`;
    if (isMini) {
      return `<tr>${cellMercado}${cellInvestido}${cellValor}${cellPnl}${cellVence}${cellStatus}</tr>`;
    }
    return `<tr>
      ${cellMercado}
      <td data-label="Opção">${escapeHtml(p.outcome ?? "")}</td>
      ${cellInvestido}
      <td data-label="Cotas">${typeof p.shares === "number" ? p.shares.toFixed(2) : "—"}</td>
      <td data-label="Preço">${typeof p.current_price === "number" ? p.current_price.toFixed(4) : "—"}</td>
      ${cellValor}
      ${cellPnl}
      ${cellVence}
      ${cellStatus}
    </tr>`;
  }).join("");
}

function renderPositions() {
  // mesma lista filtrada+ordenada alimenta as duas tabelas. Os totais (col-total)
  // continuam sobre o cache completo logo abaixo — comportamento intencional pra
  // o usuário ver "o que vê × o todo".
  const list = applyPosSort(filteredPositions());
  // A tabela "mini" vivia em #view-overview (substituído pelo v3 React). O
  // legacy renderiza só a tabela completa (#positionsBody2) na aba Futuro.
  const bodyMini = $("#positionsBody");
  if (bodyMini) bodyMini.innerHTML = rowsHtmlForPositions(list, "mini");
  $("#positionsBody2").innerHTML = rowsHtmlForPositions(list, "full");
  const countMini = $("#positionsCount");
  if (countMini) countMini.textContent = `(${list.length})`;
  $("#positionsCount2").textContent = `(${list.length})`;
  syncPosHeaders();

  // totais (sempre sobre o cache completo, não o filtrado)
  let inv = 0, val = 0, pnl = 0, hI = false, hV = false, hP = false;
  for (const p of positionsCache) {
    if (typeof p.shares === "number" && typeof p.avg_price === "number") { inv += p.shares * p.avg_price; hI = true; }
    if (typeof p.shares === "number" && typeof p.current_price === "number") { val += p.shares * p.current_price; hV = true; }
    if (typeof p.unrealized_pnl === "number") { pnl += p.unrealized_pnl; hP = true; }
  }
  // #totInvested/#totValue/#totPnl viviam em #view-overview — setColTotal já
  // é defensivo (testa querySelector). Os "2" continuam ativos na aba Futuro.
  setColTotal("#totInvested", hI ? inv : null);
  setColTotal("#totValue", hV ? val : null);
  setColTotal("#totPnl", hP ? pnl : null, fmtUsdFull);
  setColTotal("#totInvested2", hI ? inv : null);
  setColTotal("#totValue2", hV ? val : null);
  setColTotal("#totPnl2", hP ? pnl : null, fmtUsdFull);
}

// ---------- Composição da carteira (por categoria) ----------
const PIE_COLORS = ["#58a6ff","#3fb950","#f0883e","#bc8cff","#ec5f6e","#ffd166","#06b6d4","#a78bfa","#fb7185","#34d399"];

// Cor estável por rótulo (hash) — assim "Desporto" mantém a mesma cor entre polls,
// em vez de "pular" conforme o ranking muda.
function categoryColor(key) {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return PIE_COLORS[h % PIE_COLORS.length];
}

function renderComposition() {
  // Cards de composição vivem dentro de #view-overview — substituído pelo
  // bundle v3 (React) que renderiza o donut próprio. Pula renderização aqui.
  if (!$("#composBar")) return;
  // Agrega o valor (cotas × preço atual) por categoria. Posição sem categoria
  // (ainda carregando ou não-mapeada) cai em "Outros".
  const byCat = new Map();
  for (const p of positionsCache) {
    const val = (typeof p.shares === "number" && typeof p.current_price === "number") ? p.shares * p.current_price : 0;
    if (val <= 0) continue;
    const label = p.category || "Outros";
    byCat.set(label, (byCat.get(label) ?? 0) + val);
  }
  const items = Array.from(byCat, ([label, value]) => ({ label, value, colorKey: label }))
    .sort((a, b) => b.value - a.value);

  const total = items.reduce((s, x) => s + x.value, 0);
  $("#composTotal").textContent = total > 0 ? fmtUsd(total) : "—";
  $("#composInfo").textContent = items.length > 0 ? `${items.length} categoria${items.length === 1 ? "" : "s"}` : "";

  if (!items.length || total <= 0) {
    $("#composBar").innerHTML = "";
    $("#composList").innerHTML = `<div class="muted" style="font-size:.72rem">sem posições com valor.</div>`;
    $("#composBarMini").innerHTML = "";
    $("#composListMini").innerHTML = "";
    $("#composLeadName").textContent = "—";
    $("#composLeadSub").textContent = "";
    return;
  }

  // top 6 + agregado (raro com categorias, que costumam ser ≤13)
  const top = items.slice(0, 6);
  const restValue = items.slice(6).reduce((s, x) => s + x.value, 0);
  if (restValue > 0) top.push({ label: `outros (${items.length - 6})`, value: restValue, colorKey: "__overflow__" });

  const barHtml = top.map((x) => {
    const pct = (x.value / total * 100).toFixed(2);
    return `<div class="seg" title="${escapeHtml(x.label)}: ${fmtUsd(x.value)} (${pct}%)" style="width:${pct}%;background:${categoryColor(x.colorKey)}"></div>`;
  }).join("");
  $("#composBar").innerHTML = barHtml;
  $("#composBarMini").innerHTML = barHtml;

  // card compacto (mobile): categoria líder + sua participação + nº de categorias
  const lead = items[0];
  $("#composLeadName").textContent = lead.label;
  const leadPct = (lead.value / total * 100).toFixed(0);
  $("#composLeadSub").textContent = `${leadPct}% · ${items.length} categoria${items.length === 1 ? "" : "s"}`;

  $("#composList").innerHTML = top.map((x) => {
    const pct = (x.value / total * 100).toFixed(1);
    return `<div class="compos-item">
      <span><span class="dot" style="background:${categoryColor(x.colorKey)}"></span><span class="label ellipsis" title="${escapeHtml(x.label)}">${escapeHtml(x.label)}</span></span>
      <span>${fmtUsd(x.value)} <span class="muted-2">· ${pct}%</span></span>
    </div>`;
  }).join("");

  // Versão mobile (#kCompos): todas as categorias, sem agregação "outros".
  $("#composListMini").innerHTML = items.map((x) => {
    const pct = (x.value / total * 100).toFixed(1);
    return `<div class="compos-item">
      <span><span class="dot" style="background:${categoryColor(x.colorKey)}"></span><span class="label ellipsis" title="${escapeHtml(x.label)}">${escapeHtml(x.label)}</span></span>
      <span>${fmtUsd(x.value)} <span class="muted-2">· ${pct}%</span></span>
    </div>`;
  }).join("");
}

// ---------- /api/trades (Histórico) ----------
// Alternável via subtabs: effective = só executados, all = tudo.

let historyFilter = "effective";

function restoreHistoryFilter() {
  try {
    const saved = localStorage.getItem("historyFilter");
    if (saved === "effective" || saved === "all") historyFilter = saved;
  } catch { /* ignore */ }
}
restoreHistoryFilter();

$$(".subtab[data-history-filter]").forEach((b) => {
  b.addEventListener("click", () => {
    historyFilter = b.dataset.historyFilter;
    try { localStorage.setItem("historyFilter", historyFilter); } catch { /* ignore */ }
    syncHistorySubtabs();
    refreshTrades({ showLoading: true });
  });
});

function syncHistorySubtabs() {
  $$(".subtab[data-history-filter]").forEach((b) => {
    b.classList.toggle("active", b.dataset.historyFilter === historyFilter);
  });
}
syncHistorySubtabs();

async function refreshTrades({ showLoading = false } = {}) {
  const historyUrl = historyFilter === "effective"
    ? "/api/trades?limit=200&statuses=filled,partial,redeem"
    : "/api/trades?limit=50";
  const loadingEl = $("#historyLoading");
  if (showLoading && loadingEl) loadingEl.hidden = false;
  try {
    const historyRes = await fetch(historyUrl).then((r) => r.json());
    const history = historyRes.trades ?? [];
    $("#historyBody").innerHTML = rowsHtmlForHistory(history);
    $("#historyCount").textContent = `(${history.length})`;
  } catch (err) {
    console.error("trades refresh failed", err);
  } finally {
    if (loadingEl) loadingEl.hidden = true;
  }
}

const SIDE_LABEL = { buy: "compra", sell: "venda", redeem: "resgate" };
const STATUS_LABEL = { filled: "preenchida", partial: "parcial", failed: "falhou", redeem: "resgate", unknown: "?" };

function rowsHtmlForHistory(trades) {
  if (!trades.length) return `<tr><td colspan="10" class="empty">Sem trades.</td></tr>`;
  return trades.map((t) => `<tr>
    <td data-label="Data/Hora">${fmtDateTime(t.ts)}</td>
    <td data-label="Lado"><span class="tag ${t.side}">${SIDE_LABEL[t.side] ?? t.side}</span></td>
    <td data-label="Status"><span class="tag ${t.status}">${STATUS_LABEL[t.status] ?? t.status}</span></td>
    <td data-label="Mercado"><span class="ellipsis" title="${escapeHtml(t.market ?? "")}">${escapeHtml(t.title ?? t.market ?? "")}</span></td>
    <td data-label="Vencimento">${fmtEndDate(t.end_date_iso, null)}</td>
    <td data-label="Opção">${escapeHtml(t.outcome)}</td>
    <td data-label="Cotas">${t.sharesFilled?.toFixed(2) ?? "—"}</td>
    <td data-label="Preço">${t.fillPriceAvg?.toFixed(4) ?? "—"}</td>
    <td data-label="USD">${fmtUsd(t.notionalUsd)}</td>
    <td data-label="P/L" class="${(t.pnlRealizedUsd ?? 0) > 0 ? "pos" : (t.pnlRealizedUsd ?? 0) < 0 ? "neg" : ""}">${t.pnlRealizedUsd === undefined ? "—" : fmtUsd(t.pnlRealizedUsd)}</td>
  </tr>`).join("");
}

// ---------- /api/leaders ----------
let leadersCache = { leaders: [], total: 0, effectiveTotal: 0 };

function renderLeaders() {
  const { leaders, total } = leadersCache;
  $("#leadersCount").textContent = `(${total})`;

  const visible = leaders.slice(0, 10);
  if (!visible.length) {
    $("#leadersList").innerHTML = `<div class="empty">Nenhum trader sendo espelhado ainda.</div>`;
    return;
  }
  $("#leadersList").innerHTML = visible.map((l, i) => {
    const short = l.wallet.slice(0, 6) + "…" + l.wallet.slice(-4);
    // Lado direito muda de "mercados/cotas" para "trades/PnL" no modo Com efeito.
    let metaHtml;
    if (l.effective) {
      const pnlCls = pnlClass(l.pnlRealizedUsd);
      metaHtml = `
        <div>${l.tradesCopied} trade${l.tradesCopied === 1 ? "" : "s"}</div>
        <div class="${pnlCls}">${fmtUsd(l.pnlRealizedUsd)}</div>`;
    } else {
      const expColor = l.marketsHeld > 0 ? "pos" : "muted-2";
      metaHtml = `
        <div class="${expColor}">${l.marketsHeld} mercado${l.marketsHeld === 1 ? "" : "s"}</div>
        <div class="muted-2">${l.totalBotShares > 0 ? l.totalBotShares.toFixed(0) + " cotas" : "—"}</div>`;
    }
    const subInfo = l.effective
      ? `${l.tradesSeen} vistos · ${l.marketsHeld} aberto${l.marketsHeld === 1 ? "" : "s"}`
      : `${l.tradesSeen} trades vistos`;
    return `<div class="leader-row${l.effective ? " effective" : ""}">
      <span class="leader-rank">${i + 1}</span>
      <div style="min-width:0;flex:1">
        <div class="leader-name ellipsis" title="${escapeHtml(l.wallet)}">${escapeHtml(short)}</div>
        <div class="leader-wallet">${subInfo}</div>
      </div>
      <div class="leader-meta">${metaHtml}</div>
    </div>`;
  }).join("");
}

async function refreshLeaders() {
  try {
    const r = await fetch("/api/leaders").then((r) => r.json());
    leadersCache = {
      leaders: r.leaders ?? [],
      total: r.total ?? 0,
      effectiveTotal: r.effectiveTotal ?? 0,
    };
    renderLeaders();
  } catch (err) {
    console.error("leaders refresh failed", err);
    $("#leadersList").innerHTML = `<div class="empty">erro ao buscar leaders</div>`;
  }
}

// ---------- /api/activity ----------
const ACTIVITY_ICON = {
  "copiando COMPRA": { tag: "buy", label: "COMPRA" },
  "copiando VENDA": { tag: "sell", label: "VENDA" },
  "COMPRA: fill recuperado via activity": { tag: "filled", label: "EXECUTADA" },
  "VENDA: fill recuperado via activity": { tag: "filled", label: "EXECUTADA" },
  "COMPRA falhou": { tag: "failed", label: "FALHA" },
  "VENDA falhou": { tag: "failed", label: "FALHA" },
  "COMPRA pulada": { tag: "unknown", label: "PULADA" },
  "saldo insuficiente detectado": { tag: "failed", label: "SEM $$" },
};
function classifyActivity(msg) {
  if (typeof msg !== "string") return { tag: "unknown", label: "?" };
  for (const key of Object.keys(ACTIVITY_ICON)) {
    if (msg.includes(key)) return ACTIVITY_ICON[key];
  }
  return { tag: "unknown", label: "?" };
}

// Deriva colunas "Tamanho" e "Detalhe" a partir do payload bruto do evento.
// Cada msg carrega um conjunto diferente de campos (ver src/bot/copier.ts).
function activityRow(e) {
  const msg = typeof e.msg === "string" ? e.msg : "";
  if (msg.includes("copiando COMPRA")) {
    const usd = typeof e.amountUsd === "number" ? fmtUsd(e.amountUsd) : "—";
    const src = typeof e.sourceShares === "number" ? `${e.sourceShares.toFixed(2)} sh do trader` : "";
    const sizing = e.sizing ? `sizing: ${e.sizing}` : "";
    return { size: usd, detail: [src, sizing].filter(Boolean).join(" · ") };
  }
  if (msg.includes("copiando VENDA")) {
    const sh = typeof e.botSharesToSell === "number" ? `${e.botSharesToSell.toFixed(2)} sh` : "—";
    return { size: sh, detail: "" };
  }
  if (msg.includes("fill recuperado via activity")) {
    const sh = typeof e.shares === "number" ? `${e.shares.toFixed(2)} sh` : "—";
    const pr = typeof e.price === "number" ? `@${e.price.toFixed(4)}` : "";
    return { size: sh, detail: ["recuperado via /activity", pr].filter(Boolean).join(" ") };
  }
  if (msg.includes("falhou")) {
    return { size: "—", detail: typeof e.err === "string" ? e.err : "" };
  }
  if (msg.includes("saldo insuficiente")) {
    return { size: "—", detail: "pulando compras deste ciclo" };
  }
  if (msg.includes("COMPRA pulada")) {
    return { size: "—", detail: typeof e.reason === "string" ? e.reason : "" };
  }
  return { size: "—", detail: "" };
}

function fmtActivityTime(t) {
  if (!t) return "—";
  try {
    const d = new Date(t);
    if (isNaN(d.getTime())) return "—";
    return d.toLocaleTimeString();
  } catch { return "—"; }
}

async function refreshActivity() {
  try {
    const r = await fetch("/api/activity?limit=60").then((r) => r.json());
    const events = r.events ?? [];
    $("#activitiesCount").textContent = `(${events.length})`;
    if (!events.length) {
      $("#activitiesBody").innerHTML = `<tr><td colspan="7" class="empty">Sem atividade recente.</td></tr>`;
      return;
    }
    $("#activitiesBody").innerHTML = events.map((e) => {
      const info = classifyActivity(e.msg);
      const ts = fmtActivityTime(e.time);
      const slug = e.slug ?? e.market ?? "";
      const outcome = e.outcome ?? "";
      const trader = typeof e.trader === "string" ? e.trader.slice(0, 6) + "…" + e.trader.slice(-4) : "";
      const { size, detail } = activityRow(e);
      return `<tr>
        <td data-label="Hora">${ts}</td>
        <td data-label="Tipo"><span class="tag ${info.tag}">${info.label}</span></td>
        <td data-label="Mercado"><span class="ellipsis" title="${escapeHtml(slug)}">${escapeHtml(slug || e.msg || "")}</span></td>
        <td data-label="Opção">${escapeHtml(outcome)}</td>
        <td data-label="Trader" title="${escapeHtml(e.trader ?? "")}">${escapeHtml(trader)}</td>
        <td data-label="Tamanho">${escapeHtml(size)}</td>
        <td data-label="Detalhe"><span class="ellipsis" title="${escapeHtml(detail)}">${escapeHtml(detail)}</span></td>
      </tr>`;
    }).join("");
  } catch (err) {
    console.error("activity refresh failed", err);
    $("#activitiesBody").innerHTML = `<tr><td colspan="7" class="empty">erro ao buscar atividade</td></tr>`;
  }
}

// ---------- /api/log ----------
const LEVEL_NAMES = { 10: "trace", 20: "debug", 30: "info", 40: "warn", 50: "error", 60: "fatal" };
let logTimer = null;

async function refreshLog() {
  if (!$("#view-config").classList.contains("active")) return;
  const limit = Number($("#logLimit").value);
  const level = Number($("#logLevel").value);
  try {
    const r = await fetch(`/api/log?limit=${limit}&level=${level}`).then((r) => r.json());
    renderLog(r.entries ?? []);
    $("#logInfo").textContent = `${(r.entries ?? []).length} linhas`;
  } catch (err) {
    $("#logInfo").textContent = "erro ao buscar log";
    console.error(err);
  }
}

function shortVal(v) {
  if (typeof v === "string") return v.length > 120 ? v.slice(0, 117) + "..." : v;
  return JSON.stringify(v);
}

function renderLog(entries) {
  $("#logBody").innerHTML = entries.map((e) => {
    const lvl = typeof e.level === "number" ? e.level : 30;
    const lvlName = LEVEL_NAMES[lvl] ?? String(lvl);
    const ts = e.time ? new Date(e.time).toLocaleTimeString() : "";
    const msg = e.msg ?? e.raw ?? "";
    const extra = { ...e };
    delete extra.level; delete extra.time; delete extra.msg;
    delete extra.hostname; delete extra.pid; delete extra.raw;
    const extraStr = Object.keys(extra).length
      ? " " + Object.entries(extra).map(([k, v]) => `${k}=${shortVal(v)}`).join(" ")
      : "";
    return `<div class="log-row">
      <span class="ts">${ts}</span>
      <span class="lvl lvl-${lvlName}">${lvlName}</span>
      <span class="msg">${escapeHtml(String(msg))}</span>
      <span class="ctx">${escapeHtml(extraStr)}</span>
    </div>`;
  }).join("");
}

function setupLogAuto() {
  if (logTimer) { clearInterval(logTimer); logTimer = null; }
  if ($("#logAuto").checked) logTimer = setInterval(refreshLog, 5000);
}

$("#btnRefreshLog").addEventListener("click", refreshLog);
$("#logLevel").addEventListener("change", refreshLog);
$("#logLimit").addEventListener("change", refreshLog);
$("#logAuto").addEventListener("change", setupLogAuto);

// ---------- Start/Stop ----------
// Clampa a % de cap em [0, 100], aceitando frações (passo do input é 0.5 / 1).
// O backend (zod) revalida; isso aqui é UX.
function clampPct(v, fallback) {
  if (!Number.isFinite(v) || v < 0) return fallback;
  if (v > 100) return 100;
  return v;
}

async function startBot() {
  $("#btnStartInline").disabled = true;
  const rawDays = Number($("#maxDurationDays").value);
  const days = Number.isFinite(rawDays) && rawDays >= 0 && rawDays <= 365 ? Math.round(rawDays) : 2;
  localStorage.setItem("maxDurationDays", String(days));
  const rawBet = Number($("#betAmountUsd").value);
  // snap ao passo de 0.25 e clampa a [0.25, 5]; o backend revalida o teto
  const bet = Number.isFinite(rawBet) && rawBet > 0
    ? Math.min(5, Math.max(0.25, Math.round(rawBet / 0.25) * 0.25))
    : 1;
  localStorage.setItem("betAmountUsd", String(bet));

  const balancerEnabled = $("#balancerEnabled").checked;
  localStorage.setItem("balancerEnabled", balancerEnabled ? "true" : "false");

  const logFailedTrades = $("#logFailedTrades").checked;
  localStorage.setItem("logFailedTrades", logFailedTrades ? "true" : "false");

  const immediateMarketsEnabled = $("#immediateMarketsEnabled").checked;
  localStorage.setItem("immediateMarketsEnabled", immediateMarketsEnabled ? "true" : "false");

  const body = {
    maxMarketDurationDays: days,
    copyAmountUsd: bet,
    balancerEnabled,
    immediateMarketsEnabled,
    logFailedTrades,
  };
  if (balancerEnabled) {
    const capMarket = clampPct(Number($("#capMarketPct").value), 5);
    const capTrader = clampPct(Number($("#capTraderPct").value), 15);
    const capGlobal = clampPct(Number($("#capGlobalPct").value), 80);
    localStorage.setItem("capMarketPct", String(capMarket));
    localStorage.setItem("capTraderPct", String(capTrader));
    localStorage.setItem("capGlobalPct", String(capGlobal));
    body.balancerCapMarketPct = capMarket;
    body.balancerCapTraderPct = capTrader;
    body.balancerCapGlobalPct = capGlobal;

    const layer2 = $("#balancerLayer2Enabled").checked;
    localStorage.setItem("balancerLayer2Enabled", layer2 ? "true" : "false");
    body.balancerLayer2Enabled = layer2;
  }
  if (immediateMarketsEnabled) {
    const pct = clampPct(Number($("#immediatePctFreeCash").value), 20);
    const rawTtl = Number($("#immediateTtlMin").value);
    const ttlMin = [5, 30, 60, 120, 240].includes(rawTtl) ? rawTtl : 120;
    const rawIdle = Number($("#immediateIdleHours").value);
    const idleHours = Number.isFinite(rawIdle) && rawIdle >= 0 && rawIdle <= 168 ? rawIdle : 2;
    localStorage.setItem("immediatePctFreeCash", String(pct));
    localStorage.setItem("immediateTtlMin", String(ttlMin));
    localStorage.setItem("immediateIdleHours", String(idleHours));
    body.immediateMarketsPctFreeCash = pct;
    body.immediateMarketsTtlMin = ttlMin;
    body.immediateMarketsIdleHours = idleHours;
  }
  await fetch("/api/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  setTimeout(refreshStats, 300);
}

async function stopBot() {
  $("#btnStop").disabled = true;
  $("#btnStopInline").disabled = true;
  await fetch("/api/stop", { method: "POST" });
  setTimeout(refreshStats, 300);
}

$("#btnStartInline").addEventListener("click", startBot);
$("#btnStop").addEventListener("click", stopBot);
$("#btnStopInline").addEventListener("click", stopBot);

// ---------- Registros falhados (contagem + purge) ----------
let lastFailedCount = 0;
async function refreshFailedCount() {
  try {
    const res = await fetch("/api/operations/failed-count").then((r) => r.json());
    lastFailedCount = typeof res.count === "number" ? res.count : 0;
    $("#failedCount").textContent = lastFailedCount.toLocaleString("pt-BR");
  } catch (err) {
    console.error("failed-count refresh failed", err);
  }
}
async function purgeFailed() {
  const ok = window.confirm(
    `Apagar permanentemente ${lastFailedCount.toLocaleString("pt-BR")} registro(s) ` +
      `de trades falhados? Esta ação não pode ser desfeita.`,
  );
  if (!ok) return;
  const btn = $("#purgeFailedBtn");
  btn.disabled = true;
  try {
    await fetch("/api/operations/purge-failed", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    });
    await refreshFailedCount();
    refreshTrades();
  } catch (err) {
    console.error("purge failed", err);
  } finally {
    btn.disabled = false;
  }
}
$("#purgeFailedBtn").addEventListener("click", purgeFailed);

// ---------- Cards colapsáveis ----------
// Estado padrão (HTML) = "collapsed". O usuário pode persistir a preferência
// individual de cada card via localStorage.
// Clique em qualquer ponto do .card-head expande/colapsa, exceto se o clique
// originar de um controle interativo do próprio head (ex.: .subtabs).
$$(".card.collapsible").forEach((card) => {
  const head = card.querySelector(".card-head");
  if (!head || !card.id) return;
  const id = card.id;
  try {
    const saved = localStorage.getItem(`cardCollapsed:${id}`);
    if (saved === "1") card.classList.add("collapsed");
    else if (saved === "0") card.classList.remove("collapsed");
  } catch { /* ignore */ }
  head.addEventListener("click", (e) => {
    if (e.target.closest(".subtabs")) return;
    const isCollapsed = card.classList.toggle("collapsed");
    try { localStorage.setItem(`cardCollapsed:${id}`, isCollapsed ? "1" : "0"); } catch { /* ignore */ }
  });
});

// Side-effects específicos do card de Logs: limpar altura forçada pelo
// syncLogsHeight ao colapsar e pausar/retomar o auto-refresh — não faz sentido
// puxar /api/log a cada 5s se nada está renderizado. A handler genérica acima
// já cuida do toggle da classe e da persistência (cardCollapsed:logsCard).
{
  const card = $("#logsCard");
  const head = card?.querySelector(".card-head");
  if (card && head) {
    const applySideEffects = () => {
      if (card.classList.contains("collapsed")) {
        card.style.height = "";
        if (logTimer) { clearInterval(logTimer); logTimer = null; }
      } else {
        syncLogsHeight();
        if ($("#view-config")?.classList.contains("active")) {
          refreshLog();
          setupLogAuto();
        }
      }
    };
    applySideEffects();
    head.addEventListener("click", (e) => {
      if (e.target.closest(".subtabs")) return;
      applySideEffects();
    });
  }
}

// Config-blocks colapsáveis (ex.: Trade avançado dentro do Jack In).
// SEM persistência — sempre começa fechado a cada carregamento da página.
$$(".config-block.collapsible").forEach((block) => {
  const head = block.querySelector(".config-block-head");
  head?.addEventListener("click", () => block.classList.toggle("collapsed"));
});

// ---------- Boot + polling ----------
refreshStats();
refreshPositions();
refreshTrades();
refreshLeaders();
refreshActivity();
refreshFailedCount();
setInterval(refreshStats, 5000);
setInterval(refreshPositions, 15000);
setInterval(refreshTrades, 5000);
setInterval(refreshLeaders, 30000);
setInterval(refreshActivity, 10000);

// Bridge para o bundle v3 (React) — evita reimplementar payload de balancer.
// A v3 chama window.theOracleBot.start/stop e leverages a lógica existente
// (clamp, payload completo de capMarket/Trader/Global, layer2, persistência).
window.theOracleBot = { start: startBot, stop: stopBot };
