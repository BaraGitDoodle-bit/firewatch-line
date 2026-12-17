import { describe, expect, it } from "vitest";
import { config, type Env } from "../../src/env";

const base = {
  ENVIRONMENT: "staging",
  PUBLIC_BASE_URL: "https://fw.example.workers.dev/",
  TELEPHONY_MODE: "twilio",
  TWILIO_FROM_NUMBER: "+15005550006",
  DEMO_MODE: "true",
  LLM_MODE: "off",
  GEMINI_MODEL: "",
  LLM_DAILY_LIMIT: "15",
  ALLOWED_PREFIXES: "+62, +1",
  MAX_ACTIVE_PERMITS: "5",
  MAX_CALLS_PER_DAY: "60",
  RETRY_DELAY_SECONDS: "60",
  TTS_PROVIDER: "",
  TTS_VOICE: "",
  ADMIN_TOKEN: "a".repeat(32),
  WS_TOKEN_SECRET: "b".repeat(16),
  TWILIO_AUTH_TOKEN: "c".repeat(32),
} as unknown as Env;

describe("config()", () => {
  it("default: relay, slash di base URL dibuang, prefix di-trim", () => {
    const c = config(base);
    expect(c.voiceMode).toBe("relay");
    expect(c.baseUrl).toBe("https://fw.example.workers.dev");
    expect(c.allowedPrefixes).toEqual(["+62", "+1"]);
  });

  it("VOICE_MODE=say-test boleh di staging, ditolak di production", () => {
    expect(config({ ...base, VOICE_MODE: "say-test" }).voiceMode).toBe("say-test");
    expect(() => config({ ...base, ENVIRONMENT: "production", VOICE_MODE: "say-test" })).toThrow(/not allowed in production/);
  });

  it("mode tes lain ditolak di production", () => {
    expect(() => config({ ...base, ENVIRONMENT: "production", TELEPHONY_MODE: "sim" })).toThrow();
    expect(() => config({ ...base, ENVIRONMENT: "production", LLM_MODE: "fail" })).toThrow();
  });

  it("secret pendek ditolak tanpa membocorkan nilainya", () => {
    let msg = "";
    try {
      config({ ...base, ADMIN_TOKEN: "short-secret-value" });
    } catch (e) {
      msg = String(e);
    }
    expect(msg).toContain("ADMIN_TOKEN");
    expect(msg).not.toContain("short-secret-value");
  });

  it("Gemini hanya aktif kalau DEMO_MODE + key + model", () => {
    expect(config({ ...base, LLM_MODE: "gemini", GEMINI_API_KEY: "k", GEMINI_MODEL: "m" }).llmEnabled).toBe(true);
    expect(config({ ...base, LLM_MODE: "gemini", GEMINI_API_KEY: "k", GEMINI_MODEL: "m", DEMO_MODE: "false" }).llmEnabled).toBe(false);
    expect(config({ ...base, LLM_MODE: "gemini", GEMINI_MODEL: "m" }).llmEnabled).toBe(false);
  });
});
