/**
 * Runner de migrations versionadas. Aplica `migrations/*.sql` em ordem lexical,
 * rastreando o que já rodou em `schema_migrations`. Idempotente: re-rodar não
 * reaplica nada. Sem framework (ethos do projeto: mínimo de deps).
 *
 * Uso: `npm run db:migrate`
 *
 * Conexão própria (não usa o pool da DAL — que ainda não existe na Fase 1).
 * DDL no MySQL faz commit implícito, então cada arquivo usa `CREATE TABLE IF NOT
 * EXISTS`: mesmo um arquivo interrompido no meio é seguro de reaplicar.
 */
import fs from "node:fs/promises";
import path from "node:path";
import mysql from "mysql2/promise";
import { config } from "../config.js";

const MIGRATIONS_DIR = path.resolve(process.cwd(), "migrations");

async function main(): Promise<void> {
  const conn = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.name,
    multipleStatements: true,
    charset: "utf8mb4",
    timezone: "Z", // grava/lê DATETIME como UTC
  });

  try {
    // STRICT: valor fora do ENUM ou DECIMAL acima da escala → ERRO, nunca coerção
    // silenciosa (ex.: side inválido virar '' ). A DAL (Fase 2) deve fixar o mesmo.
    await conn.query("SET SESSION sql_mode='STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION'");

    await conn.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    VARCHAR(64) NOT NULL,
        applied_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
        PRIMARY KEY (version)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
    `);

    const [rows] = await conn.query("SELECT version FROM schema_migrations");
    const applied = new Set((rows as Array<{ version: string }>).map((r) => r.version));

    const files = (await fs.readdir(MIGRATIONS_DIR))
      .filter((f) => f.endsWith(".sql"))
      .sort();

    let ran = 0;
    for (const file of files) {
      if (applied.has(file)) {
        console.log(`= já aplicada: ${file}`);
        continue;
      }
      const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      console.log(`→ aplicando: ${file}`);
      await conn.query(sql);
      await conn.query("INSERT INTO schema_migrations (version) VALUES (?)", [file]);
      ran += 1;
      console.log(`✓ aplicada: ${file}`);
    }

    console.log(
      ran === 0
        ? "Nada a aplicar — schema já está na versão mais recente."
        : `Pronto: ${ran} migration(s) aplicada(s).`,
    );
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("Falha na migração:", err);
  process.exitCode = 1;
});
