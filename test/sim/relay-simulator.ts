/**
 * Simulator Twilio untuk `wrangler dev` (TELEPHONY_MODE=sim). Berperan sebagai Twilio:
 * mengambil panggilan dari /sim/calls, memanggil webhook TwiML dengan X-Twilio-Signature,
 * membuka WebSocket ConversationRelay, lalu memainkan skenario watcher.
 *
 *   pnpm dev                      # terminal 1 (butuh .dev.vars)
 *   pnpm sim safe|dtmf|hazard|silence|noanswer [baseUrl]
 */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const scenario = process.argv[2] ?? "safe";
const BASE = (process.argv[3] ?? "http://localhost:8787").replace(/\/+$/, "");
const vars = Object.fromEntries(
  String(readFileSync(fileURLToPath(import.meta.resolve("../../.dev.vars")), "utf8"))
    .split("\n")
    .filter((l: string) => l.includes("=") && !l.trim().startsWith("#"))
    .map((l: string) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
) as Record<string, string>;
const ADMIN = vars.ADMIN_TOKEN!;
const AUTH_TOKEN = vars.TWILIO_AUTH_TOKEN!;

const sign = (url: string, params: Record<string, string> = {}) =>
  createHmac("sha1", AUTH_TOKEN)
    .update(Object.keys(params).sort().reduce((a, k) => a + k + params[k], url))
    .digest("base64");

const log = (who: string, msg: string) => console.log(`${who.padEnd(9)}| ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api(path: string, init: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${ADMIN}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  return res.json() as Promise<any>;
}

/** URL publik (PUBLIC_BASE_URL server) diambil dari URL webhook yang dikirim server ke "Twilio". */
let PUBLIC = BASE;
const toLocal = (url: string) => url.replace(PUBLIC, BASE);

/** Seperti Twilio: tanda tangani URL publik, kirim ke server. Gagal keras kalau signature ditolak. */
async function twilioPost(url: string, params: Record<string, string> = {}) {
  const res = await fetch(toLocal(url), {
    method: "POST",
    headers: { "X-Twilio-Signature": sign(url, params), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  if (res.status === 403) throw new Error(`signature ditolak untuk ${url}`);
  return res.text();
}

async function nextCall(to?: string) {
  for (let i = 0; i < 40; i++) {
    const r = await api("/sim/calls");
    const call = (r.data as any[]).find((c) => !to || c.to_number === to);
    if (call) return call;
    await sleep(250);
  }
  throw new Error("no simulated call appeared");
}

function relay(wsUrl: string, publicWs: string, localWs: string) {
  const ws = new WebSocket(wsUrl.replace(publicWs, localWs), { headers: { "X-Twilio-Signature": sign(wsUrl) } });
  const queue: any[] = [];
  const waiters: ((m: any) => void)[] = [];
  ws.on("message", (data) => {
    const m = JSON.parse(String(data));
    const w = waiters.shift();
    w ? w(m) : queue.push(m);
  });
  const next = (ms = 20000) =>
    queue.length
      ? Promise.resolve(queue.shift())
      : new Promise<any>((res, rej) => {
          const t = setTimeout(() => rej(new Error("timeout")), ms);
          waiters.push((m) => {
            clearTimeout(t);
            res(m);
          });
        });
  const open = new Promise<void>((res, rej) => {
    ws.once("open", () => res());
    ws.once("error", rej);
  });
  return { ws, next, open, send: (m: unknown) => ws.send(JSON.stringify(m)) };
}

function show(m: any) {
  if (m.type === "text") log("agent", m.token);
  if (m.type === "end") log("agent", `[end] ${JSON.parse(m.handoffData).reason} — "${JSON.parse(m.handoffData).say}"`);
}

async function main() {
  const permit = await api("/api/permits", {
    method: "POST",
    body: JSON.stringify({
      location: "Pump House B Lt.2", workType: "Pengelasan",
      watcherName: "Budi", watcherPhone: "+6281200000001",
      supervisorName: "Pak Andi", supervisorPhone: "+6281200000002",
      workEndAt: Date.now(), watchMinutes: 6, intervalMinutes: 2, consent: true,
    }),
  });
  if (!permit.ok) throw new Error(JSON.stringify(permit));
  const pid = permit.data.id;
  log("sim", `permit ${pid} dibuat, memicu check sekarang`);
  await api(`/api/permits/${pid}/check-now`, { method: "POST" });

  const call = await nextCall("+6281200000001");
  PUBLIC = new URL(call.url).origin;
  const checkId = new URL(call.url).searchParams.get("checkId")!;
  log("twilio", `memanggil watcher (${call.sid})`);

  if (scenario === "noanswer") {
    await twilioPost(call.status_callback, { CallSid: call.sid, CallStatus: "no-answer" });
    log("twilio", "no-answer → server menjadwalkan retry");
  } else if (scenario === "saytest") {
    // Server dijalankan dengan VOICE_MODE=say-test (pengganti ConversationRelay di akun trial).
    const twiml = await twilioPost(call.url, { CallSid: call.sid });
    log("twilio", `TwiML: ${twiml.includes("<ConversationRelay") ? "ConversationRelay (SALAH)" : twiml.match(/<Say[^>]*>([^<]*)<\/Say>/)?.[1] ?? twiml}`);
    if (twiml.includes("<ConversationRelay")) process.exitCode = 1;
    await twilioPost(call.status_callback, { CallSid: call.sid, CallStatus: "completed", CallDuration: "9" });
  } else {
    const twiml = await twilioPost(call.url, { CallSid: call.sid });
    const wsUrl = /<ConversationRelay url="([^"]+)"/.exec(twiml)![1]!.replace(/&amp;/g, "&");
    const greet = /welcomeGreeting="([^"]+)"/.exec(twiml)![1]!;
    log("agent", greet.replace(/&quot;/g, '"'));
    const r = relay(wsUrl, PUBLIC.replace(/^http/, "ws"), BASE.replace(/^http/, "ws"));
    await r.open;
    r.send({ type: "setup", callSid: call.sid, customParameters: { checkId } });

    const steps: Record<string, (string | { dtmf: string } | { wait: true })[]> = {
      safe: ["aman, nggak ada asap", "iya masih di sini"],
      dtmf: [{ dtmf: "1" }, { dtmf: "1" }],
      hazard: ["ada asap dari balik dinding"],
      darurat9: ["aman", { dtmf: "9" }],
      unclear: ["hah", "bentar", { dtmf: "1" }, { dtmf: "1" }],
      // Jalankan server dengan LLM_MODE=fail: ucapan ambigu → LLM "timeout" → mode tombol.
      llmfail: ["hmm gimana ya", { dtmf: "1" }, { dtmf: "1" }],
      silence: [{ wait: true }, { wait: true }],
    };
    let last: any;
    for (const s of steps[scenario] ?? []) {
      if (typeof s === "string") {
        log("watcher", s);
        r.send({ type: "prompt", voicePrompt: s, last: true });
      } else if ("dtmf" in s) {
        log("watcher", `[tekan ${s.dtmf}]`);
        r.send({ type: "dtmf", digit: s.dtmf });
      } else log("watcher", "(diam)");
      last = await r.next(30000);
      show(last);
    }
    if (last?.type === "end") {
      const after = await twilioPost(`${PUBLIC}/twilio/connect-action?checkId=${checkId}`, { SessionStatus: "ended", HandoffData: last.handoffData });
      log("twilio", `connect-action → ${after.includes("<Dial") ? "<Dial> supervisor" : "<Hangup/>"}`);
      const h = JSON.parse(last.handoffData);
      if (h.escId) {
        await twilioPost(`${PUBLIC}/twilio/dial-action?escId=${h.escId}`, { DialCallStatus: "completed" });
        log("twilio", "supervisor mengangkat, tersambung");
      }
    }
    r.ws.close();
    await twilioPost(call.status_callback, { CallSid: call.sid, CallStatus: "completed" });
  }

  const detail = await api(`/api/permits/${pid}`);
  const checks = detail.data.checks.map((c: any) => `${c.seq}.${c.attempt}=${c.status}`).join(", ");
  const escs = detail.data.escalations.map((e: any) => `${e.reason}/${e.ack_status}`).join(", ") || "-";
  log("hasil", `permit ${detail.data.permit.status}; checks: ${checks}; eskalasi: ${escs}`);
  log("hasil", `dashboard: ${BASE}/permits/${pid}`);

  const expected: Record<string, { checks: string; escs: string; extra?: (d: any) => boolean }> = {
    safe: { checks: "1.1=SAFE", escs: "-" },
    dtmf: { checks: "1.1=SAFE", escs: "-", extra: (d) => d.checks[0].answered_via === "DTMF" },
    hazard: { checks: "1.1=HAZARD", escs: "HAZARD/BRIDGED" },
    darurat9: { checks: "1.1=HAZARD", escs: "HAZARD/BRIDGED" },
    unclear: { checks: "1.1=SAFE", escs: "-", extra: (d) => d.checks[0].answered_via === "DTMF" },
    llmfail: { checks: "1.1=SAFE", escs: "-", extra: (d) => d.turns.some((t: any) => (t.text ?? "").includes("Tekan 9")) },
    noanswer: { checks: "1.1=FAILED", escs: "-" },
    saytest: { checks: "1.1=NO_RESPONSE", escs: "-" },
    silence: { checks: "1.1=NO_RESPONSE", escs: "-" },
  };
  const exp = expected[scenario];
  const pass = !!exp && checks === exp.checks && escs === exp.escs && (!exp.extra || exp.extra(detail.data));
  log("hasil", pass ? "LULUS" : `GAGAL (diharapkan checks=${exp?.checks} eskalasi=${exp?.escs})`);
  if (!pass) process.exitCode = 1;
  if (!process.env.KEEP_PERMIT) await api(`/api/permits/${pid}/cancel`, { method: "POST" });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
