/**
 * Tes regresi untuk bug yang ditemukan saat code review (18 Des 2026). Setiap describe = satu bug.
 */
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  BASE,
  answerCheck,
  api,
  connectAction,
  createDemoPermit,
  escIdOf,
  permitDetail,
  popOneCall,
  popSimCalls,
  runNext,
  scheduler,
  session,
  triggerNextCheck,
  twilioPost,
} from "./helpers";
import { computeTwilioSignature } from "../../src/integrations/twilio";
import { runDurableObjectAlarm } from "cloudflare:test";

const WATCHER = "+6281200000001";
const SUPERVISOR = "+6281200000002";

async function noAnswerTwice(permitId: string) {
  await triggerNextCheck(permitId);
  const c1 = await popOneCall(WATCHER);
  await twilioPost(c1.status_callback, { CallSid: c1.sid, CallStatus: "no-answer" });
  await runNext(permitId, "CHECK");
  const c2 = await popOneCall(WATCHER);
  await twilioPost(c2.status_callback, { CallSid: c2.sid, CallStatus: "no-answer" });
  return popOneCall(SUPERVISOR);
}

describe("BUG-1: status callback eskalasi ganda menjadwalkan retry ganda", () => {
  it("callback final yang dikirim ulang hanya diproses sekali", async () => {
    const p = await createDemoPermit();
    const a1 = await noAnswerTwice(p.id);
    const cb = { CallSid: a1.sid, CallStatus: "no-answer" };
    await twilioPost(a1.status_callback, cb);
    await twilioPost(a1.status_callback, cb); // Twilio retry webhook
    await twilioPost(a1.status_callback, cb);
    const retries = (await scheduler(p.id).listTasks()).filter((t) => t.type === "ESC_RETRY");
    expect(retries).toHaveLength(1);
  });

  it("callback basi dari percobaan pertama tidak mengakhiri percobaan kedua", async () => {
    const p = await createDemoPermit();
    const a1 = await noAnswerTwice(p.id);
    await twilioPost(a1.status_callback, { CallSid: a1.sid, CallStatus: "no-answer" });
    await runNext(p.id, "ESC_RETRY");
    const a2 = await popOneCall(SUPERVISOR);
    await twilioPost(a1.status_callback, { CallSid: a1.sid, CallStatus: "completed" }); // basi
    let esc = (await permitDetail(p.id)).escalations[0]!;
    expect(esc).toMatchObject({ ack_status: "PENDING", attempt: 2 });
    // Supervisor masih bisa konfirmasi di panggilan kedua.
    await twilioPost(`${BASE}/twilio/escalation/gather?escId=${escIdOf(a2)}`, { Digits: "1" });
    esc = (await permitDetail(p.id)).escalations[0]!;
    expect(esc.ack_status).toBe("ACKED");
  });
});

describe("BUG-2: watcher menutup telepon sebelum <Dial> → supervisor tidak pernah dihubungi", () => {
  it("status 'completed' pada check bahaya tanpa bridge → alert ke supervisor", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const call = await popOneCall(WATCHER);
    const { relay } = await answerCheck(call);
    const end = await relay.say("ada asap dari balik dinding");
    expect(JSON.parse(end.handoffData).reason).toBe("HAZARD");
    // Watcher menutup telepon: Twilio tidak memanggil connect-action, langsung status completed.
    await twilioPost(call.status_callback, { CallSid: call.sid, CallStatus: "completed" });
    const d = await permitDetail(p.id);
    expect(d.escalations.map((e) => `${e.mode}:${e.ack_status}`)).toEqual(["LIVE_BRIDGE:FAILED", "ALERT_CALL:PENDING"]);
    const alert = await popOneCall(SUPERVISOR);
    expect((await twilioPost(alert.url, { CallSid: alert.sid })).text).toContain("tanda bahaya");
  });

  it("kalau dial-action BRIDGED datang setelah callback completed, status akhir tetap BRIDGED", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const call = await popOneCall(WATCHER);
    const { relay, checkId } = await answerCheck(call);
    const end = await relay.say("ada asap");
    const { escId } = JSON.parse(end.handoffData);
    await connectAction(checkId, end.handoffData);
    await twilioPost(call.status_callback, { CallSid: call.sid, CallStatus: "completed" });
    await twilioPost(`${BASE}/twilio/dial-action?escId=${escId}`, { DialCallStatus: "completed" });
    const d = await permitDetail(p.id);
    expect(d.escalations.find((e) => e.mode === "LIVE_BRIDGE")!.ack_status).toBe("BRIDGED");
    await popSimCalls();
  });
});

