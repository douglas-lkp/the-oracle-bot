import { useMemo } from "react";

// Donut chart com label central. Portado 1:1 do handoff.
export function Donut({ data, size = 160, thickness = 16, centerLabel, centerSub, palette }) {
  const total = data.reduce((a, b) => a + b.value, 0);
  const r = size / 2 - thickness / 2 - 1;
  const c = size / 2;
  const circ = 2 * Math.PI * r;
  let offset = 0;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <circle cx={c} cy={c} r={r} fill="none" stroke="var(--surf-2)" strokeWidth={thickness} />
      {total > 0 && data.map((d, i) => {
        const len = (d.value / total) * circ;
        const seg = (
          <circle
            key={i}
            cx={c} cy={c} r={r} fill="none"
            stroke={palette[d.key] || "var(--ink-dim)"}
            strokeWidth={thickness}
            strokeDasharray={`${len} ${circ - len}`}
            strokeDashoffset={-offset}
            transform={`rotate(-90 ${c} ${c})`}
          />
        );
        offset += len;
        return seg;
      })}
      {centerLabel && (
        <text x={c} y={c - 2} textAnchor="middle"
          style={{
            fill: "var(--ink)",
            font: "500 18px ui-monospace, Menlo, monospace",
            letterSpacing: "-0.01em",
          }}>{centerLabel}</text>
      )}
      {centerSub && (
        <text x={c} y={c + 16} textAnchor="middle"
          style={{
            fill: "var(--ink-faint)",
            font: "10px ui-monospace, Menlo, monospace",
            letterSpacing: ".08em",
            textTransform: "uppercase",
          }}>{centerSub}</text>
      )}
    </svg>
  );
}

