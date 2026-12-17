/**
 * Alur end-to-end dengan Twilio tersimulasi: scheduler → panggilan (sim) → TwiML → WebSocket
 * ConversationRelay → state machine → connect-action → eskalasi. Signature selalu divalidasi.
 */
import { describe, expect, it } from "vitest";
import {
  BASE,
  answerCheck,
  connectAction,
  createDemoPermit,
  escIdOf,
  permitDetail,
  popOneCall,
  popSimCalls,
  runDurableObjectAlarm,
  runNext,
  session,
  triggerNextCheck,
  twilioPost,
} from "./helpers";

const WATCHER = "+6281200000001";
const SUPERVISOR = "+6281200000002";

describe("check aman", () => {
  it("suara: 'aman nggak ada asap' → 'iya masih di sini' → SAFE", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const call = await popOneCall(WATCHER);
    const { relay, twiml, checkId } = await answerCheck(call);
    expect(twiml).toContain('language="id-ID"');
    expect(twiml).toContain("Halo Budi");

    const q2 = await relay.say("aman, nggak ada asap");
    expect(q2).toMatchObject({ type: "text", last: true });
    expect(q2.token).toContain("APAR");

    const end = await relay.say("iya masih di sini");
    expect(end.type).toBe("end");
    const handoff = JSON.parse(end.handoffData);
    expect(handoff).toMatchObject({ reason: "SAFE", checkId });
    expect(handoff.say).toContain("tercatat aman");

    const ca = await connectAction(checkId, end.handoffData);
    expect(ca.text).toContain("<Say");
    expect(ca.text).toContain("<Hangup/>");

    const d = await permitDetail(p.id);
    expect(d.permit.status).toBe("ACTIVE");
    expect(d.checks[0]).toMatchObject({ seq: 1, status: "SAFE", answered_via: "SPEECH" });
    expect(d.turns.filter((t) => t.role === "watcher").map((t) => t.label)).toEqual(["SAFE", "YES"]);

    // Status callback 'completed' setelah sesi selesai tidak mengubah hasil (idempoten).
    await twilioPost(call.status_callback, { CallSid: call.sid, CallStatus: "completed", CallDuration: "31" });
    expect((await permitDetail(p.id)).checks[0]!.status).toBe("SAFE");
  });

  it("DTMF: tekan 1 di tengah sapaan, lalu 1 → SAFE via tombol", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const { relay } = await answerCheck(await popOneCall(WATCHER));
    expect((await relay.press("1")).token).toContain("APAR");
    expect((await relay.press("1")).type).toBe("end");
    expect((await permitDetail(p.id)).checks[0]).toMatchObject({ status: "SAFE", answered_via: "DTMF" });
  });

  it("check final aman → permit CLOSED dan jadwal dikosongkan", async () => {
    const p = await createDemoPermit({ watchMinutes: 2, intervalMinutes: 2 }); // hanya check final
    await triggerNextCheck(p.id);
    const { relay, checkId } = await answerCheck(await popOneCall(WATCHER));
    await relay.press("1");
    expect((await relay.press("1")).token).toContain("lantai bawah");
    const end = await relay.say("sudah dicek semua");
    expect(JSON.parse(end.handoffData).reason).toBe("SAFE");
    await connectAction(checkId, end.handoffData);
    expect((await permitDetail(p.id)).permit.status).toBe("CLOSED");
  });
});