describe("BUG-3: handoff bahaya tanpa escId tidak menyambungkan supervisor", () => {
  it("connect-action dengan reason HAZARD tanpa escId tetap membalas <Dial>", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const call = await popOneCall(WATCHER);
    const checkId = new URL(call.url).searchParams.get("checkId")!;
    await twilioPost(call.url, { CallSid: call.sid });
    // Simulasi finalize gagal di CallSession: handoff tanpa escId, check masih CALLING.
    const r = await connectAction(checkId, JSON.stringify({ reason: "HAZARD", checkId, say: "Baik." }));
    expect(r.text).toContain(`<Number>${SUPERVISOR}</Number>`);
    const d = await permitDetail(p.id);
    expect(d.checks[0]!.status).toBe("HAZARD");
    expect(d.escalations[0]).toMatchObject({ reason: "HAZARD", mode: "LIVE_BRIDGE" });
  });

  it("escId milik check lain diabaikan", async () => {
    const p1 = await createDemoPermit();
    await triggerNextCheck(p1.id);
    const { relay } = await answerCheck(await popOneCall(WATCHER));
    const foreignEsc = JSON.parse((await relay.say("ada asap")).handoffData).escId;

    const p2 = await createDemoPermit({ supervisorPhone: "+6281200000003" });
    await triggerNextCheck(p2.id);
    const call2 = await popOneCall(WATCHER);
    const checkId2 = new URL(call2.url).searchParams.get("checkId")!;
    await twilioPost(call2.url, {});
    const r = await connectAction(checkId2, JSON.stringify({ reason: "HAZARD", checkId: checkId2, escId: foreignEsc, say: "x" }));
    expect(r.text).toContain("<Number>+6281200000003</Number>"); // supervisor permit 2, bukan permit 1
  });
});

describe("BUG-4: Twilio meminta TwiML sebelum CallSid tersimpan (check masih PENDING)", () => {
  it("voice/check untuk check PENDING tetap membalas ConversationRelay", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const call = await popOneCall(WATCHER);
    const checkId = new URL(call.url).searchParams.get("checkId")!;
    await env.DB.prepare("UPDATE checks SET status = 'PENDING' WHERE id = ?").bind(checkId).run();
    const r = await twilioPost(call.url, { CallSid: call.sid });
    expect(r.text).toContain("<ConversationRelay");
  });
});

describe("BUG-5: reconnect WebSocket — timer diam memakai socket basi", () => {
  it("setelah reconnect, reprompt diam dikirim ke socket baru", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const call = await popOneCall(WATCHER);
    const first = await answerCheck(call);
    await first.relay.press("0");

    // Twilio menyambung ulang ke URL yang sama.
    const wsUrl = /<ConversationRelay url="([^"]+)"/.exec(first.twiml)![1]!.replace(/&amp;/g, "&");
    const res = await SELF.fetch(wsUrl.replace(/^wss:/, "https:"), {
      headers: { Upgrade: "websocket", "X-Twilio-Signature": await computeTwilioSignature(env.TWILIO_AUTH_TOKEN, wsUrl) },
    });
    expect(res.status).toBe(101);
    const ws2 = res.webSocket!;
    ws2.accept();
    const { Relay } = await import("./helpers");
    const relay2 = new Relay(ws2);
    relay2.send({ type: "setup", callSid: call.sid, customParameters: { checkId: first.checkId }, connectionType: "reconnect" });
    expect((await relay2.next()).token).toContain("terputus");

    // Socket lama baru tertutup SETELAH reconnect (penutupan terlambat). Sebelum fix, webSocketClose
    // socket lama menghapus timer diam milik sesi baru → watcher diam tidak pernah ditindaklanjuti.
    try {
      first.relay.ws.close(1001, "late close");
    } catch {
      /* server (kode baru) mungkin sudah menutupnya */
    }
    await new Promise((r) => setTimeout(r, 100));

    expect(await runDurableObjectAlarm(session(first.checkId))).toBe(true);
    expect((await relay2.next()).token).toContain("Tekan 1");
    const end = await relay2.press("1");
    expect(end.token ?? "").toContain("APAR");
  });
});

describe("BUG-6: permit dengan jam selesai kerja di masa lalu menembakkan semua check lewat sekaligus", () => {
  it("check routine yang lewat diganti satu check segera", async () => {
    const MIN = 60_000;
    const p = await createDemoPermit({ workEndAt: Date.now() - 7 * MIN, watchMinutes: 10, intervalMinutes: 2 });
    const tasks = (await scheduler(p.id).listTasks()).filter((t) => t.type === "CHECK");
    // Jadwal penuh: 2',4',6',8' routine + 10' final. 2',4',6' sudah lewat → hanya #3 sekarang, #4, final #5.
    expect(tasks.map((t) => (t.type === "CHECK" ? `${t.seq}:${t.kind}` : ""))).toEqual(["3:ROUTINE", "4:ROUTINE", "5:FINAL"]);
    expect(tasks[0]!.at).toBeLessThanOrEqual(Date.now());
    const ev = (await api(`/api/permits/${p.id}/events`)).json.data[0];
    expect(JSON.parse(ev.payload).skippedPast).toBe(2);
    // Isolasi: check "segera" milik permit ini memicu alarm sendiri dan mengantre panggilan ke nomor
    // watcher yang sama dengan tes lain. Batalkan dan kosongkan antrean.
    await api(`/api/permits/${p.id}/cancel`, { method: "POST" });
    await popSimCalls();
  });
});

