/** Calls API (fetch di-mock), retry §8.3, Gemini (fetch di-mock), validitas XML TwiML, redaksi log. */
import { XMLValidator } from "fast-xml-parser";
import { describe, expect, it, vi } from "vitest";
import { geminiClassifier } from "../../src/integrations/gemini";
import {
  conversationRelayTwiml,
  dialTwiml,
  gatherTwiml,
  hangupTwiml,
  sayTwiml,
  TelephonyError,
  TwilioTelephony,
  type Telephony,
} from "../../src/integrations/twilio";
import { redact } from "../../src/lib/log";
import { createCallWithRetry } from "../../src/services/flow";

const params = { to: "+6281200000001", url: "https://fw.test/twilio/voice/check?checkId=c1", statusCallback: "https://fw.test/twilio/status/check?checkId=c1" };

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("TwilioTelephony.createCall", () => {
  it("mengirim parameter Calls API sesuai §7.1/§8.3", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => jsonResponse(201, { sid: "CA123" }));
    const t = new TwilioTelephony("AC1", "SK1", "keysecret", "+15005550006", fetchMock as unknown as typeof fetch);
    expect(await t.createCall({ ...params, timeoutSec: 25 })).toEqual({ sid: "CA123" });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://api.twilio.com/2010-04-01/Accounts/AC1/Calls.json");
    expect(init!.method).toBe("POST");
    const headers = init!.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Basic ${btoa("SK1:keysecret")}`);
    const body = init!.body as URLSearchParams;
    expect(body.get("To")).toBe(params.to);
    expect(body.get("From")).toBe("+15005550006");
    expect(body.get("Url")).toBe(params.url);
    expect(body.get("Method")).toBe("POST");
    expect(body.get("StatusCallback")).toBe(params.statusCallback);
    expect(body.get("StatusCallbackMethod")).toBe("POST");
    expect(body.getAll("StatusCallbackEvent")).toEqual(["initiated", "ringing", "answered", "completed"]);
    expect(body.get("Timeout")).toBe("25");
  });

  it("4xx = error konfigurasi (tidak retryable), 5xx/429/jaringan = retryable", async () => {
    const make = (impl: () => Promise<Response>) => new TwilioTelephony("AC1", "SK1", "s", "+1500", impl as unknown as typeof fetch);
    for (const [status, retryable] of [[400, false], [401, false], [403, false], [404, false], [429, true], [503, true]] as const) {
      const err = await make(async () => jsonResponse(status, { message: "x" })).createCall(params).catch((e) => e);
      expect(err).toBeInstanceOf(TelephonyError);
      expect([err.status, err.retryable]).toEqual([status, retryable]);
    }
    const net = await make(async () => {
      throw new TypeError("network down");
    }).createCall(params).catch((e) => e);
    expect(net).toMatchObject({ status: 0, retryable: true });
  });

  it("respons tanpa sid dianggap gagal sementara", async () => {
    const t = new TwilioTelephony("AC1", "SK1", "s", "+1500", (async () => jsonResponse(201, {})) as unknown as typeof fetch);
    await expect(t.createCall(params)).rejects.toMatchObject({ retryable: true });
  });
});

describe("createCallWithRetry (§8.3)", () => {
  const sleep = vi.fn(async (_ms: number) => {});
  const seq = (...results: (Error | { sid: string })[]): Telephony => {
    let i = 0;
    return {
      createCall: async () => {
        const r = results[i++]!;
        if (r instanceof Error) throw r;
        return r;
      },
    };
  };

  it("5xx sekali → tunggu 5 detik → berhasil", async () => {
    sleep.mockClear();
    const r = await createCallWithRetry(seq(new TelephonyError("503", 503, true), { sid: "CA2" }), params, sleep);
    expect(r.sid).toBe("CA2");
    expect(sleep).toHaveBeenCalledWith(5000);
  });

  it("4xx tidak di-retry", async () => {
    sleep.mockClear();
    await expect(createCallWithRetry(seq(new TelephonyError("400", 400, false), { sid: "x" }), params, sleep)).rejects.toMatchObject({ status: 400 });
    expect(sleep).not.toHaveBeenCalled();
  });

  it("5xx dua kali → menyerah", async () => {
    await expect(
      createCallWithRetry(seq(new TelephonyError("503", 503, true), new TelephonyError("502", 502, true)), params, sleep),
    ).rejects.toMatchObject({ status: 502 });
  });
});

describe("geminiClassifier", () => {
  const ok = (label: string) =>
    jsonResponse(200, { candidates: [{ content: { parts: [{ text: JSON.stringify({ label, evidence: "x" }) }] } }] });

  it("hanya mengirim step + ucapan (tanpa nama/nomor/lokasi) dan memakai JSON schema", async () => {
    const fetchMock = vi.fn(async (_u: RequestInfo | URL, _i?: RequestInit) => ok("HAZARD"));
    const llm = geminiClassifier({ apiKey: "k", model: "m-flash", takeQuota: async () => true, fetchImpl: fetchMock as unknown as typeof fetch });
    expect(await llm("ada yang aneh", "Q_CONDITION")).toEqual({ label: "HAZARD" });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("/models/m-flash:generateContent");
    expect((init!.headers as Record<string, string>)["x-goog-api-key"]).toBe("k");
    const body = JSON.parse(init!.body as string);
    expect(JSON.parse(body.contents[0].parts[0].text)).toEqual({ step: "Q_CONDITION", utterance: "ada yang aneh" });
    expect(body.generationConfig.responseMimeType).toBe("application/json");
    expect(body.generationConfig.responseSchema.properties.label.enum).toContain("UNCLEAR");
  });

  it("kuota habis → null tanpa request", async () => {
    const fetchMock = vi.fn();
    const llm = geminiClassifier({ apiKey: "k", model: "m", takeQuota: async () => false, fetchImpl: fetchMock as unknown as typeof fetch });
    expect(await llm("x", "Q_CONDITION")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("HTTP error, JSON rusak, label asing, timeout → null", async () => {
    const mk = (impl: (u: unknown, i?: RequestInit) => Promise<Response>, timeoutMs?: number) =>
      geminiClassifier({ apiKey: "k", model: "m", takeQuota: async () => true, fetchImpl: impl as unknown as typeof fetch, timeoutMs });
    expect(await mk(async () => jsonResponse(429, {}))("x", "Q_CONDITION")).toBeNull();
    expect(await mk(async () => jsonResponse(200, { candidates: [{ content: { parts: [{ text: "{bukan json" }] } }] }))("x", "Q_CONDITION")).toBeNull();
    expect(await mk(async () => ok("MAYBE"))("x", "Q_CONDITION")).toBeNull();
    const hanging = (_u: unknown, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
    const t0 = Date.now();
    expect(await mk(hanging, 50)("x", "Q_CONDITION")).toBeNull();
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

describe("TwiML valid XML (parse balik)", () => {
  const cases = {
    relay: conversationRelayTwiml({ wsUrl: "wss://h/ws?a=1&b=2", actionUrl: "https://h/a?x=1&y=2", greeting: `Halo "Budi" & <C>`, checkId: "c1", ttsProvider: "Google", voice: "id-ID-Wavenet-A" }),
    dial: dialTwiml({ callerId: "+1500", number: "+62812", actionUrl: "https://h/d?e=1&f=2" }),
    gather: gatherTwiml({ message: "A & B <x>", actionUrl: "https://h/g?e=1", fallback: "bye's" }),
    say: sayTwiml(`"kutip" & <tag>`),
    hangup: hangupTwiml(),
  };
  for (const [name, xml] of Object.entries(cases)) {
    it(name, () => expect(XMLValidator.validate(xml)).toBe(true));
  }
});

describe("redact (logger & audit)", () => {
  it("menghapus field sensitif dan menyamarkan nomor di teks", () => {
    expect(
      redact({ adminToken: "abc", nested: { supervisorPhone: "+62812", note: "hubungi +6281234567890" }, apiKey: "k", ok: 1 }),
    ).toEqual({ adminToken: "[redacted]", nested: { supervisorPhone: "[redacted]", note: "hubungi +62812****890" }, apiKey: "[redacted]", ok: 1 });
  });
});