describe("eskalasi bahaya (LIVE_BRIDGE)", () => {
  it("'ada asap dari balik dinding' → handoff → <Dial> supervisor → tersambung", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const { relay, checkId } = await answerCheck(await popOneCall(WATCHER));
    const end = await relay.say("ada asap dari balik dinding");
    expect(end.type).toBe("end");
    const handoff = JSON.parse(end.handoffData);
    expect(handoff.reason).toBe("HAZARD");
    expect(handoff.escId).toMatch(/^esc_/);

    const ca = await connectAction(checkId, end.handoffData);
    expect(ca.text).toContain(`<Number>${SUPERVISOR}</Number>`);
    expect(ca.text.indexOf("<Say")).toBeLessThan(ca.text.indexOf("<Dial"));

    let d = await permitDetail(p.id);
    expect(d.permit.status).toBe("ESCALATED");
    expect(d.checks[0]!.status).toBe("HAZARD");
    expect(d.escalations[0]).toMatchObject({ reason: "HAZARD", mode: "LIVE_BRIDGE", ack_status: "PENDING" });

    const da = await twilioPost(`${BASE}/twilio/dial-action?escId=${handoff.escId}`, { DialCallStatus: "completed" });
    expect(da.text).toContain("<Hangup/>");
    d = await permitDetail(p.id);
    expect(d.escalations[0]!.ack_status).toBe("BRIDGED");
  });

  it("tekan 9 → handoff; supervisor tidak angkat → alert call → tekan 1 → ACKED", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const { relay, checkId } = await answerCheck(await popOneCall(WATCHER));
    const end = await relay.press("9");
    const { escId } = JSON.parse(end.handoffData);
    await connectAction(checkId, end.handoffData);

    const da = await twilioPost(`${BASE}/twilio/dial-action?escId=${escId}`, { DialCallStatus: "no-answer" });
    expect(da.text).toContain("Supervisor tidak menjawab");

    const alert = await popOneCall(SUPERVISOR);
    const voice = await twilioPost(alert.url, { CallSid: alert.sid });
    expect(voice.text).toContain("<Gather");
    expect(voice.text).toContain("tanda bahaya");
    const gather = await twilioPost(`${BASE}/twilio/escalation/gather?escId=${escIdOf(alert)}`, { Digits: "1" });
    expect(gather.text).toContain("konfirmasi tercatat");

    const d = await permitDetail(p.id);
    expect(d.escalations.map((e) => `${e.mode}:${e.ack_status}`)).toEqual(["LIVE_BRIDGE:FAILED", "ALERT_CALL:ACKED"]);
  });
});

describe("tidak ada respons", () => {
  it("tidak diangkat 2x → retry lalu alert ke supervisor; supervisor tidak angkat 2x → NO_ACK", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const c1 = await popOneCall(WATCHER);
    await twilioPost(c1.status_callback, { CallSid: c1.sid, CallStatus: "no-answer" });

    await runNext(p.id, "CHECK"); // retry attempt 2
    const c2 = await popOneCall(WATCHER);
    expect(c2.sid).not.toBe(c1.sid);
    await twilioPost(c2.status_callback, { CallSid: c2.sid, CallStatus: "busy" });

    let d = await permitDetail(p.id);
    expect(d.checks.map((c) => `${c.seq}.${c.attempt}:${c.status}`)).toEqual(["1.1:FAILED", "1.2:FAILED"]);
    expect(d.escalations[0]).toMatchObject({ reason: "NO_RESPONSE", mode: "ALERT_CALL", ack_status: "PENDING" });
    expect(d.permit.status).toBe("ESCALATED");

    const a1 = await popOneCall(SUPERVISOR);
    expect((await twilioPost(a1.url, {})).text).toContain("tidak merespons pengecekan ke-1");
    await twilioPost(a1.status_callback, { CallSid: a1.sid, CallStatus: "no-answer" });
    await runNext(p.id, "ESC_RETRY");
    const a2 = await popOneCall(SUPERVISOR);
    await twilioPost(a2.status_callback, { CallSid: a2.sid, CallStatus: "completed" }); // diangkat tapi tidak tekan 1

    d = await permitDetail(p.id);
    expect(d.escalations[0]).toMatchObject({ ack_status: "NO_ACK", attempt: 2 });
  });

  it("diangkat tapi diam 2x → NO_RESPONSE → retry dijadwalkan", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const { relay, checkId } = await answerCheck(await popOneCall(WATCHER));
    // Tunggu sampai setup diproses (state tersimpan) sebelum memicu alarm diam.
    await relay.press("0");
    expect(await runDurableObjectAlarm(session(checkId))).toBe(true);
    expect((await relay.next()).token).toContain("Tekan 1");
    expect(await runDurableObjectAlarm(session(checkId))).toBe(true);
    const end = await relay.next();
    expect(JSON.parse(end.handoffData).reason).toBe("NO_RESPONSE");

    const d = await permitDetail(p.id);
    expect(d.checks[0]!.status).toBe("NO_RESPONSE");
    const calls = await popSimCalls();
    expect(calls).toEqual([]); // retry belum jatuh tempo
  });

  it("ucapan tidak jelas 2x → mode tombol", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const { relay } = await answerCheck(await popOneCall(WATCHER));
    expect((await relay.say("hah")).token).toContain("kurang jelas");
    expect((await relay.say("bentar")).token).toContain("Tekan 9");
    expect((await relay.say("aman")).token).toContain("Tekan 9"); // suara tidak diterima lagi
    expect((await relay.press("1")).token).toContain("APAR");
  });
});

