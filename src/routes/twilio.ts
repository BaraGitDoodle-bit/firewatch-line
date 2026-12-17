import { Hono, type Context } from "hono";
import type { Env } from "../env";
import { greeting, S } from "../domain/scripts";
import type { Check } from "../domain/types";
import { log } from "../lib/log";
import type { HandoffData } from "../do/call-session";
import {
  conversationRelayTwiml,
  dialTwiml,
  gatherTwiml,
  hangupTwiml,
  makeWsToken,
  SAY_VOICE,
  sayTwiml,
  validateTwilioSignature,
  verifyWsToken,
  wsSignatureCandidates,
} from "../integrations/twilio";
import { xmlEscape } from "../lib/util";
import {
  ackEscalation,
  alertMessage,
  ensureBridgeEscalation,
  finalizeSession,
  makeDeps,
  onBridgeResult,
  onCheckCallStatus,
  onEscalationCallStatus,
} from "../services/flow";

type Vars = { params: Record<string, string> };

/**
 * Status check yang boleh menerima TwiML / WebSocket. PENDING ikut karena Twilio bisa meminta TwiML
 * sebelum kita sempat menyimpan CallSid (createCall baru selesai setelah Twilio menerima panggilan).
 */
const LIVE_CHECK: Check["status"][] = ["PENDING", "CALLING", "IN_PROGRESS"];
type C = Context<{ Bindings: Env; Variables: Vars }>;

export const twilio = new Hono<{ Bindings: Env; Variables: Vars }>();

const twiml = (c: C, body: string) => c.body(body, 200, { "Content-Type": "text/xml; charset=utf-8" });

/** URL persis yang dipanggil Twilio, dibangun dari PUBLIC_BASE_URL (bukan host request). */
function signedUrl(c: C, base: string): string {
  const u = new URL(c.req.url);
  return `${base}${u.pathname}${u.search}`;
}

/** §11: signature gagal → 403 + event ERROR (kalau check/eskalasi dikenali; tanpa isi body). */
async function recordSignatureFailure(c: C, path: string): Promise<void> {
  const d = makeDeps(c.env);
  const checkId = c.req.query("checkId");
  const escId = c.req.query("escId");
  const check = checkId ? await d.repo.getCheck(checkId) : null;
  const esc = !check && escId ? await d.repo.getEscalation(escId) : null;
  const permitId = check?.permit_id ?? esc?.permit_id;
  if (permitId) await d.repo.event(permitId, "ERROR", { message: "invalid twilio signature", path }, check?.id);
  else log.warn("invalid twilio signature", { path });
}

// Validasi X-Twilio-Signature untuk semua webhook POST.
twilio.use("*", async (c, next) => {
  if (c.req.method !== "POST") return next();
  const d = makeDeps(c.env);
  const form = await c.req.parseBody();
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(form)) if (typeof v === "string") params[k] = v;
  const res = await validateTwilioSignature(c.env.TWILIO_AUTH_TOKEN, c.req.header("X-Twilio-Signature") ?? null, [signedUrl(c, d.cfg.baseUrl)], params);
  if (!res.ok) {
    await recordSignatureFailure(c, new URL(c.req.url).pathname);
    return c.text("invalid signature", 403);
  }
  c.set("params", params);
  await next();
});

// ---- Check: TwiML ConversationRelay ----
twilio.post("/voice/check", async (c) => {
  const d = makeDeps(c.env);
  const checkId = c.req.query("checkId") ?? "";
  const check = await d.repo.getCheck(checkId);
  const permit = check ? await d.repo.getPermit(check.permit_id) : null;
  if (!check || !permit || !LIVE_CHECK.includes(check.status)) return twiml(c, hangupTwiml());

  // T-07 / akun trial (ConversationRelay tidak tersedia): hanya <Say> statis. Tidak ada jawaban yang
  // bisa diberikan, jadi check berakhir NO_RESPONSE → retry → alert ke supervisor (alur C-07).
  if (d.cfg.voiceMode === "say-test") {
    await d.repo.event(permit.id, "SESSION_STARTED", { callSid: c.get("params").CallSid, voiceMode: "say-test" }, checkId);
    return twiml(c, sayTwiml(`Tes koneksi FireWatch untuk ${permit.location}. Pengecekan ke-${check.seq}. Panggilan ini tidak meminta jawaban.`));
  }

  const token = await makeWsToken(c.env.WS_TOKEN_SECRET, checkId, Date.now() + 10 * 60_000);
  const wsBase = d.cfg.baseUrl.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
  const wsUrl = `${wsBase}/twilio/ws?checkId=${encodeURIComponent(checkId)}&t=${encodeURIComponent(token)}`;
  return twiml(
    c,
    conversationRelayTwiml({
      wsUrl,
      actionUrl: `${d.cfg.baseUrl}/twilio/connect-action?checkId=${encodeURIComponent(checkId)}`,
      greeting: greeting({ watcherName: permit.watcher_name, location: permit.location, seq: check.seq, kind: check.kind }),
      checkId,
      ttsProvider: d.cfg.ttsProvider || undefined,
      voice: d.cfg.ttsVoice || undefined,
    }),
  );
});

