/**
 * Definition of Done PRD §8.1, dijalankan end-to-end dengan Twilio tersimulasi:
 *  1. permit demo 6 menit / interval 2
 *  2. check #1 "aman, nggak ada asap" → AMAN
 *  3. check #2 tidak diangkat → retry → supervisor ditelepon, tekan 1 → ESKALASI TERKONFIRMASI
 *  4. check #3 "ada asap dari balik dinding" → disambungkan ke supervisor (≤ 10 detik di log)
 *  5. check final dijawab tombol 1 → permit CLOSED
 *  6. laporan menampilkan seluruh timeline
 */
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  BASE,
  api,
  answerCheck,
  connectAction,
  createDemoPermit,
  env,
  escIdOf,
  permitDetail,
  popOneCall,
  runNext,
  triggerNextCheck,
  twilioPost,
} from "./helpers";

const WATCHER = "+6281200000001";
const SUPERVISOR = "+6281200000002";

async function loginCookie(): Promise<string> {
  const res = await SELF.fetch(`${BASE}/login`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: env.ADMIN_TOKEN }),
  });
  expect(res.status).toBe(302);
  return res.headers.get("Set-Cookie")!.split(";")[0]!;
}

describe("Definition of Done (PRD §8.1)", () => {
  it("siklus penuh: aman → tak respons + ack → bahaya + bridge → final aman → CLOSED → laporan", async () => {
    const p = await createDemoPermit({ location: "Pump House B Lt.2", watchMinutes: 6, intervalMinutes: 2 });

    // 2. Check #1 aman lewat suara.
    await triggerNextCheck(p.id);
    {
      const { relay, checkId } = await answerCheck(await popOneCall(WATCHER));
      await relay.say("aman, nggak ada asap");
      const end = await relay.say("iya masih di sini");
      expect(JSON.parse(end.handoffData).reason).toBe("SAFE");
      await connectAction(checkId, end.handoffData);
    }

    // 3. Check #2 tidak diangkat 2x → alert → supervisor tekan 1.
    await triggerNextCheck(p.id);
    const c2 = await popOneCall(WATCHER);
    await twilioPost(c2.status_callback, { CallSid: c2.sid, CallStatus: "no-answer" });
    await runNext(p.id, "CHECK");
    const c2b = await popOneCall(WATCHER);
    await twilioPost(c2b.status_callback, { CallSid: c2b.sid, CallStatus: "no-answer" });
    const alert = await popOneCall(SUPERVISOR);
    const alertTwiml = (await twilioPost(alert.url, { CallSid: alert.sid })).text;
    expect(alertTwiml).toContain("Budi tidak merespons pengecekan ke-2 di Pump House B Lt.2");
    expect(alertTwiml).toMatch(/Pengecekan aman terakhir jam \d\d\.\d\d/); // US-07
    await twilioPost(`${BASE}/twilio/escalation/gather?escId=${escIdOf(alert)}`, { Digits: "1" });
    await twilioPost(alert.status_callback, { CallSid: alert.sid, CallStatus: "completed" });

    // 4. Check #3 (final terjadwal) bahaya → bridge ke supervisor.
    await triggerNextCheck(p.id);
    {
      const { relay, checkId } = await answerCheck(await popOneCall(WATCHER));
      const end = await relay.say("ada asap dari balik dinding");
      const h = JSON.parse(end.handoffData);
      expect(h.reason).toBe("HAZARD");
      const ca = await connectAction(checkId, end.handoffData);
      expect(ca.text).toContain(`<Number>${SUPERVISOR}</Number>`);
      await twilioPost(`${BASE}/twilio/dial-action?escId=${h.escId}`, { DialCallStatus: "completed" });
    }

    // 5. Check final (dijadwalkan ulang karena final sebelumnya bahaya) dijawab tombol 1.
    await triggerNextCheck(p.id);
    {
      const { relay, checkId } = await answerCheck(await popOneCall(WATCHER));
      await relay.press("1");
      expect((await relay.press("1")).token).toContain("lantai bawah");
      const end = await relay.press("1");
      expect(JSON.parse(end.handoffData).reason).toBe("SAFE");
      await connectAction(checkId, end.handoffData);
    }

    const d = await permitDetail(p.id);
    expect(d.permit.status).toBe("CLOSED");
    expect(d.checks.map((c) => `${c.seq}.${c.attempt}:${c.status}`)).toEqual([
      "1.1:SAFE",
      "2.1:FAILED",
      "2.2:FAILED",
      "3.1:HAZARD",
      "4.1:SAFE",
    ]);
    expect(d.escalations.map((e) => `${e.reason}/${e.mode}/${e.ack_status}`)).toEqual([
      "NO_RESPONSE/ALERT_CALL/ACKED",
      "HAZARD/LIVE_BRIDGE/BRIDGED",
    ]);

    // Metrik US-04: HAZARD_DETECTED → ESCALATION_DIAL_STARTED ≤ 10 detik.
    const events = (await api(`/api/permits/${p.id}/events`)).json.data as { type: string; created_at: number; payload: string }[];
    const hz = events.find((e) => e.type === "HAZARD_DETECTED")!;
    const dial = events.find((e) => e.type === "ESCALATION_DIAL_STARTED" && e.payload.includes("LIVE_BRIDGE"))!;
    expect(dial.created_at - hz.created_at).toBeLessThanOrEqual(10_000);
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["PERMIT_CLOSED", "ESCALATION_ACKED", "ESCALATION_BRIDGED", "FINAL_DEFERRED"]));

    // 6. Laporan.
    const cookie = await loginCookie();
    const html = await (await SELF.fetch(`${BASE}/permits/${p.id}/report`, { headers: { Cookie: cookie } })).text();
    for (const s of [
      "Laporan Fire Watch",
      "Selesai",
      "5 panggilan · 2 aman · 1 bahaya",
      "ada asap dari balik dinding",
      "aman, nggak ada asap",
      "tekan 1",
      "Dikonfirmasi",
      "Tersambung",
      "+62812****002",
      "PERMIT_CLOSED",
    ]) {
      expect(html, s).toContain(s);
    }
    expect(html).not.toContain(SUPERVISOR); // nomor lengkap tidak tampil
  });
});
