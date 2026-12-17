/** Gap dari audit PDF: error konfigurasi Calls API, event signature gagal, rate limit login, 404 JSON, error relay. */
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { SIM_REJECT_NUMBER } from "../../src/integrations/twilio";
import { MAX_LOGIN_FAILURES } from "../../src/routes/ui";
import { BASE, api, answerCheck, createDemoPermit, permitDetail, popOneCall, popSimCalls, scheduler, triggerNextCheck, twilioPost } from "./helpers";

describe("Calls API 4xx (§8.3)", () => {
  it("nomor ditolak Twilio → check FAILED tanpa retry, supervisor dapat alert CALL_FAILED", async () => {
    const p = await createDemoPermit({ watcherPhone: SIM_REJECT_NUMBER });
    await triggerNextCheck(p.id);
    const d = await permitDetail(p.id);
    expect(d.checks.map((c) => `${c.seq}.${c.attempt}:${c.status}`)).toEqual(["1.1:FAILED"]);
    expect(d.escalations[0]).toMatchObject({ reason: "CALL_FAILED", mode: "ALERT_CALL" });
    const tasks = await scheduler(p.id).listTasks();
    expect(tasks.filter((t) => t.type === "CHECK" && t.attempt === 2)).toEqual([]);
    const events = (await api(`/api/permits/${p.id}/events`)).json.data as { type: string; payload: string }[];
    expect(events.some((e) => e.type === "ERROR" && e.payload.includes('"configError":true'))).toBe(true);
    expect(events.some((e) => e.type === "RETRY_SCHEDULED")).toBe(false);
    await popSimCalls();
  });
});

describe("signature gagal → 403 + event ERROR (§11)", () => {
  it("dicatat ke audit log permit terkait", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const call = await popOneCall();
    const r = await twilioPost(call.status_callback, { CallStatus: "completed" }, { badSignature: true });
    expect(r.status).toBe(403);
    const events = (await api(`/api/permits/${p.id}/events`)).json.data as { type: string; payload: string }[];
    expect(events.some((e) => e.type === "ERROR" && e.payload.includes("invalid twilio signature"))).toBe(true);
    // Callback palsu tidak mengubah status check.
    expect((await permitDetail(p.id)).checks[0]!.status).toBe("CALLING");
  });
});

describe("rate limit login (§11)", () => {
  it(`${MAX_LOGIN_FAILURES} kali gagal → percobaan berikutnya 429, bahkan dengan token benar`, async () => {
    const post = (token: string) =>
      SELF.fetch(`${BASE}/login`, {
        method: "POST",
        redirect: "manual",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "CF-Connecting-IP": "203.0.113.9" },
        body: new URLSearchParams({ token }),
      });
    for (let i = 0; i < MAX_LOGIN_FAILURES; i++) expect((await post("salah")).status).toBe(401);
    const { env } = await import("cloudflare:test");
    expect((await post(env.ADMIN_TOKEN)).status).toBe(429);
    // IP lain tidak terdampak.
    const other = await SELF.fetch(`${BASE}/login`, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "CF-Connecting-IP": "203.0.113.10" },
      body: new URLSearchParams({ token: env.ADMIN_TOKEN }),
    });
    expect(other.status).toBe(302);
  });
});

describe("format respons", () => {
  it("route /api yang tidak ada → JSON {ok:false}", async () => {
    const r = await api("/api/nope");
    expect(r.status).toBe(404);
    expect(r.json).toEqual({ ok: false, error: "not_found" });
  });
});

describe("error dari ConversationRelay", () => {
  it("3 pesan error → sesi diakhiri ERROR → check FAILED + retry", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const { relay } = await answerCheck(await popOneCall());
    await relay.press("0");
    relay.send({ type: "error", description: "64111 TTS provider error" });
    relay.send({ type: "error", description: "64111 TTS provider error" });
    relay.send({ type: "error", description: "64111 TTS provider error" });
    const end = await relay.next();
    expect(JSON.parse(end.handoffData).reason).toBe("ERROR");
    const d = await permitDetail(p.id);
    expect(d.checks[0]!.status).toBe("FAILED");
    const tasks = await scheduler(p.id).listTasks();
    expect(tasks.some((t) => t.type === "CHECK" && t.attempt === 2)).toBe(true);
  });
});
