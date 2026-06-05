/**
 * Pool de conexões MySQL + fronteira transacional da DAL (Fase 2 da migração
 * arquivos → MySQL). Repos recebem um `Sql` (o pool para leituras avulsas, ou uma
 * `PoolConnection` dentro de `withTransaction` para escritas atômicas).
 *
 * Convenções (carry-forward da revisão da Fase 1):
 *   - DECIMAL volta como string (default do mysql2) → converto pra number só na
 *     borda, via `toNum`/`toNumOrUndef`, preservando os shapes atuais do domínio.
 *   - DATETIME(6) é gravado/lido em UTC. A app fala ISO 8601; a DAL converte
 *     ISO ↔ 'YYYY-MM-DD HH:MM:SS.ffffff' (`isoToDb`/`dbToIso`). `dateStrings:true`
 *     evita as surpresas de timezone do objeto Date do driver na leitura.
 *   - sql_mode=STRICT_ALL_TABLES é garantido em todo caminho de escrita (early no
 *     `withTransaction`): valor fora do ENUM erra em vez de coagir pra '' . O
 *     servidor (docker-compose) já força isso globalmente — isto é cinto + suspensório.
 */
import mysql from "mysql2/promise";
import type { Pool, PoolConnection, PoolOptions } from "mysql2/promise";
import { config } from "../config.js";

/** Alvo de query: o pool (leituras) ou uma conexão de transação (escritas atômicas). */
export type Sql = Pool | PoolConnection;

const STRICT_SQL_MODE = "STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION";

function buildPool(opts: PoolOptions): Pool {
  return mysql.createPool({
    charset: "utf8mb4",
    timezone: "Z",
    dateStrings: true,
    ...opts,
  });
}

let singleton: Pool | null = null;

/** Pool padrão da aplicação, derivado de `config.db` (lazy singleton). */
export function getPool(): Pool {
  if (!singleton) {
    singleton = buildPool({
      host: config.db.host,
      port: config.db.port,
      user: config.db.user,
      password: config.db.password,
      database: config.db.name,
      connectionLimit: config.db.connectionLimit,
    });
  }
  return singleton;
}

export async function closePool(): Promise<void> {
  if (singleton) {
    await singleton.end();
    singleton = null;
  }
}

/** Pool explícito (usado pelos testes, apontando pro DB_TEST_URL isolado). */
export function createPool(opts: PoolOptions): Pool {
  return buildPool(opts);
}

/** Parseia `mysql://user:pass@host:port/db` em PoolOptions. */
export function parseDbUrl(url: string): PoolOptions {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: u.port ? Number(u.port) : 3306,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, ""),
  };
}

/**
 * Executa `fn` numa transação (BEGIN/COMMIT, ROLLBACK em erro) numa única conexão.
 * Garante sql_mode STRICT na conexão antes de tocar nos dados. A conexão é sempre
 * liberada no finally.
 */
export async function withTransaction<T>(
  pool: Pool,
  fn: (conn: PoolConnection) => Promise<T>,
): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await conn.query(`SET SESSION sql_mode='${STRICT_SQL_MODE}'`);
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch {
      // a transação já pode ter abortado do lado do servidor — nada a fazer
    }
    throw err;
  } finally {
    conn.release();
  }
}

// ---------- conversores de borda ----------

/** DECIMAL/inteiro (string ou number) → number. NULL/inválido → 0. */
export function toNum(v: unknown): number {
  if (v === null || v === undefined) return 0;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** DECIMAL → number, preservando NULL como undefined (nunca colapsa em 0). */
export function toNumOrUndef(v: unknown): number | undefined {
  if (v === null || v === undefined) return undefined;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** ISO 8601 → 'YYYY-MM-DD HH:MM:SS.ffffff' em UTC (formato DATETIME(6)). */
export function isoToDb(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error(`Timestamp ISO inválido: ${iso}`);
  const p = (n: number, w = 2): string => String(n).padStart(w, "0");
  return (
    `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ` +
    `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}.` +
    `${p(d.getUTCMilliseconds(), 3)}000`
  );
}

/** DATETIME(6) (string UTC vinda do driver, ou Date) → ISO 8601. */
export function dbToIso(v: string | Date): string {
  if (v instanceof Date) return v.toISOString();
  return new Date(v.replace(" ", "T") + "Z").toISOString();
}