describe("noncompliant", () => {
  it("'nggak, lagi di toilet' → NONCOMPLIANT + alert call ke supervisor", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const { relay } = await answerCheck(await popOneCall(WATCHER));
    await relay.say("aman");
    const end = await relay.say("nggak, lagi di toilet");
    expect(JSON.parse(end.handoffData).reason).toBe("NONCOMPLIANT");
    const alert = await popOneCall(SUPERVISOR);
    expect((await twilioPost(alert.url, {})).text).toContain("tidak berada di lokasi");
    expect((await permitDetail(p.id)).escalations[0]).toMatchObject({ reason: "NONCOMPLIANT", mode: "ALERT_CALL" });
  });
});

describe("urutan pesan", () => {
  it("regresi: prompt yang dikirim langsung setelah setup tidak terbuang", async () => {
    for (let i = 0; i < 5; i++) {
      const p = await createDemoPermit();
      await triggerNextCheck(p.id);
      const { relay } = await answerCheck(await popOneCall(WATCHER)); // setup sudah dikirim, tanpa menunggu
      relay.send({ type: "prompt", voicePrompt: "ada asap dari balik dinding", last: true });
      relay.send({ type: "dtmf", digit: "1" }); // diabaikan karena sesi sudah selesai
      const end = await relay.next();
      expect(end.type).toBe("end");
      expect(JSON.parse(end.handoffData).reason).toBe("HAZARD");
    }
  });
});

describe("keamanan WebSocket & sesi", () => {
  it("token WS dari check lain ditolak", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const call = await popOneCall(WATCHER);
    const twiml = (await twilioPost(call.url, {})).text;
    const wsUrl = /<ConversationRelay url="([^"]+)"/.exec(twiml)![1]!.replace(/&amp;/g, "&");
    const forged = wsUrl.replace(/checkId=[^&]+/, "checkId=chk_other");
    const { computeTwilioSignature } = await import("../../src/integrations/twilio");
    const { env, SELF } = await import("cloudflare:test");
    const res = await SELF.fetch(forged.replace(/^wss:/, "https:"), {
      headers: { Upgrade: "websocket", "X-Twilio-Signature": await computeTwilioSignature(env.TWILIO_AUTH_TOKEN, forged) },
    });
    expect(res.status).toBe(403);
  });

  it("connect-action tanpa HandoffData (sesi error) → check FAILED + retry", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const call = await popOneCall(WATCHER);
    const checkId = new URL(call.url).searchParams.get("checkId")!;
    await answerCheck(call).then(({ relay }) => relay.press("0"));
    const r = await twilioPost(`${BASE}/twilio/connect-action?checkId=${checkId}`, { SessionStatus: "failed", ErrorCode: "64105" });
    expect(r.text).toContain("<Hangup/>");
    expect((await permitDetail(p.id)).checks[0]!.status).toBe("FAILED");
  });
});
