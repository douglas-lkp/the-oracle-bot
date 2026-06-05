/**
 * Varredura on-chain de depósitos (aporte) → tabela `deposits`.
 *
 * Lê os Transfer de USDC.e RECEBIDOS pela carteira de depósito via JSON-RPC
 * (`eth_getLogs` em https://matic.drpc.org, método do relatório 2026-05-28 §Fontes),
 * sem nova dependência (fetch global do Node 20+, decode hex manual). Varre
 * `last_scanned_block+1 → latest` em chunks ≤10k blocos (teto da RPC), avança o
 * cursor, e grava cada depósito com INSERT IGNORE (idempotente).
 *
 * ⚠ DINHEIRO — classificação (a parte difícil, ver plano §Riscos): "todo USDC.e que
 * entra" contaria também proceeds de resgate reciclados ⇒ inflaria o aporte (mesma
 * família do viés de sobrevivência). Mitigações:
 *   1. O cursor começa em DEPOSITS_START_BLOCK (após os 2 depósitos do seed).
 *   2. Transferências vindas de contrapartes em DEPOSITS_INTERNAL_FROM são puladas.
 *   3. O job automático fica OFF por padrão (DEPOSITS_SCAN_ENABLED=false); este
 *      script roda em DRY-RUN por padrão e só grava com `--write`. Assim o operador
 *      inspeciona as contrapartes (logadas) antes de qualquer escrita de aporte.
 *
 * Uso manual: `npm run scan:deposits` (dry-run) | `npm run scan:deposits -- --write`.
 */
import type { Pool } from "mysql2/promise";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { getPool, withTransaction } from "./pool.js";
import { insertDeposit, getScanCursor, setScanCursor, type Deposit } from "./deposits-repo.js";

const TRANSFER_TOPIC0 =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const CHUNK = 10_000; // teto de blocos por eth_getLogs da RPC
const USDCE_DECIMALS = 6;

interface RpcLog {
  transactionHash: string;
  logIndex: string;
  blockNumber: string;
  topics: string[];
  data: string;
}

/** topic de address indexado: 12 bytes zero + 20 bytes do address. */
function addressTopic(addr: string): string {
  const clean = addr.toLowerCase().replace(/^0x/, "");
  return "0x" + "0".repeat(24) + clean.padStart(40, "0");
}

/** '0x…' (32 bytes, address indexado) → '0x' + últimos 20 bytes. */
function topicToAddress(topic: string): string {
  return "0x" + topic.slice(-40).toLowerCase();
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(config.deposits.rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`RPC ${method} HTTP ${res.status}`);
  const json = (await res.json()) as { result?: T; error?: { message?: string } };
  if (json.error) throw new Error(`RPC ${method}: ${json.error.message ?? "erro"}`);
  return json.result as T;
}

async function latestBlock(): Promise<number> {
  const hex = await rpc<string>("eth_blockNumber", []);
  return parseInt(hex, 16);
}

const tsCache = new Map<number, string>();
async function blockTimestampIso(block: number): Promise<string> {
  const cached = tsCache.get(block);
  if (cached) return cached;
  const b = await rpc<{ timestamp: string } | null>("eth_getBlockByNumber", [
    "0x" + block.toString(16),
    false,
  ]);
  const iso = b?.timestamp
    ? new Date(parseInt(b.timestamp, 16) * 1000).toISOString()
    : new Date().toISOString();
  tsCache.set(block, iso);
  return iso;
}

export interface ScanResult {
  fromBlock: number;
  toBlock: number;
  received: number; // total de Transfer USDC.e recebidos
  external: number; // classificados como aporte (não-internos)
  written: number; // gravados (0 em dry-run)
}

/**
 * Varre depósitos do cursor até o bloco atual. `write=false` (default) só inspeciona
 * e loga; `write=true` grava os externos e avança o cursor. Fail-open: erro de RPC é
 * logado e a função retorna o que conseguiu (não derruba o chamador).
 */
