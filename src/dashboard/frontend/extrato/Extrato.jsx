// "Extrato" — extrato no tema padrão do dashboard (mesmo estilo das abas
// Passado/Futuro: fonte monospace, card + tabela de styles.css). Lê /api/extrato
// e mostra o ledger limpo, com filtro de período e totais do período. No desktop
// é uma tabela (.tbl-extrato); no celular (useIsMobile, ≤640px) vira uma lista de
// cards verticais — cada lançamento full-width, sem truncar valor nem saldo.
import { useMemo, useState } from "react";
import {
  fmtMoney, totals, txDate, txTime, txDateShort, txTimeShort,
  periodOptions, filterByPeriod, useExtrato, useIsMobile,
} from "./extrato-shared.jsx";

// Categoria → variante de .tag de styles.css (mesma paleta das tags de Passado).
// DEPÓSITO/RESGATE são entradas (verde/accent), VENDA entra como accent, PERDA
// é saída (vermelho). A cor do VALOR (pos/neg) é separada e segue o sinal.
const CAT_TAG = {
  "DEPÓSITO": "buy",
  "RESGATE": "redeem",
  "VENDA": "redeem",
  "PERDA": "failed",
};

// Abreviação de 3 letras da categoria, usada só no mobile. ExtratoTipo é um
// enum fechado (ver src/lib/extrato.ts), então o mapa é completo.
const CAT_ABBR = {
  "DEPÓSITO": "DEP",
  "RESGATE": "RES",
  "VENDA": "VEN",
  "PERDA": "PER",
};

// Filtros de categoria do header. "all" = todas; os demais casam ExtratoTipo
// (src/lib/extrato.ts). label = desktop (nome inteiro); short = mobile (3 letras).
const CAT_FILTERS = [
  { key: "all",      label: "TODAS",    short: "TODAS" },
  { key: "DEPÓSITO", label: "DEPÓSITO", short: "DEP" },
  { key: "RESGATE",  label: "RESGATE",  short: "RES" },
  { key: "VENDA",    label: "VENDA",    short: "VEN" },
  { key: "PERDA",    label: "PERDA",    short: "PER" },
];

