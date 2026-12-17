/**
 * Kontrak dengan Twilio (tanpa akun): TwiML yang dikirim server dan setiap pesan WebSocket keluar
 * dicek terhadap aturan dokumentasi ConversationRelay (versi 18 Nov 2026), supaya error 64101
 * (atribut TwiML tidak valid) dan 64107 (pesan WebSocket tidak valid) ketahuan sebelum call nyata.
 * Sumber: twilio.com/docs/voice/twiml/connect/conversationrelay, .../conversationrelay/websocket-messages
 */
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { describe, expect, it } from "vitest";
import { BASE, answerCheck, connectAction, createDemoPermit, escIdOf, popOneCall, triggerNextCheck, twilioPost } from "./helpers";

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "" });
const INTERRUPT_VALUES = ["none", "dtmf", "speech", "any", "true", "false"];

// Atribut <ConversationRelay> yang dipakai + aturan nilainya.
const RELAY_RULES: Record<string, (v: string) => boolean> = {
  url: (v) => v.startsWith("wss://"),
  language: (v) => v === "id-ID",
  welcomeGreeting: (v) => v.length > 0 && v.length < 1000,
  welcomeGreetingInterruptible: (v) => INTERRUPT_VALUES.includes(v),
  interruptible: (v) => INTERRUPT_VALUES.includes(v),
  reportInputDuringAgentSpeech: (v) => ["none", "dtmf", "speech", "any"].includes(v),
  dtmfDetection: (v) => v === "true" || v === "false",
  speechTimeout: (v) => v === "auto" || (Number(v) >= 600 && Number(v) <= 5000),
  applicationReconnect: (v) => v === "true" || v === "false",
  hints: (v) => v.split(",").every((h) => h.trim().length > 0),
  ttsProvider: (v) => ["Google", "Amazon", "ElevenLabs"].includes(v),
  voice: (v) => v.length > 0,
};

// Pesan keluar yang boleh dikirim + field yang diizinkan (field tak dikenal = error 64107).
const OUTGOING_FIELDS: Record<string, string[]> = {
  text: ["type", "token", "last", "lang", "interruptible", "preemptible"],
  end: ["type", "handoffData"],
};

function assertOutgoing(msg: Record<string, unknown>) {
  const allowed = OUTGOING_FIELDS[msg.type as string];
  expect(allowed, `tipe pesan keluar tidak dikenal: ${String(msg.type)}`).toBeDefined();
  for (const k of Object.keys(msg)) expect(allowed, `field tak dikenal '${k}' di pesan ${String(msg.type)}`).toContain(k);
  if (msg.type === "text") {
    expect(typeof msg.token).toBe("string");
    expect((msg.token as string).length).toBeGreaterThan(0);
    expect(typeof msg.last).toBe("boolean");
    expect(typeof msg.interruptible).toBe("boolean");
  } else {
    expect(typeof msg.handoffData).toBe("string");
    const h = JSON.parse(msg.handoffData as string);
    expect(["SAFE", "HAZARD", "NONCOMPLIANT", "NO_RESPONSE", "ERROR"]).toContain(h.reason);
    expect(JSON.stringify(h)).not.toMatch(/\+62\d{6,}/); // tidak ada nomor HP di handoffData
  }
}

describe("kontrak TwiML", () => {
  it("<Connect><ConversationRelay> untuk check: valid XML, atribut & nilai sesuai docs, tanpa nomor HP", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const call = await popOneCall();
    const xml = (await twilioPost(call.url, { CallSid: call.sid })).text;
    expect(XMLValidator.validate(xml)).toBe(true);
    const doc = parser.parse(xml);
    const connect = doc.Response.Connect;
    expect(connect.action).toMatch(/^https:\/\/fw\.test\/twilio\/connect-action\?checkId=chk_/);
    const relay = connect.ConversationRelay;
    for (const [k, v] of Object.entries(relay)) {
      if (k === "Parameter") continue;
      expect(RELAY_RULES[k], `atribut tidak dikenal: ${k}`).toBeDefined();
      expect(RELAY_RULES[k]!(String(v)), `nilai tidak valid ${k}=${String(v)}`).toBe(true);
    }
    for (const required of ["url", "language", "dtmfDetection", "reportInputDuringAgentSpeech", "applicationReconnect"]) {
      expect(relay[required], required).toBeDefined();
    }
    expect(relay.url).toMatch(/^wss:\/\/fw\.test\/twilio\/ws\?checkId=chk_[a-z0-9]+&t=\d+\.[A-Za-z0-9_-]+$/);
    expect(relay.Parameter).toMatchObject({ name: "checkId" });
    expect(xml).not.toMatch(/\+62\d{6,}/);
  });

  it("TwiML eskalasi (Gather/Say/Dial/Hangup) valid XML dan memakai voice id-ID", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const { relay, checkId } = await answerCheck(await popOneCall("+6281200000001"));
    const end = await relay.press("9");
    const dial = (await connectAction(checkId, end.handoffData)).text;
    expect(XMLValidator.validate(dial)).toBe(true);
    const d = parser.parse(dial).Response;
    expect(d.Say.language).toBe("id-ID");
    expect(d.Dial).toMatchObject({ callerId: "+15005550006", timeout: "20" });
    expect(d.Dial.action).toMatch(/^https:\/\/fw\.test\/twilio\/dial-action\?escId=esc_/);

    const fail = (await twilioPost(`${BASE}/twilio/dial-action?escId=${JSON.parse(end.handoffData).escId}`, { DialCallStatus: "no-answer" })).text;
    expect(XMLValidator.validate(fail)).toBe(true);
    const alert = await popOneCall("+6281200000002");
    const gather = (await twilioPost(alert.url, { CallSid: alert.sid })).text;
    expect(XMLValidator.validate(gather)).toBe(true);
    const g = parser.parse(gather).Response;
    expect(g.Gather).toMatchObject({ input: "dtmf", numDigits: "1", timeout: "8" });
    expect(g.Gather.action).toBe(`https://fw.test/twilio/escalation/gather?escId=${escIdOf(alert)}`);
    expect(g.Gather.Say.voice).toMatch(/^Google\.id-ID-/);
  });
});

describe("webhook inbound (nomor Twilio → 'A call comes in')", () => {
  it("panggilan masuk bertanda tangan → <Say> informasi + <Hangup/>; tanpa signature → 403", async () => {
    const ok = await twilioPost(`${BASE}/twilio/voice/inbound`, { CallSid: "CAin", From: "+6281299999999" });
    expect(ok.status).toBe(200);
    expect(XMLValidator.validate(ok.text)).toBe(true);
    expect(ok.text).toContain("<Say");
    expect(ok.text).toContain("<Hangup/>");
    expect((await twilioPost(`${BASE}/twilio/voice/inbound`, {}, { badSignature: true })).status).toBe(403);
  });
});

describe("kontrak pesan WebSocket keluar", () => {
  it("semua pesan selama percakapan lengkap (aman, tidak jelas, pertanyaan, final) lolos skema docs", async () => {
    const p = await createDemoPermit({ watchMinutes: 2, intervalMinutes: 2 }); // hanya check final
    await triggerNextCheck(p.id);
    const { relay } = await answerCheck(await popOneCall());
    const msgs = [
      await relay.say("hah"),
      await relay.say("berapa lama lagi?"),
      await relay.say("aman nggak ada asap"),
      await relay.press("0"),
      await relay.say("iya masih di sini"),
      await relay.press("1"),
    ];
    for (const m of msgs) assertOutgoing(m);
    expect(msgs.at(-1)!.type).toBe("end");
  });
});
