/**
 * Integrasi Twilio tanpa SDK: validasi signature, token WebSocket, builder TwiML, dan Calls API.
 * Docs: https://www.twilio.com/docs/usage/webhooks/webhooks-security
 *       https://www.twilio.com/docs/voice/twiml/connect/conversationrelay
 */
import { hmacSha1Base64, hmacSha256Base64Url, timingSafeEqual } from "../lib/crypto";
import { xmlEscape } from "../lib/util";

// ---------- Signature ----------

/** base64(HMAC-SHA1(authToken, url + Σ key+value untuk param POST yang diurutkan berdasarkan key)). */
export async function computeTwilioSignature(
  authToken: string,
  url: string,
  params: Record<string, string> = {},
): Promise<string> {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, k) => acc + k + params[k], url);
  return hmacSha1Base64(authToken, data);
}

export async function validateTwilioSignature(
  authToken: string,
  signature: string | null,
  urls: string[],
  params: Record<string, string> = {},
): Promise<{ ok: boolean; matchedUrl?: string }> {
  if (!signature) return { ok: false };
  for (const url of urls) {
    const expected = await computeTwilioSignature(authToken, url, params);
    if (timingSafeEqual(expected, signature)) return { ok: true, matchedUrl: url };
  }
  return { ok: false };
}

/** Bentuk URL yang dicoba untuk handshake WebSocket. VERIFIKASI-17: wss:// vs https://. */
export function wsSignatureCandidates(wsUrl: string): string[] {
  const httpForm = wsUrl.replace(/^wss:/, "https:").replace(/^ws:/, "http:");
  return wsUrl === httpForm ? [wsUrl] : [wsUrl, httpForm];
}

// ---------- Token WebSocket sekali pakai (defense in depth di atas signature) ----------

export async function makeWsToken(secret: string, checkId: string, expMs: number): Promise<string> {
  const sig = await hmacSha256Base64Url(secret, `${checkId}.${expMs}`);
  return `${expMs}.${sig}`;
}

export async function verifyWsToken(secret: string, checkId: string, token: string | null, now: number): Promise<boolean> {
  if (!token) return false;
  const [expStr, sig] = token.split(".");
  const exp = Number(expStr);
  if (!sig || !Number.isFinite(exp) || exp < now) return false;
  const expected = await hmacSha256Base64Url(secret, `${checkId}.${exp}`);
  return timingSafeEqual(expected, sig);
}

// ---------- TwiML ----------

const xml = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;

export interface RelayTwimlParams {
  wsUrl: string;
  actionUrl: string;
  greeting: string;
  checkId: string;
  ttsProvider?: string;
  voice?: string;
}

export const RELAY_HINTS = "asap,bara,api,gosong,APAR,aman,percikan,las,gerinda,kebakaran,lokasi";

export function conversationRelayTwiml(p: RelayTwimlParams): string {
  const attrs: Record<string, string> = {
    url: p.wsUrl,
    language: "id-ID",
    welcomeGreeting: p.greeting,
    welcomeGreetingInterruptible: "any",
    interruptible: "any",
    reportInputDuringAgentSpeech: "any",
    dtmfDetection: "true",
    speechTimeout: "auto",
    applicationReconnect: "true",
    hints: RELAY_HINTS,
  };
  if (p.ttsProvider) attrs.ttsProvider = p.ttsProvider;
  if (p.voice) attrs.voice = p.voice;
  const a = Object.entries(attrs)
    .map(([k, v]) => `${k}="${xmlEscape(v)}"`)
    .join(" ");
  return xml(
    `<Connect action="${xmlEscape(p.actionUrl)}"><ConversationRelay ${a}>` +
      `<Parameter name="checkId" value="${xmlEscape(p.checkId)}"/>` +
      `</ConversationRelay></Connect>`,
  );
}

