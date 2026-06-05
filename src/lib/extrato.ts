/**
 * Montagem do extrato (5ª aba do painel) — estilo extrato bancário.
 *
 * A matemática de dinheiro fica ISOLADA aqui (pura, testável), no espírito
 * anti-viés do projeto (REGRA 4 do CLAUDE.md): cada saldo da linha é o saldo
 * anterior ± o valor, fácil de auditar a olho.
 *
 * Definição de saldo (decisão do usuário, plano docs/plans/extrato-aba-5.md §1):
 *   Saldo = aporte + resultado realizado acumulado.
 * NÃO é o caixa da carteira. Corre de 0, soma os depósitos (crédito) e soma/subtrai
 * o `pnlRealizedUsd` de cada evento de trade RESOLVIDO. Buys ainda abertos não viram
 * linha (não há resultado realizado). O não-realizado das posições abertas fica de
 * fora — a nota do rodapé deixa isso explícito pra não dar falsa impressão de
 * patrimônio.
 */
import type { TradeJournalRow } from "./trades-journal.js";
import type { Deposit } from "../db/deposits-repo.js";

// Mesmos CLOSED_SIDES de trades-journal.ts: eventos de SAÍDA de capital com
// resultado realizado. Buys (entrada) são ignorados — só fecham linha quando
// resolvem (redeem/sell/expired/loss).
const EVENT_SIDES = new Set<TradeJournalRow["side"]>(["redeem", "sell", "expired", "loss"]);
const EXECUTED_STATUSES = new Set<TradeJournalRow["status"]>(["filled", "partial", "redeem"]);

export type ExtratoTipo = "DEPÓSITO" | "RESGATE" | "VENDA" | "PERDA";

export interface ExtratoRow {
  ts: string; // ISO 8601 — o front formata Data/Hora
  descricao: string;
  tipo: ExtratoTipo;
  valorUsd: number; // crédito (+) ou débito (−)
  saldoUsd: number; // acumulador corrente
}

export interface ExtratoSummary {
  totalDepositadoUsd: number;
  totalCompradoUsd: number; // Σ notional dos buys executados (contexto; não entra no saldo)
  totalResgatadoUsd: number; // Σ proceeds dos resgates
  totalPerdidoUsd: number; // Σ |custo| das perdas (expired/loss)
  realizadoUsd: number; // Σ pnl realizado dos eventos
  saldoFinalUsd: number;
  depositCount: number;
  eventCount: number;
  nota: string;
}

interface InternalItem {
  ts: string;
  descricao: string;
  tipo: ExtratoTipo;
  valorUsd: number;
}

function tipoForSide(side: TradeJournalRow["side"]): ExtratoTipo {
  if (side === "redeem") return "RESGATE";
  if (side === "sell") return "VENDA";
  return "PERDA"; // expired | loss
}

function descricaoForTrade(r: TradeJournalRow): string {
  const base = r.title?.trim() || r.market || "mercado";
  const outcome = r.outcome && r.outcome !== "-" ? ` · ${r.outcome}` : "";
  let marker = "";
  if (r.side === "redeem") marker = " ✓ ganhou";
  else if (r.side === "expired" || r.side === "loss") marker = " ✗ expirou";
  return `${base}${outcome}${marker}`;
}

/**
 * Monta o extrato a partir de TODOS os trades (readTrades) + depósitos (listDeposits).
 * Função pura: nenhuma I/O. Ordena por ts ascendente e corre o saldo linha a linha.
 */
export function buildExtrato(
  trades: TradeJournalRow[],
  deposits: Deposit[],
  opts?: { buyNotionalTotalUsd?: number },
): { rows: ExtratoRow[]; summary: ExtratoSummary } {
  const items: InternalItem[] = [];

  let totalDepositadoUsd = 0;
  for (const d of deposits) {
    totalDepositadoUsd += d.amountUsd;
    items.push({
      ts: d.ts,
      descricao: "Depósito on-chain (USDC.e)",
      tipo: "DEPÓSITO",
      valorUsd: d.amountUsd,
    });
  }

  let totalCompradoUsd = 0;
  let totalResgatadoUsd = 0;
  let totalPerdidoUsd = 0;
  let realizadoUsd = 0;

  for (const r of trades) {
    if (r.side === "buy") {
      if (EXECUTED_STATUSES.has(r.status) && Number.isFinite(r.notionalUsd)) {
        totalCompradoUsd += r.notionalUsd;
      }
      continue; // entrada aberta — não vira linha do extrato
    }
    if (!EVENT_SIDES.has(r.side) || !EXECUTED_STATUSES.has(r.status)) continue;
    const pnl = typeof r.pnlRealizedUsd === "number" && Number.isFinite(r.pnlRealizedUsd)
      ? r.pnlRealizedUsd
      : 0;
    realizadoUsd += pnl;
    if (r.side === "redeem") totalResgatadoUsd += Number.isFinite(r.notionalUsd) ? r.notionalUsd : 0;
    else totalPerdidoUsd += Math.abs(pnl);
    items.push({
      ts: r.ts,
      descricao: descricaoForTrade(r),
      tipo: tipoForSide(r.side),
      valorUsd: pnl,
    });
  }

  // Ordem cronológica; desempate estável por tipo p/ saldo determinístico no
  // mesmo instante (depósitos antes de eventos quando colidem no ts).
  items.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));

  let saldo = 0;
  const rows: ExtratoRow[] = items.map((it) => {
    saldo += it.valorUsd;
    return { ts: it.ts, descricao: it.descricao, tipo: it.tipo, valorUsd: it.valorUsd, saldoUsd: saldo };
  });

  // Caminho db: a lista só traz eventos (sem buys), então totalCompradoUsd vem
  // pré-computado de um SUM no SQL. Caminho file: usa o acumulado do loop acima.
  const compradoUsd =
    typeof opts?.buyNotionalTotalUsd === "number" && Number.isFinite(opts.buyNotionalTotalUsd)
      ? opts.buyNotionalTotalUsd
      : totalCompradoUsd;

  const summary: ExtratoSummary = {
    totalDepositadoUsd,
    totalCompradoUsd: compradoUsd,
    totalResgatadoUsd,
    totalPerdidoUsd,
    realizadoUsd,
    saldoFinalUsd: saldo,
    depositCount: deposits.length,
    eventCount: rows.length - deposits.length,
    nota:
      "Saldo do extrato = aporte + resultado realizado; não inclui o não realizado das posições abertas.",
  };

  return { rows, summary };
}
