import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  computeTwilioSignature,
  conversationRelayTwiml,
  dialTwiml,
  gatherTwiml,
  makeWsToken,
  validateTwilioSignature,
  verifyWsToken,
  wsSignatureCandidates,
} from "../../src/integrations/twilio";
import { fmtTimeWIB, maskPhone, parseLocalWIB, xmlEscape } from "../../src/lib/util";

const require = createRequire(import.meta.url);
const twilioSdk = require("twilio") as {
  getExpectedTwilioSignature(token: string, url: string, params: Record<string, string>): string;
};

describe("signature X-Twilio-Signature", () => {
  const token = "12345";
  const url = "https://mycompany.com/myapp.php?foo=1&bar=2";
  const params = { CallSid: "CA1234567890ABCDE", Caller: "+12349013030", Digits: "1234", From: "+12349013030", To: "+18005551212" };

  it("sama dengan implementasi resmi SDK Twilio", async () => {
    expect(await computeTwilioSignature(token, url, params)).toBe(twilioSdk.getExpectedTwilioSignature(token, url, params));
  });

  it("tanpa params (handshake WebSocket) juga sama dengan SDK", async () => {
    const ws = "wss://fw.test/twilio/ws?checkId=chk_1&t=abc";
    expect(await computeTwilioSignature(token, ws, {})).toBe(twilioSdk.getExpectedTwilioSignature(token, ws, {}));
  });

  it("validasi: cocok, salah token, param diubah, header kosong", async () => {
    const sig = await computeTwilioSignature(token, url, params);
    expect((await validateTwilioSignature(token, sig, [url], params)).ok).toBe(true);
    expect((await validateTwilioSignature("wrong", sig, [url], params)).ok).toBe(false);
    expect((await validateTwilioSignature(token, sig, [url], { ...params, Digits: "9" })).ok).toBe(false);
    expect((await validateTwilioSignature(token, null, [url], params)).ok).toBe(false);
  });

  it("kandidat URL WebSocket mencakup bentuk wss dan https", async () => {
    const ws = "wss://fw.test/twilio/ws?checkId=x";
    expect(wsSignatureCandidates(ws)).toEqual([ws, "https://fw.test/twilio/ws?checkId=x"]);
    const sigHttps = await computeTwilioSignature(token, "https://fw.test/twilio/ws?checkId=x");
    const r = await validateTwilioSignature(token, sigHttps, wsSignatureCandidates(ws));
    expect(r).toEqual({ ok: true, matchedUrl: "https://fw.test/twilio/ws?checkId=x" });
  });
});

describe("token WebSocket", () => {
  it("valid, kedaluwarsa, checkId lain, rusak", async () => {
    const now = 1_000_000;
    const t = await makeWsToken("secret-secret-secret", "chk_a", now + 60_000);
    expect(await verifyWsToken("secret-secret-secret", "chk_a", t, now)).toBe(true);
    expect(await verifyWsToken("secret-secret-secret", "chk_a", t, now + 120_000)).toBe(false);
    expect(await verifyWsToken("secret-secret-secret", "chk_b", t, now)).toBe(false);
    expect(await verifyWsToken("secret-secret-secret", "chk_a", "123.abc", now)).toBe(false);
    expect(await verifyWsToken("secret-secret-secret", "chk_a", null, now)).toBe(false);
  });
});

describe("TwiML", () => {
  it("ConversationRelay memuat atribut wajib dan meng-escape nilai dinamis", () => {
    const x = conversationRelayTwiml({
      wsUrl: "wss://fw.test/twilio/ws?checkId=c1&t=x",
      actionUrl: "https://fw.test/twilio/connect-action?checkId=c1",
      greeting: `Halo "Budi" <script> & co`,
      checkId: "c1",
    });
    for (const attr of ['language="id-ID"', 'dtmfDetection="true"', 'reportInputDuringAgentSpeech="any"', 'applicationReconnect="true"', 'interruptible="any"']) {
      expect(x).toContain(attr);
    }
    expect(x).toContain("checkId=c1&amp;t=x");
    expect(x).toContain("&quot;Budi&quot; &lt;script&gt; &amp; co");
    expect(x).not.toContain("<script>");
    expect(x).toContain('<Parameter name="checkId" value="c1"/>');
    expect(x).not.toContain("ttsProvider"); // default Twilio untuk id-ID
  });

  it("Dial dan Gather", () => {
    expect(dialTwiml({ callerId: "+1500", number: "+62812", actionUrl: "https://a/b?x=1&y=2" })).toContain(
      '<Dial callerId="+1500" timeout="20" action="https://a/b?x=1&amp;y=2"><Number>+62812</Number></Dial>',
    );
    const g = gatherTwiml({ message: "Tekan 1", actionUrl: "https://a/g", fallback: "bye" });
    expect(g).toContain('<Gather input="dtmf" numDigits="1"');
    expect(g.indexOf("bye")).toBeGreaterThan(g.indexOf("</Gather>"));
  });
});

describe("util", () => {
  it("xmlEscape", () => expect(xmlEscape(`a&b<c>"d'`)).toBe("a&amp;b&lt;c&gt;&quot;d&apos;"));
  it("maskPhone", () => expect(maskPhone("+6281234567890")).toBe("+62812****890"));
  it("parseLocalWIB ↔ fmtTimeWIB", () => {
    const ms = parseLocalWIB("2026-12-17T14:30")!;
    expect(ms).toBe(Date.UTC(2026, 11, 17, 7, 30));
    expect(fmtTimeWIB(ms)).toBe("14.30");
    expect(parseLocalWIB("17/12/2026")).toBeNull();
  });
});