describe("BUG-7: cancel saat alarm berjalan menghidupkan kembali jadwal", () => {
  it("addTask setelah cancel diabaikan", async () => {
    const p = await createDemoPermit();
    await api(`/api/permits/${p.id}/cancel`, { method: "POST" });
    await scheduler(p.id).addTask({ type: "CHECK", seq: 9, kind: "ROUTINE", attempt: 2, at: Date.now() + 60_000 });
    expect(await scheduler(p.id).listTasks()).toEqual([]);
  });
});


describe("BUG-9: bahaya hilang kalau watcher menutup telepon sebelum klasifikasi selesai", () => {
  it("callback completed tiba duluan, lalu ucapan 'kebakaran' diproses → supervisor tetap dapat alert", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const call = await popOneCall(WATCHER);
    const { relay } = await answerCheck(call);
    await relay.press("0");
    await twilioPost(call.status_callback, { CallSid: call.sid, CallStatus: "completed" });
    expect((await permitDetail(p.id)).checks[0]!.status).toBe("NO_RESPONSE");
    const end = await relay.say("kebakaran!");
    expect(JSON.parse(end.handoffData).reason).toBe("HAZARD");
    const d = await permitDetail(p.id);
    expect(d.checks[0]!.status).toBe("HAZARD");
    expect(d.escalations.map((e) => `${e.reason}/${e.mode}`)).toContain("HAZARD/ALERT_CALL");
    const calls = await popSimCalls();
    expect(calls.some((c) => c.to_number === SUPERVISOR)).toBe(true);
  });
});

describe("BUG-10: check FINAL yang SKIPPED tidak dijadwalkan ulang → permit tidak pernah tertutup", () => {
  it("final bertabrakan dengan retry yang masih berjalan → final baru dijadwalkan", async () => {
    const p = await createDemoPermit({ watchMinutes: 4, intervalMinutes: 2 }); // #1 routine, #2 final
    await triggerNextCheck(p.id); // #1 masih CALLING (belum dijawab)
    await popSimCalls();
    await runNext(p.id, "CHECK"); // #2 final jalan saat #1 masih live → SKIPPED
    const d = await permitDetail(p.id);
    expect(d.checks.map((c) => `${c.seq}:${c.status}`)).toEqual(["1:CALLING", "2:SKIPPED"]);
    const finals = (await scheduler(p.id).listTasks()).filter((t) => t.type === "CHECK" && t.kind === "FINAL");
    expect(finals).toHaveLength(1);
  });
});

describe("BUG-11: pesan error ConversationRelay mematikan timer diam", () => {
  it("setelah 1 error, watcher yang diam tetap ditindaklanjuti", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const { relay, checkId } = await answerCheck(await popOneCall(WATCHER));
    await relay.press("0");
    relay.send({ type: "error", description: "64111 TTS provider error" });
    await new Promise((r) => setTimeout(r, 50));
    expect(await runDurableObjectAlarm(session(checkId))).toBe(true);
    expect((await relay.next()).token).toContain("Tekan 1");
  });
});

describe("BUG-12: check yang macet IN_PROGRESS (callback completed hilang) memblokir semua check berikutnya", () => {
  it("check live yang sudah basi (> 5 menit) ditutup FAILED dan check baru tetap menelepon", async () => {
    const p = await createDemoPermit();
    await triggerNextCheck(p.id);
    const call = await popOneCall(WATCHER);
    const checkId = new URL(call.url).searchParams.get("checkId")!;
    await env.DB.prepare("UPDATE checks SET status = 'IN_PROGRESS', scheduled_at = ?, started_at = ? WHERE id = ?")
      .bind(Date.now() - 10 * 60_000, Date.now() - 10 * 60_000, checkId)
      .run();
    await triggerNextCheck(p.id);
    const d = await permitDetail(p.id);
    expect(d.checks.map((c) => `${c.seq}:${c.status}`)).toEqual(["1:FAILED", "2:CALLING"]);
    await popSimCalls();
  });
});

describe("BUG-13: endpoint di luar spec", () => {
  it("/api/permits/:id/tasks untuk permit tidak dikenal → 404 (tidak membuat DO)", async () => {
    expect((await api("/api/permits/pmt_tidak_ada/tasks")).status).toBe(404);
  });
  it("/health hanya {ok, version} (§10.4)", async () => {
    const body = await (await SELF.fetch(`${BASE}/health`)).json();
    expect(Object.keys(body as object).sort()).toEqual(["ok", "version"]);
  });
});
