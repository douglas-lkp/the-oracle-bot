// Helpers compartilhados da aba Extrato 2 — formatação, filtro de período e a
// ponte com os dados reais (/api/extrato). Função pura + um hook de polling.
import { useSyncExternalStore } from "react";
import { useFetchOnVisible } from "../adapters/api.js";

// ── Helpers de formatação ──────────────────────────────────────────
function pad(n) { return String(n).padStart(2, "0"); }

// ISO (UTC) → "YYYY-MM-DD HH:mm:ss" em horário local.
export function tsToLocal(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso ?? "");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
export function txDate(s) { return s.slice(0, 10); }
export function txTime(s) { return s.slice(11); }

// Versões compactas para o mobile: "YYYY-MM-DD …" → "DD-MM"; "HH:mm:ss" → "HH:mm".
export function txDateShort(s) { return `${s.slice(8, 10)}-${s.slice(5, 7)}`; }
export function txTimeShort(s) { return txTime(s).slice(0, 5); }

// ── Detecção de viewport mobile ────────────────────────────────────
// Mesmo padrão de main.jsx, mas com breakpoint 640 para casar com o @media
// (max-width: 640px) do extrato em styles.css — JS e CSS em lockstep.
const MOBILE_BREAKPOINT = 640;
function subscribeViewport(cb) {
  window.addEventListener("resize", cb);
  return () => window.removeEventListener("resize", cb);
}
function getIsMobile() { return window.innerWidth <= MOBILE_BREAKPOINT; }
export function useIsMobile() {
  return useSyncExternalStore(subscribeViewport, getIsMobile, () => false);
}

export function fmtMoney(n, withSign = false) {
  const v = typeof n === "number" && Number.isFinite(n) ? n : 0;
  const abs = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (v < 0) return `−$${abs}`;
  return withSign ? `+$${abs}` : `$${abs}`;
}

export function totals(list) {
  let inflow = 0;
  let outflow = 0;
  for (const t of list) {
    if (t.amt > 0) inflow += t.amt;
    else if (t.amt < 0) outflow += t.amt;
  }
  return { inflow, outflow, net: inflow + outflow };
}

// ── Período (filtro client-side sobre as linhas já buscadas) ───────
// 1 fetch do ledger completo (KB), filtro instantâneo no browser. O saldo do
// header e o saldo por linha continuam cumulativos desde o início (vêm de
// buildExtrato) — o período só decide QUAIS linhas exibir.
const MONTH_FULL = ["JANEIRO", "FEVEREIRO", "MARÇO", "ABRIL", "MAIO", "JUNHO", "JULHO", "AGOSTO", "SETEMBRO", "OUTUBRO", "NOVEMBRO", "DEZEMBRO"];
const MONTH_ABBR = ["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT", "NOV", "DEZ"];

export function periodOptions(now, layout) {
  const m = now.getMonth();
  const y = now.getFullYear();
  let pm = m - 1;
  let py = y;
  if (pm < 0) { pm = 11; py -= 1; }
  if (layout === "mobile") {
    return [
      { key: "24h",       label: "24H" },
      { key: "7d",        label: "7D" },
      { key: "prevmonth", label: MONTH_ABBR[pm] },
      { key: "month",     label: MONTH_ABBR[m] },
      { key: "ytd",       label: "YTD" },
    ];
  }
  return [
    { key: "24h",       label: "24H" },
    { key: "7d",        label: "7 DIAS" },
    { key: "prevmonth", label: `${MONTH_FULL[pm]} ${py}` },
    { key: "month",     label: `${MONTH_FULL[m]} ${y}` },
    { key: "ytd",       label: "YTD" },
    { key: "all",       label: "TUDO" },
  ];
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function filterByPeriod(tx, key, now) {
  if (key === "all") return tx;
  return tx.filter((t) => {
    const d = new Date(t.ts);
    if (Number.isNaN(d.getTime())) return false;
    if (key === "24h")   return now.getTime() - d.getTime() <= DAY_MS;
    if (key === "7d")    return now.getTime() - d.getTime() <= 7 * DAY_MS;
    if (key === "month") return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
    if (key === "prevmonth") {
      let pm = now.getMonth() - 1;
      let py = now.getFullYear();
      if (pm < 0) { pm = 11; py -= 1; }
      return d.getFullYear() === py && d.getMonth() === pm;
    }
    if (key === "ytd")   return d.getFullYear() === now.getFullYear();
    return true;
  });
}

// ── Ponte com os dados reais (/api/extrato) ────────────────────────
// tx é { ts, dateStr, desc, cat, amt, saldoUsd } e account é { balance }.
// As linhas vêm cronológicas (asc) do backend; exibimos do mais recente
// pro mais antigo (reverse).
function adaptExtrato(raw) {
  const rows = Array.isArray(raw?.rows) ? raw.rows : [];
  const summary = raw?.summary ?? null;
  const tx = rows
    .map((r) => ({
      ts: r.ts,
      dateStr: tsToLocal(r.ts),
      desc: r.descricao,
      cat: r.tipo,
      amt: r.valorUsd,
      saldoUsd: r.saldoUsd,
    }))
    .reverse();
  return {
    tx,
    account: { balance: summary?.saldoFinalUsd ?? 0 },
    summary,
  };
}

export function useExtrato() {
  // Busca no load e revalida ao reabrir a aba (stale-while-revalidate sob
  // demanda — ver useFetchOnVisible). Sem polling em background: o componente
  // fica montado o tempo todo (ver ExtratoApp em main.jsx) e o filtro de período
  // persiste entre idas/voltas; o re-fetch só dispara quando #view-extrato volta
  // a ficar ativa, momento em que o frescor importa.
  return useFetchOnVisible("/api/extrato", adaptExtrato, { viewSelector: "#view-extrato" });
}