export function dialTwiml(p: { callerId: string; number: string; actionUrl: string; timeoutSec?: number }): string {
  return xml(
    `<Dial callerId="${xmlEscape(p.callerId)}" timeout="${p.timeoutSec ?? 20}" action="${xmlEscape(p.actionUrl)}">` +
      `<Number>${xmlEscape(p.number)}</Number></Dial>`,
  );
}

// VERIFIKASI-14: format nama voice Google untuk <Say>.
export const SAY_VOICE = "Google.id-ID-Standard-A";

export function sayTwiml(text: string, hangup = true): string {
  return xml(`<Say language="id-ID" voice="${SAY_VOICE}">${xmlEscape(text)}</Say>${hangup ? "<Hangup/>" : ""}`);
}

export function gatherTwiml(p: { message: string; actionUrl: string; fallback: string }): string {
  return xml(
    `<Gather input="dtmf" numDigits="1" timeout="8" action="${xmlEscape(p.actionUrl)}">` +
      `<Say language="id-ID" voice="${SAY_VOICE}">${xmlEscape(p.message)}</Say></Gather>` +
      `<Say language="id-ID" voice="${SAY_VOICE}">${xmlEscape(p.fallback)}</Say><Hangup/>`,
  );
}

export const hangupTwiml = () => xml("<Hangup/>");

// ---------- Calls API ----------

export interface CreateCallParams {
  to: string;
  url: string;
  statusCallback: string;
  timeoutSec?: number;
}

export interface Telephony {
  createCall(p: CreateCallParams): Promise<{ sid: string }>;
}

export class TelephonyError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

export class TwilioTelephony implements Telephony {
  constructor(
    private readonly accountSid: string,
    private readonly apiKeySid: string,
    private readonly apiKeySecret: string,
    private readonly from: string,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
    private readonly timeoutMs = 10_000,
  ) {}

  async createCall(p: CreateCallParams): Promise<{ sid: string }> {
    const body = new URLSearchParams({
      To: p.to,
      From: this.from,
      Url: p.url,
      Method: "POST",
      StatusCallback: p.statusCallback,
      StatusCallbackMethod: "POST",
      Timeout: String(p.timeoutSec ?? 25),
    });
    for (const ev of ["initiated", "ringing", "answered", "completed"]) body.append("StatusCallbackEvent", ev);
    let res: Response;
    try {
      res = await this.fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(this.accountSid)}/Calls.json`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${btoa(`${this.apiKeySid}:${this.apiKeySecret}`)}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      // Jaringan / timeout = sementara, boleh di-retry.
      throw new TelephonyError(`Twilio request failed: ${String(err).slice(0, 120)}`, 0, true);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      // 429 juga sementara; 4xx lain = konfigurasi (nomor, auth, geo permission).
      const retryable = res.status >= 500 || res.status === 429;
      throw new TelephonyError(`Twilio ${res.status}: ${text.slice(0, 200)}`, res.status, retryable);
    }
    const json = (await res.json()) as { sid?: string };
    if (!json.sid) throw new TelephonyError("Twilio response missing sid", 502, true);
    return { sid: json.sid };
  }
}

/** TELEPHONY_MODE=sim: tidak menelepon. Panggilan diantrikan ke tabel sim_calls untuk simulator. */
/** Nomor uji simulator yang selalu ditolak seperti Twilio 400 (mis. nomor tidak valid / geo permission mati). */
export const SIM_REJECT_NUMBER = "+628999000400";

export class SimTelephony implements Telephony {
  constructor(private readonly db: D1Database) {}

  async createCall(p: CreateCallParams): Promise<{ sid: string }> {
    if (p.to === SIM_REJECT_NUMBER) throw new TelephonyError("Twilio 400 (simulated): invalid To", 400, false);
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const sid = `CA${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
    await this.db
      .prepare("INSERT INTO sim_calls (sid, to_number, url, status_callback, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(sid, p.to, p.url, p.statusCallback, Date.now())
      .run();
    return { sid };
  }
}
