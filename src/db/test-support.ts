/**
 * Infra dos testes de DB (node:test). Não é um arquivo `*.test.ts` — não roda como
 * suíte. Os testes ficam atrás de `DB_TEST_URL` (banco isolado): sem ele, `testPool()`
 * devolve null e as suítes se auto-pulam, pra não acoplar ao typecheck/build.
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { Pool } from "mysql2/promise";
import { createPool, parseDbUrl } from "./pool.js";
import { config } from "../config.js";

/**
 * Pool apontando pro banco de teste, ou null se DB_TEST_URL não estiver setado.
 *
 * GUARD CRÍTICO: `truncateAll` zera TODAS as tabelas a cada teste. Se o DB_TEST_URL
 * apontasse pro banco de produção, apagaria dados reais. Recusamos de cara quando o
 * nome do banco de teste == o de produção (config.db.name) — defesa contra o acidente.
 */
export function testPool(): Pool | null {
  const url = process.env.DB_TEST_URL;
  if (!url) return null;
  const opts = parseDbUrl(url);
  // Comparação em lowercase: num MySQL com lower_case_table_names ativo, um nome de
  // banco com case divergente do de produção apontaria pro MESMO schema e escaparia
  // do guard — o truncate destrutivo cairia em produção.
  if ((opts.database ?? "").toLowerCase() === config.db.name.toLowerCase()) {
    throw new Error(
      `DB_TEST_URL aponta pro banco de produção '${config.db.name}' — os testes truncam tabelas. ` +
        `Use um banco isolado (ex.: '${config.db.name}_test').`,
    );
  }
  return createPool({ ...opts, multipleStatements: true });
}

// Ordem filhos→pais (a truncagem desativa FK_CHECKS de qualquer forma).
const TABLES = [
  "bot_events",
  "operations",
  "positions",
  "pnl_snapshots",
  "redeem_skip",
  "seen",
  "markets",
  "deposits",
  "deposits_scan_state",
  "immediate_state",
];

/**
 * Aplica o DDL de TODAS as migrations (CREATE TABLE IF NOT EXISTS + INSERT IGNORE —
 * idempotente) no banco de teste, em ordem lexical. Precisa cobrir todas (não só a
 * 0001): `truncateAll` trunca `deposits`/`deposits_scan_state`, que só existem após
 * a 0002 — aplicar só a 0001 faria o TRUNCATE quebrar com "table doesn't exist".
 */
export async function applySchema(pool: Pool): Promise<void> {
  const dir = path.resolve(process.cwd(), "migrations");
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    await pool.query(await fs.readFile(path.join(dir, f), "utf8"));
  }
}

/** Zera todas as tabelas numa única conexão (FK_CHECKS é session-scoped). */
export async function truncateAll(pool: Pool): Promise<void> {
  const conn = await pool.getConnection();
  try {
    await conn.query("SET FOREIGN_KEY_CHECKS=0");
    for (const t of TABLES) await conn.query(`TRUNCATE TABLE ${t}`);
    await conn.query("SET FOREIGN_KEY_CHECKS=1");
  } finally {
    conn.release();
  }
}
