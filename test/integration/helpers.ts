/** Helper integration test: berperan sebagai Twilio (webhook bertanda tangan + WebSocket ConversationRelay). */
import { env, runDurableObjectAlarm, SELF } from "cloudflare:test";
import { computeTwilioSignature } from "../../src/integrations/twilio";

export const BASE = "https://fw.test";
const auth = { Authorization: `Bearer ${env.ADMIN_TOKEN}` };

export async function api(path: string, init: RequestInit = {}) {
  const res = await SELF.fetch(`${BASE}${path}`, {
    ...init,
    headers: { ...auth, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  return { status: res.status, json: (await res.json()) as any };
}

export async function twilioPost(url: string, params: Record<string, string> = {}, opts: { badSignature?: boolean } = {}) {
  const sig = opts.badSignature ? "AAAA" : await computeTwilioSignature(env.TWILIO_AUTH_TOKEN, url, params);
  const res = await SELF.fetch(url, {
    method: "POST",
    headers: { "X-Twilio-Signature": sig, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  return { status: res.status, text: await res.text() };
}

export async function createDemoPermit(overrides: Record<string, unknown> = {}) {
  const r = await api("/api/permits", {
    method: "POST",
    body: JSON.stringify({
      location: "Pump House B",
      workType: "Pengelasan",
      watcherName: "Budi",
      watcherPhone: "+6281200000001",
      supervisorName: "Pak Andi",
      supervisorPhone: "+6281200000002",
      workEndAt: Date.now(),
      watchMinutes: 6,
      intervalMinutes: 2,
      consent: true,
      ...overrides,
    }),
  });
  if (r.status !== 201) throw new Error(`create permit failed: ${JSON.stringify(r.json)}`);
  return r.json.data as { id: string };
}

export const scheduler = (permitId: string) => env.PERMIT_SCHEDULER.get(env.PERMIT_SCHEDULER.idFromName(permitId));
export const session = (checkId: string) => env.CALL_SESSION.get(env.CALL_SESSION.idFromName(checkId));

/** Majukan check berikutnya ke sekarang lalu jalankan alarm scheduler. */
export async function triggerNextCheck(permitId: string) {
  const r = await api(`/api/permits/${permitId}/check-now`, { method: "POST" });
  if (r.status !== 200) throw new Error(`check-now failed ${r.status}`);
  await runDurableObjectAlarm(scheduler(permitId));
}

/** Jalankan task terdekat bertipe tertentu (retry check / retry eskalasi) tanpa menunggu. */
export async function runNext(permitId: string, type: "CHECK" | "ESC_RETRY") {
  if (!(await scheduler(permitId).pullForward(type))) throw new Error(`no pending ${type} task`);
  await runDurableObjectAlarm(scheduler(permitId));
}

export interface SimCall {
  sid: string;
  to_number: string;
  url: string;
  status_callback: string;
}

export async function popSimCalls(): Promise<SimCall[]> {
  const r = await api("/sim/calls");
  return r.json.data as SimCall[];
}

export async function popOneCall(to?: string): Promise<SimCall> {
  const calls = await popSimCalls();
  const call = to ? calls.find((c) => c.to_number === to) : calls[0];
  if (!call) throw new Error(`no sim call${to ? ` to ${to}` : ""}; got ${JSON.stringify(calls)}`);
  return call;
}

export const checkIdOf = (call: SimCall) => new URL(call.url).searchParams.get("checkId")!;
export const escIdOf = (call: SimCall) => new URL(call.url).searchParams.get("escId")!;

export class Relay {
  private queue: any[] = [];
  private waiters: ((m: any) => void)[] = [];
  constructor(readonly ws: WebSocket) {
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data as string);
      const w = this.waiters.shift();
      if (w) w(msg);
      else this.queue.push(msg);
    });
  }
  send(msg: unknown) {
    this.ws.send(JSON.stringify(msg));
  }
  next(timeoutMs = 3000): Promise<any> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("timeout waiting for relay message")), timeoutMs);
      this.waiters.push((m) => {
        clearTimeout(t);
        resolve(m);
      });
    });
  }
  async say(text: string) {
    this.send({ type: "prompt", voicePrompt: text, last: true, lang: "id-ID" });
    return this.next();
  }
  async press(digit: string) {
    this.send({ type: "dtmf", digit });
    return this.next();
  }
}

/** Jawab panggilan check: ambil TwiML, buka WebSocket bertanda tangan, kirim setup. */
export async function answerCheck(call: SimCall): Promise<{ relay: Relay; twiml: string; checkId: string }> {
  const twiml = (await twilioPost(call.url, { CallSid: call.sid, CallStatus: "in-progress" })).text;
  const m = /<ConversationRelay url="([^"]+)"/.exec(twiml);
  if (!m) throw new Error(`no ConversationRelay in TwiML: ${twiml}`);
  const wsUrl = m[1]!.replace(/&amp;/g, "&");
  const sig = await computeTwilioSignature(env.TWILIO_AUTH_TOKEN, wsUrl, {});
  const res = await SELF.fetch(wsUrl.replace(/^wss:/, "https:"), {
    headers: { Upgrade: "websocket", "X-Twilio-Signature": sig },
  });
  if (res.status !== 101 || !res.webSocket) throw new Error(`ws upgrade failed: ${res.status} ${await res.text()}`);
  const ws = res.webSocket;
  ws.accept();
  const relay = new Relay(ws);
  const checkId = checkIdOf(call);
  relay.send({ type: "setup", callSid: call.sid, customParameters: { checkId }, direction: "outbound-api" });
  return { relay, twiml, checkId };
}

/** Selesaikan <Connect> seperti Twilio: POST action URL dengan HandoffData. */
export async function connectAction(checkId: string, handoffData: string) {
  return twilioPost(`${BASE}/twilio/connect-action?checkId=${checkId}`, {
    CallSid: "CAx",
    SessionStatus: "ended",
    HandoffData: handoffData,
  });
}

export async function permitDetail(permitId: string) {
  return (await api(`/api/permits/${permitId}`)).json.data as {
    permit: { status: string };
    checks: { id: string; seq: number; attempt: number; status: string; answered_via: string | null }[];
    turns: { role: string; text: string | null; dtmf: string | null; label: string | null }[];
    escalations: { id: string; reason: string; mode: string; ack_status: string; attempt: number }[];
  };
}

export { env, runDurableObjectAlarm };