export function Extrato() {
  const now = useMemo(() => new Date(), []);
  const [period, setPeriod] = useState("month");
  const [cat, setCat] = useState("all");
  // Direção da ordenação por data: "asc" = cronológico, mais antigo primeiro
  // (padrão de extrato bancário). Clicar no cabeçalho Data/Hora alterna asc/desc.
  const [sortDir, setSortDir] = useState("asc");
  const mobile = useIsMobile();
  const { data, error, loading } = useExtrato();

  const tx = data?.tx ?? [];
  const balance = data?.account?.balance ?? 0;
  const opts = useMemo(() => periodOptions(now, "desktop"), [now]);

  // Período + categoria aplicam juntos (AND). filterByPeriod já existe; a
  // categoria refina o resultado. Tudo que deriva (sorted, totals, saldos-âncora,
  // contagem) recalcula sobre este conjunto, igual ao filtro de período.
  const filtered = useMemo(() => {
    const byPeriod = filterByPeriod(tx, period, now);
    return cat === "all" ? byPeriod : byPeriod.filter((t) => t.cat === cat);
  }, [tx, period, now, cat]);
  // Ordena por ts (ISO 8601 ordena lexicograficamente). asc do mais antigo ao
  // mais recente; desc inverte. Não afeta o saldo da linha (vem cumulativo de
  // buildExtrato), só a ordem de exibição.
  const sorted = useMemo(() => {
    const arr = filtered.slice();
    arr.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
    if (sortDir === "desc") arr.reverse();
    return arr;
  }, [filtered, sortDir]);
  const { inflow, outflow, net } = useMemo(() => totals(filtered), [filtered]);

  // Saldos-âncora do extrato bancário, derivados das transações do período em
  // ordem cronológica (saldoUsd é cumulativo desde o dia 0):
  //   saldoAnterior = saldo logo antes da 1ª movimentação do período (0 se for a 1ª de todas)
  //   saldoPeriodo  = saldo após a última movimentação do período
  const chrono = useMemo(
    () => filtered.slice().sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0)),
    [filtered],
  );
  const saldoAnterior = chrono.length ? chrono[0].saldoUsd - chrono[0].amt : 0;
  const saldoPeriodo = chrono.length ? chrono[chrono.length - 1].saldoUsd : 0;

  // ── Desktop: linha-âncora de saldo dentro da tabela. ──
  const saldoRow = (label, value) => (
    <tr className="saldo-anchor">
      <td colSpan={4} data-label="Saldo">{label}</td>
      <td className={value >= 0 ? "pos" : "neg"} style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
        {fmtMoney(value)}
      </td>
    </tr>
  );

  // ── Mobile: cada lançamento vira um card vertical em vez de linha de tabela.
  // Reusa as mesmas classes/tokens (.tag, .pos/.neg, --bg-2…); só reorganiza o
  // layout para caber numa tela estreita sem truncar valor nem saldo. ──
  const anchorCard = (label, value) => (
    <div className="extrato-anchor">
      <span>{label}</span>
      <span className={`val ${value >= 0 ? "pos" : "neg"}`}>{fmtMoney(value)}</span>
    </div>
  );
  const txCard = (t, i) => (
    <div className="extrato-card" key={`${t.ts}_${i}`}>
      <div className="row">
        <span className={`tag ${CAT_TAG[t.cat] ?? "unknown"}`}>{CAT_ABBR[t.cat] ?? t.cat}</span>
        <span className={`val ${t.amt >= 0 ? "pos" : "neg"}`}>{fmtMoney(t.amt, true)}</span>
      </div>
      <div className="desc" title={t.desc}>{t.desc}</div>
      <div className="row meta">
        <span>{txDateShort(t.dateStr)} {txTimeShort(t.dateStr)}</span>
        <span>saldo <span className={`saldo ${t.saldoUsd >= 0 ? "pos" : "neg"}`}>{fmtMoney(t.saldoUsd)}</span></span>
      </div>
    </div>
  );
  const resumoCard = () => (
    <div className="extrato-resumo">
      <div className="row head"><span>Totais do período</span><span></span></div>
      <div className="row"><span className="muted">Entradas</span><span className="val pos">{fmtMoney(inflow, true)}</span></div>
      <div className="row"><span className="muted">Saídas</span><span className="val neg">{fmtMoney(outflow)}</span></div>
      <div className="row"><span className="muted">Líquido</span><span className={`val ${net >= 0 ? "pos" : "neg"}`}>{fmtMoney(net, true)}</span></div>
    </div>
  );

  // Corpo: lista de cards no mobile, tabela no desktop. O card-head (filtros de
  // período + saldo atual) é compartilhado pelos dois.
  const body = mobile ? (
    <div className="extrato-list">
      {error ? (
        <div className="empty">Falha ao carregar o extrato — {error}</div>
      ) : loading && !filtered.length ? (
        <div className="empty">Carregando…</div>
      ) : !filtered.length ? (
        <div className="empty">Nenhum lançamento no período.</div>
      ) : (
        <>
          {sortDir === "desc"
            ? anchorCard("Saldo do período", saldoPeriodo)
            : anchorCard("Saldo anterior", saldoAnterior)}
          {sorted.map((t, i) => txCard(t, i))}
          {sortDir === "desc"
            ? anchorCard("Saldo anterior", saldoAnterior)
            : anchorCard("Saldo do período", saldoPeriodo)}
          {resumoCard()}
        </>
      )}
    </div>
  ) : (
    <div className="scroll">
      <table className="tbl-extrato">
        <thead>
          <tr>
            <th
              onClick={() => setSortDir((d) => (d === "desc" ? "asc" : "desc"))}
              style={{ cursor: "pointer", userSelect: "none" }}
              title="Ordenar por data"
            >
              Data/Hora <span className="muted-2">{sortDir === "desc" ? "↓" : "↑"}</span>
            </th>
            <th>Descrição</th>
            <th>Categoria</th>
            <th style={{ textAlign: "right" }}>Valor</th>
            <th style={{ textAlign: "right" }}>Saldo</th>
          </tr>
        </thead>
        <tbody>
          {error ? (
            <tr><td colSpan={5} className="empty">Falha ao carregar o extrato — {error}</td></tr>
          ) : loading && !filtered.length ? (
            <tr><td colSpan={5} className="empty">Carregando…</td></tr>
          ) : !filtered.length ? (
            <tr><td colSpan={5} className="empty">Nenhum lançamento no período.</td></tr>
          ) : (
            <>
              {sortDir === "desc"
                ? saldoRow("Saldo do período", saldoPeriodo)
                : saldoRow("Saldo anterior", saldoAnterior)}
              {sorted.map((t, i) => (
              <tr key={`${t.ts}_${i}`}>
                <td data-label="Data/Hora">
                  {txDate(t.dateStr)}{" "}
                  <span className="muted-2">{txTime(t.dateStr)}</span>
                </td>
                <td data-label="Descrição" title={t.desc}>{t.desc}</td>
                <td data-label="Categoria">
                  <span className={`tag ${CAT_TAG[t.cat] ?? "unknown"}`}>
                    {t.cat}
                  </span>
                </td>
                <td
                  data-label="Valor"
                  className={t.amt >= 0 ? "pos" : "neg"}
                  style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}
                >
                  {fmtMoney(t.amt, true)}
                </td>
                <td
                  data-label="Saldo"
                  className={t.saldoUsd >= 0 ? "pos" : "neg"}
                  style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}
                >
                  {fmtMoney(t.saldoUsd)}
                </td>
              </tr>
              ))}
              {sortDir === "desc"
                ? saldoRow("Saldo anterior", saldoAnterior)
                : saldoRow("Saldo do período", saldoPeriodo)}
            </>
          )}
        </tbody>
        {filtered.length > 0 && (
          <tfoot>
            <tr style={{ borderTop: "1px solid var(--border)" }}>
              <td data-label="Período" style={{ fontWeight: 600 }} colSpan={2}>
                Totais do período
              </td>
              <td data-label="Entradas" className="pos" style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>
                {fmtMoney(inflow, true)}
              </td>
              <td data-label="Saídas" className="neg" style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>
                {fmtMoney(outflow)}
              </td>
              <td
                data-label="Líquido"
                className={net >= 0 ? "pos" : "neg"}
                style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 600 }}
              >
                {fmtMoney(net, true)}
              </td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );

  return (
    <main className="extrato-wrap">
      <section className="card">
        <div className="card-head">
          <h2>Extrato</h2>
          <span className="count">({filtered.length})</span>
          <div className="subtabs" style={{ marginLeft: ".6rem" }}>
            {opts.map((o) => (
              <button
                key={o.key}
                className={`subtab ${period === o.key ? "active" : ""}`}
                onClick={() => setPeriod(o.key)}
              >
                {o.label}
              </button>
            ))}
          </div>
          <div className="subtabs subtabs-cat" style={{ marginLeft: ".6rem" }}>
            {CAT_FILTERS.map((c) => (
              <button
                key={c.key}
                className={`subtab ${cat === c.key ? "active" : ""}`}
                onClick={() => setCat(c.key)}
              >
                {mobile ? c.short : c.label}
              </button>
            ))}
          </div>
          <div className="spacer"></div>
          <span className="info muted-2">
            saldo atual <strong className={balance >= 0 ? "pos" : "neg"}>{fmtMoney(balance)}</strong>
          </span>
        </div>

        {body}
      </section>
    </main>
  );
}