// ---- Check: WebSocket ConversationRelay → DO CallSession ----
twilio.get("/ws", async (c) => {
  if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") return c.text("expected websocket", 426);
  const d = makeDeps(c.env);
  const checkId = c.req.query("checkId") ?? "";
  const u = new URL(c.req.url);
  const wsBase = d.cfg.baseUrl.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
  const sig = await validateTwilioSignature(
    c.env.TWILIO_AUTH_TOKEN,
    c.req.header("X-Twilio-Signature") ?? null,
    wsSignatureCandidates(`${wsBase}${u.pathname}${u.search}`),
  );
  if (!sig.ok) {
    await recordSignatureFailure(c, "/twilio/ws");
    return c.text("invalid signature", 403);
  }
  if (!(await verifyWsToken(c.env.WS_TOKEN_SECRET, checkId, c.req.query("t") ?? null, Date.now()))) {
    return c.text("invalid token", 403);
  }
  const check = await d.repo.getCheck(checkId);
  if (!check || !LIVE_CHECK.includes(check.status)) return c.text("check not live", 409);
  // VERIFIKASI-17: catat bentuk URL yang cocok (wss:// atau https://) saat tes call pertama.
  await d.repo.event(check.permit_id, "WS_HANDSHAKE", { signedForm: sig.matchedUrl?.split(":")[0] }, checkId);

  const stub = c.env.CALL_SESSION.get(c.env.CALL_SESSION.idFromName(checkId));
  const headers = new Headers(c.req.raw.headers);
  headers.set("x-check-id", checkId);
  return stub.fetch(new Request(c.req.raw.url, { headers }));
});

// ---- Check: setelah <Connect> selesai ----
twilio.post("/connect-action", async (c) => {
  const d = makeDeps(c.env);
  const p = c.get("params");
  const checkId = c.req.query("checkId") ?? "";
  let handoff: HandoffData | null = null;
  try {
    handoff = p.HandoffData ? (JSON.parse(p.HandoffData) as HandoffData) : null;
  } catch {
    handoff = null;
  }
  if (!handoff || handoff.checkId !== checkId) {
    // Sesi gagal (mis. error 64101/64102) atau putus tanpa hasil.
    const check = await d.repo.getCheck(checkId);
    if (check) {
      await d.repo.event(check.permit_id, "ERROR", { message: "session ended without handoff", errorCode: p.ErrorCode, status: p.SessionStatus }, checkId);
      await finalizeSession(d, checkId, "ERROR");
    }
    return twiml(c, hangupTwiml());
  }

  const say = handoff.say ?? "";
  if (handoff.reason === "HAZARD") {
    // escId bisa hilang kalau finalize di CallSession gagal (mis. D1 error). Bahaya tetap harus
    // disambungkan, jadi cari / buat ulang eskalasi LIVE_BRIDGE untuk check ini.
    const esc = await ensureBridgeEscalation(d, checkId, handoff.escId);
    if (!esc) {
      const check = await d.repo.getCheck(checkId);
      if (check) await d.repo.event(check.permit_id, "ERROR", { message: "hazard without escalation" }, checkId);
      else log.error("hazard handoff for unknown check", { checkId });
      return twiml(c, sayTwiml(S.hazardFallback));
    }
    if (esc.ack_status === "PENDING") {
      await d.repo.event(esc.permit_id, "ESCALATION_DIAL_STARTED", { escId: esc.id, mode: "LIVE_BRIDGE" }, checkId);
      const dial = dialTwiml({
        callerId: d.cfg.fromNumber,
        number: esc.target_phone,
        actionUrl: `${d.cfg.baseUrl}/twilio/dial-action?escId=${encodeURIComponent(esc.id)}`,
      });
      // Sisipkan <Say> sebelum <Dial>.
      return twiml(c, dial.replace("<Response>", `<Response><Say language="id-ID" voice="${SAY_VOICE}">${xmlEscape(say)}</Say>`));
    }
  }
  return twiml(c, say ? sayTwiml(say) : hangupTwiml());
});

twilio.post("/dial-action", async (c) => {
  const d = makeDeps(c.env);
  const result = await onBridgeResult(d, c.req.query("escId") ?? "", c.get("params").DialCallStatus ?? "");
  if (result === "BRIDGED") return twiml(c, hangupTwiml());
  return twiml(c, sayTwiml(S.hazardFallback));
});

// Panggilan MASUK ke nomor Twilio (diisi di Console: "A call comes in"). Sistem hanya menelepon keluar.
twilio.post("/voice/inbound", (c) =>
  twiml(c, sayTwiml("Ini nomor FireWatch untuk panggilan otomatis. Untuk keadaan darurat, hubungi supervisor atau nomor darurat site.")),
);

twilio.post("/status/check", async (c) => {
  const p = c.get("params");
  await onCheckCallStatus(makeDeps(c.env), c.req.query("checkId") ?? "", p.CallStatus ?? "", p);
  return c.body(null, 204);
});

// ---- Eskalasi: panggilan alert ke supervisor ----
twilio.post("/escalation/voice", async (c) => {
  const d = makeDeps(c.env);
  const escId = c.req.query("escId") ?? "";
  const esc = await d.repo.getEscalation(escId);
  if (!esc || esc.ack_status !== "PENDING") return twiml(c, hangupTwiml());
  return twiml(
    c,
    gatherTwiml({
      message: await alertMessage(d, esc),
      actionUrl: `${d.cfg.baseUrl}/twilio/escalation/gather?escId=${encodeURIComponent(escId)}`,
      fallback: "Tidak ada konfirmasi. Kami akan menelepon ulang.",
    }),
  );
});

twilio.post("/escalation/gather", async (c) => {
  const d = makeDeps(c.env);
  const escId = c.req.query("escId") ?? "";
  if (c.get("params").Digits === "1" && (await ackEscalation(d, escId, "DTMF"))) {
    return twiml(c, sayTwiml("Terima kasih, konfirmasi tercatat."));
  }
  return twiml(c, sayTwiml("Konfirmasi tidak diterima. Kami akan menelepon ulang."));
});

twilio.post("/status/escalation", async (c) => {
  const p = c.get("params");
  await onEscalationCallStatus(makeDeps(c.env), c.req.query("escId") ?? "", p.CallStatus ?? "", p.CallSid);
  return c.body(null, 204);
});
