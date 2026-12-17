import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { api, BASE, createDemoPermit, scheduler, twilioPost } from "./helpers";

describe("auth & validasi", () => {
  it("/health tanpa auth", async () => {
    const res = await SELF.fetch(`${BASE}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: "0.1.0" });
  });

  it("API tanpa token → 401, token salah → 401", async () => {
    expect((await SELF.fetch(`${BASE}/api/permits`)).status).toBe(401);
    expect((await SELF.fetch(`${BASE}/api/permits`, { headers: { Authorization: "Bearer nope" } })).status).toBe(401);
  });

  it("UI tanpa login → redirect /login", async () => {
    const res = await SELF.fetch(`${BASE}/`, { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/login");
  });

  it("webhook Twilio tanpa signature valid → 403", async () => {
    const r = await twilioPost(`${BASE}/twilio/status/check?checkId=x`, { CallStatus: "completed" }, { badSignature: true });
    expect(r.status).toBe(403);
  });

  it("WebSocket tanpa signature → 403", async () => {
    const res = await SELF.fetch(`${BASE}/twilio/ws?checkId=x&t=1.a`, { headers: { Upgrade: "websocket" } });
    expect(res.status).toBe(403);
  });

  it("nomor bukan E.164 / di luar prefix / tanpa consent → 400", async () => {
    const bad = await api("/api/permits", {
      method: "POST",
      body: JSON.stringify({
        location: "X", workType: "Las", watcherName: "A", watcherPhone: "0812", supervisorName: "B",
        supervisorPhone: "+15551234567", workEndAt: Date.now(), watchMinutes: 6, intervalMinutes: 2, consent: false,
      }),
    });
    expect(bad.status).toBe(400);
    expect(bad.json.issues.join(" ")).toMatch(/E\.164/);
    expect(bad.json.issues.join(" ")).toMatch(/prefix/);
    expect(bad.json.issues.join(" ")).toMatch(/Persetujuan/);
  });

  it("body bukan JSON valid → 400", async () => {
    expect((await api("/api/permits", { method: "POST", body: "{" })).status).toBe(400);
  });
});

describe("permit CRUD", () => {
  it("create → jadwal terbentuk di scheduler, list & detail menyamarkan nomor", async () => {
    const p = await createDemoPermit();
    const tasks = await scheduler(p.id).listTasks();
    expect(tasks.map((t) => (t.type === "CHECK" ? `${t.seq}:${t.kind}` : t.type))).toEqual(["1:ROUTINE", "2:ROUTINE", "3:FINAL"]);

    const list = await api("/api/permits");
    const item = list.json.data.find((x: any) => x.id === p.id);
    expect(item.watcherPhone).toBe("+62812****001");
    expect(item.status).toBe("SCHEDULED");

    const ev = await api(`/api/permits/${p.id}/events`);
    expect(ev.json.data.map((e: any) => e.type)).toContain("PERMIT_CREATED");
    expect(JSON.stringify(ev.json.data)).not.toContain("6281200000001");
  });

  it("cancel menghapus jadwal; cancel kedua → 409", async () => {
    const p = await createDemoPermit();
    expect((await api(`/api/permits/${p.id}/cancel`, { method: "POST" })).status).toBe(200);
    expect(await scheduler(p.id).listTasks()).toEqual([]);
    expect((await api(`/api/permits/${p.id}/cancel`, { method: "POST" })).status).toBe(409);
  });

  it("events append-only di level database", async () => {
    const p = await createDemoPermit();
    const { env } = await import("cloudflare:test");
    await expect(env.DB.prepare("DELETE FROM events WHERE permit_id = ?").bind(p.id).run()).rejects.toThrow(/append-only/);
    await expect(env.DB.prepare("UPDATE events SET type = 'X' WHERE permit_id = ?").bind(p.id).run()).rejects.toThrow(/append-only/);
  });
});
