import fs from "node:fs";
import path from "node:path";
import pino from "pino";
import { config } from "./config.js";
import { dbRecordEvent } from "./db/sink.js";

fs.mkdirSync(path.dirname(config.copybotLog), { recursive: true });

export const logger = pino(
  {
    level: config.logLevel,
    // Defesa em profundidade contra exfiltração acidental de credenciais via logs.
    // Cobre payloads estruturados (objetos passados como primeiro arg do logger).
    // NÃO cobre strings interpoladas em `msg` — por isso bullpen/exec.ts também
    // trunca stdout/stderr no construtor de BullpenCliError.
    redact: {
      paths: [
        "*.token",
        "*.apiKey",
        "*.api_key",
        "*.secret",
        "*.password",
        "*.cookie",
        "*.session",
        "*.authorization",
        "*.auth",
        "err.stdout",
        "err.stderr",
        "headers.authorization",
        "headers.cookie",
      ],
      censor: "[REDACTED]",
    },
  },
  pino.multistream([
    { stream: process.stdout },
    { stream: pino.destination({ dest: config.copybotLog, mkdir: true, sync: false }) },
  ]),
);

// ---------- sink de eventos (dual-write de bot_events) ----------

export type LogEventLevel = "debug" | "info" | "warn" | "error";

// Níveis numéricos do pino — espelhados na coluna bot_events.level (Fase 4 filtra por aqui).
const PINO_LEVEL_NUM: Record<LogEventLevel, number> = {
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
};

// Mesma defesa em profundidade da redação do pino, aplicada ao objeto ANTES de
// serializar pro DB (a redação do pino só vale no stream de log, não no JSON gravado
// em bot_events.context). Censura qualquer chave sensível em qualquer nível, além de
// stdout/stderr (cobre err.stdout/err.stderr). Segredos nunca chegam ao banco.
const SENSITIVE_KEYS = new Set([
  "token",
  "apikey",
  "api_key",
  "secret",
  "password",
  "cookie",
  "session",
  "authorization",
  "auth",
  "stdout",
  "stderr",
]);

function redactForDb(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => redactForDb(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SENSITIVE_KEYS.has(k.toLowerCase()) ? "[REDACTED]" : redactForDb(v, depth + 1);
  }
  return out;
}

/**
 * Loga normalmente (stdout + arquivo, com redação do pino) E, sob dual/db, espelha o
 * evento em bot_events com um `event_kind` classificador (alimenta /api/activity sem
 * regex na Fase 4). O contexto é redigido aqui antes de ir pro DB. Best-effort:
 * dbRecordEvent é gated + fail-open, nunca lança nem bloqueia o caminho de dinheiro.
 */
export function logEvent(
  level: LogEventLevel,
  kind: string,
  obj: Record<string, unknown>,
  msg: string,
): void {
  logger[level](obj, msg);
  void dbRecordEvent({
    ts: new Date().toISOString(),
    level: PINO_LEVEL_NUM[level],
    eventKind: kind,
    msg,
    context: redactForDb(obj),
  });
}