export function AreaChart({ data, w = 600, h = 160, color = "var(--matrix)", showGrid = true, showLastDot = true, yZero = true, padX = 4, fmt = null }) {
  const gradId = useMemo(() => "g" + Math.random().toString(36).slice(2, 8), []);
  if (!data || data.length < 2) return null;
  const min = Math.min(...data, yZero ? 0 : Infinity);
  const max = Math.max(...data, 0);
  const range = (max - min) || 1;
  const stepX = (w - padX * 2) / (data.length - 1);
  const y = (v) => h - ((v - min) / range) * (h - 16) - 8;
  const path = data.map((v, i) => `${i ? "L" : "M"}${(padX + i * stepX).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  const area = `${path} L${(padX + (data.length - 1) * stepX).toFixed(1)} ${h} L${padX} ${h} Z`;
  const lastX = padX + (data.length - 1) * stepX;
  const lastVal = data[data.length - 1];
  const lastY = y(lastVal);
  const zeroY = yZero ? y(0) : null;

  // Codificação por sinal: vermelho abaixo do break-even, verde acima, com corte
  // exato na linha do zero (gradiente em userSpaceOnUse alinhado ao zeroY do gráfico).
  // Sem yZero (zero fora do range) cai no comportamento monocromático antigo.
  const split = zeroY != null;
  const zeroFrac = split ? Math.max(0, Math.min(1, zeroY / h)) : 0;
  const POS = "var(--matrix)";
  const NEG = "var(--neg)";
  const lastColor = split ? (lastVal < 0 ? NEG : POS) : color;
  const crosses = min < 0 && max > 0;
  const pct = (v) => `${((y(v) / h) * 100).toFixed(1)}%`;

  return (
    <div className="ac-wrap">
      <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
        {showGrid && (
          <g>
            {[0.25, 0.5, 0.75].map((t, i) => (
              <line key={i} x1={0} x2={w} y1={h * t} y2={h * t} stroke="var(--line-2)" strokeDasharray="2 4" />
            ))}
          </g>
        )}
        {zeroY != null && zeroY > 0 && zeroY < h && (
          <line x1={0} x2={w} y1={zeroY} y2={zeroY} stroke="var(--ink-faint)" strokeWidth={1} />
        )}
        <defs>
          {split ? (
            <>
              <linearGradient id={`${gradId}s`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={h}>
                <stop offset={zeroFrac} stopColor={POS} />
                <stop offset={zeroFrac} stopColor={NEG} />
              </linearGradient>
              <linearGradient id={`${gradId}f`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={h}>
                <stop offset="0" stopColor={POS} stopOpacity={0.28} />
                <stop offset={zeroFrac} stopColor={POS} stopOpacity={0} />
                <stop offset={zeroFrac} stopColor={NEG} stopOpacity={0} />
                <stop offset="1" stopColor={NEG} stopOpacity={0.28} />
              </linearGradient>
            </>
          ) : (
            <linearGradient id={`${gradId}f`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.32} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          )}
        </defs>
        <path d={area} fill={`url(#${gradId}f)`} />
        <path d={path} stroke={split ? `url(#${gradId}s)` : color} strokeWidth={1.5} fill="none" strokeLinejoin="round" strokeLinecap="round" />
        {showLastDot && (
          <>
            <circle cx={lastX} cy={lastY} r={3.5} fill={lastColor} />
            <circle cx={lastX} cy={lastY} r={6} fill={lastColor} opacity={0.18} />
          </>
        )}
      </svg>
      {fmt && (
        <>
          <span className="ac-y" style={{ top: pct(max) }}>{fmt(max)}</span>
          {crosses && <span className="ac-y" style={{ top: pct(0) }}>{fmt(0)}</span>}
          <span className="ac-y" style={{ top: pct(min) }}>{fmt(min)}</span>
          <span className="ac-end" style={{ top: pct(lastVal), color: lastColor }}>{fmt(lastVal)}</span>
        </>
      )}
    </div>
  );
}

export function StackedBar({ data, palette, w = 600, h = 12, total }) {
  const sum = total || data.reduce((a, b) => a + b.value, 0);
  let off = 0;
  return (
    <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      <rect x={0} y={0} width={w} height={h} fill="var(--surf-2)" />
      {sum > 0 && data.map((d, i) => {
        const len = (d.value / sum) * w;
        const r = <rect key={i} x={off} y={0} width={Math.max(0.5, len - 1)} height={h} fill={palette[d.key] || "var(--ink-dim)"} />;
        off += len;
        return r;
      })}
    </svg>
  );
}

export function Histogram({ data, w = 240, h = 60, color = "var(--matrix)", padX = 0 }) {
  if (!data?.length) return null;
  const max = Math.max(...data, 1);
  const bw = (w - padX * 2) / data.length;
  return (
    <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      {data.map((v, i) => {
        const bh = (v / max) * (h - 2);
        return <rect key={i} x={padX + i * bw + 1} y={h - bh} width={Math.max(1, bw - 2)} height={bh} fill={color} opacity={v ? 1 : 0.2} />;
      })}
    </svg>
  );
}

export function Spark({ data, w = 90, h = 24, color = "var(--matrix)" }) {
  if (!data || data.length < 2) return null;
  const min = Math.min(...data), max = Math.max(...data);
  const range = (max - min) || 1;
  const path = data.map((v, i) => {
    const x = (i / (data.length - 1)) * w;
    const y = h - ((v - min) / range) * (h - 2) - 1;
    return `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(" ");
  return (
    <svg width={w} height={h} style={{ display: "block" }}>
      <path d={path} stroke={color} strokeWidth={1.25} fill="none" />
    </svg>
  );
}

export function Gauge({ value, size = 140, thickness = 12, label, color = "var(--matrix)" }) {
  const r = size / 2 - thickness / 2 - 2;
  const c = size / 2;
  const half = Math.PI * r;
  const safeVal = Number.isFinite(value) ? value : 0;
  const arc = Math.min(1, Math.max(0, safeVal)) * half;
  const h = size / 2 + 16;
  return (
    <svg width={size} height={h} viewBox={`0 0 ${size} ${h}`}>
      <path d={`M ${thickness / 2 + 1} ${size / 2} A ${r} ${r} 0 0 1 ${size - thickness / 2 - 1} ${size / 2}`}
        fill="none" stroke="var(--surf-2)" strokeWidth={thickness} strokeLinecap="round" />
      <path d={`M ${thickness / 2 + 1} ${size / 2} A ${r} ${r} 0 0 1 ${size - thickness / 2 - 1} ${size / 2}`}
        fill="none" stroke={color} strokeWidth={thickness} strokeLinecap="round"
        strokeDasharray={`${arc} ${half}`} />
      <text x={c} y={size / 2 - 6} textAnchor="middle"
        style={{ fill: "var(--ink)", font: "500 20px ui-monospace, Menlo, monospace" }}>
        {Number.isFinite(value) ? (safeVal * 100).toFixed(0) : "—"}
        {Number.isFinite(value) && <tspan style={{ fontSize: 14, fill: "var(--ink-dim)" }}>%</tspan>}
      </text>
      {(() => {
        const lines = Array.isArray(label) ? label : label ? [label] : [];
        if (lines.length === 0) return null;
        const multi = lines.length > 1;
        return (
          <text textAnchor="middle"
            style={{ fill: "var(--ink-faint)", font: `${multi ? 9 : 10}px ui-monospace, Menlo, monospace`, letterSpacing: ".1em", textTransform: "uppercase" }}>
            {lines.map((ln, i) => (
              <tspan key={i} x={c} y={multi ? size / 2 + 5 + i * 9 : size / 2 + 10}>{ln}</tspan>
            ))}
          </text>
        );
      })()}
    </svg>
  );
}

export function PLBar({ pnl, range = 2, w = 70 }) {
  const safe = Number.isFinite(pnl) ? pnl : 0;
  const pct = Math.max(-1, Math.min(1, safe / range));
  const fillW = Math.abs(pct) * 50;
  const left = pct >= 0 ? 50 : 50 - fillW;
  const color = safe >= 0 ? "var(--pos)" : "var(--neg)";
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, justifyContent: "flex-end" }}>
      <span style={{ position: "relative", width: w, height: 3, background: "var(--surf-2)", borderRadius: 2 }}>
        <span style={{ position: "absolute", top: 0, bottom: 0, left: `${left}%`, width: `${fillW}%`, background: color }} />
        <span style={{ position: "absolute", top: -2, bottom: -2, left: "50%", width: 1, background: "var(--ink-ghost)" }} />
      </span>
      <span style={{ color, fontFamily: "ui-monospace, Menlo, monospace", fontSize: 12 }}>{safe >= 0 ? "+" : "−"}${Math.abs(safe).toFixed(2)}</span>
    </span>
  );
}
