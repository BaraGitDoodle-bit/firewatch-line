import type { PermitScheduler } from "./do/permit-scheduler";
import type { CallSession } from "./do/call-session";

export interface Env {
  DB: D1Database;
  PERMIT_SCHEDULER: DurableObjectNamespace<PermitScheduler>;
  CALL_SESSION: DurableObjectNamespace<CallSession>;

  ENVIRONMENT: "local" | "test" | "staging" | "production";
  PUBLIC_BASE_URL: string;
  TELEPHONY_MODE: "twilio" | "sim";
  TWILIO_FROM_NUMBER: string;
  DEMO_MODE: string;
  /** "fail" mensimulasikan LLM timeout untuk tes fallback; ditolak di production. */
  LLM_MODE: "off" | "gemini" | "fail";
  GEMINI_MODEL: string;
  LLM_DAILY_LIMIT: string;
  ALLOWED_PREFIXES: string;
  MAX_ACTIVE_PERMITS: string;
  MAX_CALLS_PER_DAY: string;
  RETRY_DELAY_SECONDS: string;
  TTS_PROVIDER: string;
  TTS_VOICE: string;
  /** "relay" (default) = ConversationRelay. "say-test" = <Say> statis untuk tes akun trial; ditolak di production. */
  VOICE_MODE?: "relay" | "say-test";

  // secrets
  ADMIN_TOKEN: string;
  WS_TOKEN_SECRET: string;
  TWILIO_ACCOUNT_SID: string;
  TWILIO_AUTH_TOKEN: string;
  TWILIO_API_KEY_SID: string;
  TWILIO_API_KEY_SECRET: string;
  GEMINI_API_KEY?: string;
}

export interface Config {
  environment: Env["ENVIRONMENT"];
  baseUrl: string;
  telephonyMode: Env["TELEPHONY_MODE"];
  fromNumber: string;
  demoMode: boolean;
  llmEnabled: boolean;
  llmFailMode: boolean;
  geminiModel: string;
  llmDailyLimit: number;
  allowedPrefixes: string[];
  maxActivePermits: number;
  maxCallsPerDay: number;
  retryDelayMs: number;
  ttsProvider: string;
  ttsVoice: string;
  voiceMode: "relay" | "say-test";
}

const int = (v: string | undefined, fallback: number) => {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) ? n : fallback;
};

/** Panjang minimum secret. ADMIN_TOKEN ≥ 32 karakter sesuai SPEC §4. */
const REQUIRED_SECRETS = { ADMIN_TOKEN: 32, WS_TOKEN_SECRET: 16, TWILIO_AUTH_TOKEN: 16 } as const;

/** Bangun konfigurasi tervalidasi. Melempar error kalau secret wajib kosong. */
export function config(env: Env): Config {
  for (const [k, min] of Object.entries(REQUIRED_SECRETS) as [keyof typeof REQUIRED_SECRETS, number][]) {
    if (!env[k] || env[k].length < min) throw new Error(`Missing or too short secret: ${k}`);
  }
  if (
    env.ENVIRONMENT === "production" &&
    (env.TELEPHONY_MODE === "sim" || env.LLM_MODE === "fail" || env.VOICE_MODE === "say-test")
  ) {
    throw new Error("TELEPHONY_MODE=sim / LLM_MODE=fail / VOICE_MODE=say-test are not allowed in production");
  }
  const demoMode = env.DEMO_MODE === "true";
  return {
    environment: env.ENVIRONMENT,
    baseUrl: env.PUBLIC_BASE_URL.replace(/\/+$/, ""),
    telephonyMode: env.TELEPHONY_MODE,
    fromNumber: env.TWILIO_FROM_NUMBER,
    demoMode,
    // Gemini free tier memakai data untuk improve produk + human review, jadi hanya boleh
    // dipakai di mode demo (data sintetis) dan kalau API key ada.
    llmEnabled: env.LLM_MODE === "gemini" && demoMode && !!env.GEMINI_API_KEY && !!env.GEMINI_MODEL,
    llmFailMode: env.LLM_MODE === "fail",
    geminiModel: env.GEMINI_MODEL,
    llmDailyLimit: int(env.LLM_DAILY_LIMIT, 15),
    allowedPrefixes: (env.ALLOWED_PREFIXES || "+62").split(",").map((s) => s.trim()).filter(Boolean),
    maxActivePermits: int(env.MAX_ACTIVE_PERMITS, 5),
    maxCallsPerDay: int(env.MAX_CALLS_PER_DAY, 60),
    retryDelayMs: int(env.RETRY_DELAY_SECONDS, 60) * 1000,
    ttsProvider: env.TTS_PROVIDER ?? "",
    ttsVoice: env.TTS_VOICE ?? "",
    voiceMode: env.VOICE_MODE === "say-test" ? "say-test" : "relay",
  };
}