export async function scanDeposits(
  pool: Pool,
  opts: { write: boolean; fromBlock?: number; toBlock?: number },
): Promise<ScanResult> {
  const wallet = config.deposits.wallet;
  const usdce = config.deposits.usdceContract;
  const internal = new Set(config.deposits.internalFrom);

  // Janela histórica explícita (--from-block/--to-block) ignora o cursor: serve p/
  // capturar depósitos ANTES de DEPOSITS_START_BLOCK (ex.: os 2 iniciais) sem varrer
  // até o latest nem mexer no cursor da varredura forward.
  const bounded = opts.fromBlock !== undefined || opts.toBlock !== undefined;
  const cursor = bounded ? null : await getScanCursor(pool);
  const fromFloor = opts.fromBlock ?? (cursor !== null ? cursor + 1 : config.deposits.startBlock);
  const latest = opts.toBlock ?? (await latestBlock());

  const result: ScanResult = {
    fromBlock: fromFloor,
    toBlock: latest,
    received: 0,
    external: 0,
    written: 0,
  };
  if (fromFloor > latest) {
    logger.info({ fromFloor, latest }, "scan:deposits — nada novo a varrer");
    return result;
  }

  const walletTopic = addressTopic(wallet);
  for (let start = fromFloor; start <= latest; start += CHUNK) {
    const end = Math.min(start + CHUNK - 1, latest);
    const logs = await rpc<RpcLog[]>("eth_getLogs", [
      {
        fromBlock: "0x" + start.toString(16),
        toBlock: "0x" + end.toString(16),
        address: usdce,
        topics: [TRANSFER_TOPIC0, null, walletTopic], // from=qualquer, to=carteira
      },
    ]);

    for (const log of logs) {
      result.received += 1;
      const from = topicToAddress(log.topics[1] ?? "");
      const amountUsd = Number(BigInt(log.data || "0x0")) / 10 ** USDCE_DECIMALS;
      const blockNumber = parseInt(log.blockNumber, 16);
      const isInternal = internal.has(from);
      if (isInternal) {
        logger.info(
          { from, amountUsd, tx: log.transactionHash, blockNumber },
          "scan:deposits — pulando transferência de contraparte INTERNA (não é aporte)",
        );
        continue;
      }
      result.external += 1;
      logger.info(
        { from, amountUsd, tx: log.transactionHash, blockNumber, write: opts.write },
        "scan:deposits — depósito USDC.e externo detectado",
      );
      if (opts.write) {
        const dep: Deposit = {
          txHash: log.transactionHash,
          logIndex: parseInt(log.logIndex, 16),
          blockNumber,
          ts: await blockTimestampIso(blockNumber),
          token: "USDC.e",
          amountUsd,
          wallet,
          source: "chain",
        };
        await withTransaction(pool, async (conn) => insertDeposit(conn, dep));
        result.written += 1;
      }
    }
  }

  // Só avança o cursor em varredura forward (até o latest). Janela histórica não mexe
  // no cursor — senão pularia blocos reais na próxima varredura forward.
  if (opts.write && !bounded) await setScanCursor(pool, latest);
  return result;
}

// ---------- entrypoint do script npm (dry-run por padrão) ----------
function argNum(flag: string): number | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? Number(process.argv[i + 1]) : undefined;
}

async function main(): Promise<void> {
  const write = process.argv.includes("--write");
  const fromBlock = argNum("--from-block");
  const toBlock = argNum("--to-block");
  const pool = getPool();
  try {
    logger.info(
      { wallet: config.deposits.wallet, rpc: config.deposits.rpcUrl, write },
      write ? "scan:deposits — modo GRAVAÇÃO" : "scan:deposits — DRY-RUN (use --write para gravar)",
    );
    const r = await scanDeposits(pool, { write, fromBlock, toBlock });
    logger.info(
      r,
      `scan:deposits concluído — blocos ${r.fromBlock}→${r.toBlock}, ${r.received} recebidos, ${r.external} externos, ${r.written} gravados`,
    );
  } finally {
    await pool.end();
  }
}

// Só roda como script (não quando importado pelo dashboard).
const invokedDirectly =
  process.argv[1]?.endsWith("deposits-scan.ts") || process.argv[1]?.endsWith("deposits-scan.js");
if (invokedDirectly) {
  main().catch((err) => {
    logger.error({ err: String(err) }, "scan:deposits falhou");
    process.exitCode = 1;
  });
}
