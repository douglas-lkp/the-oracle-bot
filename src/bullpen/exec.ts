import { execa, type ExecaError } from "execa";
import { z } from "zod";
import { config } from "../config.js";
import { logger } from "../logger.js";

// Limite máximo de stdout/stderr preservado no erro. Diagnóstico suficiente sem
// expor payloads grandes — se a CLI Bullpen algum dia imprimir token/cookie em
// erro, o tamanho do segredo fica limitado. Combinado com `redact` em logger.ts.
const BULLPEN_ERR_OUTPUT_MAX = 512;

function truncate(s: string, max: number): string {
  if (!s) return s;
  return s.length > max ? `${s.slice(0, max)}…[+${s.length - max}]` : s;
}

export class BullpenCliError extends Error {
  public readonly stdout: string;
  public readonly stderr: string;

  constructor(
    message: string,
    public readonly args: string[],
    public readonly exitCode: number | undefined,
    stdout: string,
    stderr: string,
  ) {
    super(message);
    this.name = "BullpenCliError";
    this.stdout = truncate(stdout, BULLPEN_ERR_OUTPUT_MAX);
    this.stderr = truncate(stderr, BULLPEN_ERR_OUTPUT_MAX);
  }
}

const READ_TIMEOUT_MS = 60_000;
const WRITE_TIMEOUT_MS = 90_000;

let resolvedBin: string | null = null;

async function resolveBin(): Promise<string> {
  if (resolvedBin) return resolvedBin;
  if (config.bullpenBin) {
    resolvedBin = config.bullpenBin;
    return resolvedBin;
  }
  try {
    const { stdout } = await execa("which", ["bullpen"]);
    resolvedBin = stdout.trim();
    if (!resolvedBin) throw new Error("`which bullpen` returned empty");
    return resolvedBin;
  } catch (err) {
    throw new Error(
      "Bullpen CLI não encontrado. Defina a env var BULLPEN_BIN ou garanta que `bullpen` esteja no PATH.",
    );
  }
}

export interface RunBullpenOptions<T> {
  mutating?: boolean;
  timeoutMs?: number;
  schema: z.ZodType<T>;
}

export async function runBullpen<T>(
  args: string[],
  opts: RunBullpenOptions<T>,
): Promise<T> {
  const bin = await resolveBin();
  const mutating = opts.mutating ?? false;
  const timeout = opts.timeoutMs ?? (mutating ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS);

  const fullArgs = [...args, "--output", "json"];
  if (mutating) fullArgs.push("--yes");

  // Guard local de read-only: a CLI Bullpen já bloqueia comandos mutating quando
  // BULLPEN_READ_ONLY está setado, mas não dependemos só dela. Aqui o trade nem chega
  // a ser invocado. Os call sites (copier.handleBuy/handleSell, redeemer) capturam
  // BullpenCliError e seguem fail-open — nenhum trade executa, nenhum crash.
  if (mutating && config.bullpenReadOnly) {
    throw new BullpenCliError(
      `bullpen ${args.join(" ")} bloqueado: BULLPEN_READ_ONLY ativo (guard local)`,
      fullArgs,
      undefined,
      "",
      "BULLPEN_READ_ONLY ativo",
    );
  }

  logger.debug({ bin, args: fullArgs, mutating, timeout }, "invocando bullpen");

  let stdout = "";
  let stderr = "";
  let exitCode: number | undefined;

  try {
    const result = await execa(bin, fullArgs, { timeout, reject: false });
    stdout = result.stdout ?? "";
    stderr = result.stderr ?? "";
    exitCode = result.exitCode;

    if (result.failed || result.timedOut || (exitCode !== undefined && exitCode !== 0)) {
      throw new BullpenCliError(
        `bullpen ${args.join(" ")} falhou (exit=${exitCode}, timeout=${result.timedOut})`,
        fullArgs,
        exitCode,
        stdout,
        stderr,
      );
    }
  } catch (err) {
    if (err instanceof BullpenCliError) throw err;
    const e = err as ExecaError;
    throw new BullpenCliError(
      `bullpen ${args.join(" ")} crashou: ${e.message}`,
      fullArgs,
      e.exitCode,
      e.stdout?.toString() ?? "",
      e.stderr?.toString() ?? "",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch (err) {
    throw new BullpenCliError(
      `bullpen ${args.join(" ")} retornou stdout não-JSON`,
      fullArgs,
      exitCode,
      stdout,
      stderr,
    );
  }

  const validated = opts.schema.safeParse(parsed);
  if (!validated.success) {
    throw new BullpenCliError(
      `bullpen ${args.join(" ")} JSON inválido pelo schema: ${validated.error.message}`,
      fullArgs,
      exitCode,
      stdout,
      stderr,
    );
  }
  return validated.data;
}
