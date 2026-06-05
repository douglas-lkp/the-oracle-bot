// Helpers de formatação — pt-BR, espelhando o handoff.

export function fmtTime(d) {
  return d.toLocaleTimeString("pt-BR", { hour12: false });
}

export function fmtTimeShort(d) {
  return d.toLocaleTimeString("pt-BR", { hour12: false, hour: "2-digit", minute: "2-digit" });
}

export function fmtDateTime(d) {
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, "0");
  const mn = String(d.getMinutes()).padStart(2, "0");
  return `${dd}/${mm}/${yy} ${hh}:${mn}`;
}

export function fmtRel(d, now = new Date()) {
  const s = Math.max(0, Math.round((now - d) / 1000));
  if (s < 60) return `há ${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `há ${m}m`;
  const h = Math.floor(m / 60);
  return `há ${h}h${m % 60 ? ` ${m % 60}m` : ""}`;
}

export function fmtRelFuture(d, now = new Date()) {
  let s = Math.round((d - now) / 1000);
  if (s <= 0) return "agora";
  if (s < 60) return `em ${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `em ${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `em ${h}h${m % 60 ? ` ${m % 60}m` : ""}`;
  const dy = Math.floor(h / 24);
  return `em ${dy}d`;
}

export function fmtUSD(n, opts = {}) {
  const { sign = false, digits = 2 } = opts;
  if (n == null || !Number.isFinite(n)) return "—";
  const abs = Math.abs(n).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  if (n < 0) return `−$${abs}`;
  return sign ? `+$${abs}` : `$${abs}`;
}

export function fmtPct(n, opts = {}) {
  const { sign = false, digits = 1 } = opts;
  if (n == null || isNaN(n)) return "—";
  const v = (n * 100).toFixed(digits);
  if (sign && n > 0) return `+${v}%`;
  return `${v}%`;
}

// Idade de um timestamp (ms) — espelha fmtAge do painel clássico (app.js) para
// banners de snapshot stale ("3m atrás"). Mantém paridade textual entre as telas.
export function fmtAge(ts) {
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s atrás`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m atrás`;
  const h = Math.round(min / 60);
  return `${h}h atrás`;
}

export function formatUptime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return `${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`;
}
