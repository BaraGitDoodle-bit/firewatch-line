/**
 * Logger + sanitasi payload audit. Field yang namanya mengandung token/secret/phone/password/authorization
 * tidak pernah ditulis apa adanya (SPEC §11: "Logger menolak field bernama *token*, *secret*, *phone*").
 * Nomor E.164 di dalam string juga disamarkan.
 */
import { maskPhone } from "./util";

const SENSITIVE_KEY = /token|secret|phone|password|authorization|api_?key/i;
const E164_IN_TEXT = /\+[1-9]\d{7,14}/g;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 5) return "[depth]";
  if (typeof value === "string") return value.replace(E164_IN_TEXT, (m) => maskPhone(m));
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) ? "[redacted]" : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

type Level = "info" | "warn" | "error";

function emit(level: Level, message: string, fields?: Record<string, unknown>) {
  const line = JSON.stringify({ level, message: redact(message), ...(fields ? (redact(fields) as object) : {}) });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const log = {
  info: (m: string, f?: Record<string, unknown>) => emit("info", m, f),
  warn: (m: string, f?: Record<string, unknown>) => emit("warn", m, f),
  error: (m: string, f?: Record<string, unknown>) => emit("error", m, f),
};
