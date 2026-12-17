/** Regresi BUG-8 (auth): sesi cookie kedaluwarsa di server + CSRF untuk /api via cookie. */
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { sessionValue, SESSION_COOKIE, SESSION_TTL_MS } from "../../src/routes/auth";
import { BASE, api, createDemoPermit, permitDetail } from "./helpers";

describe("BUG-8: sesi cookie tidak pernah kedaluwarsa & CSRF lewat API cookie", () => {
  it("cookie kedaluwarsa / dipalsukan ditolak", async () => {
    const expired = await sessionValue(env, Date.now() - SESSION_TTL_MS - 1000);
    const r1 = await SELF.fetch(`${BASE}/api/permits`, { headers: { Cookie: `${SESSION_COOKIE}=${expired}` } });
    expect(r1.status).toBe(401);
    const valid = await sessionValue(env);
    const forged = `${Number(valid.split(".")[0]) + 1000}.${valid.split(".")[1]}`;
    const r2 = await SELF.fetch(`${BASE}/api/permits`, { headers: { Cookie: `${SESSION_COOKIE}=${forged}` } });
    expect(r2.status).toBe(401);
    const r3 = await SELF.fetch(`${BASE}/api/permits`, { headers: { Cookie: `${SESSION_COOKIE}=${valid}` } });
    expect(r3.status).toBe(200);
  });

  it("POST /api dengan cookie dari origin asing → 403; Bearer tidak terdampak", async () => {
    const p = await createDemoPermit();
    const cookie = `${SESSION_COOKIE}=${await sessionValue(env)}`;
    const evil = await SELF.fetch(`${BASE}/api/permits/${p.id}/cancel`, {
      method: "POST",
      headers: { Cookie: cookie, Origin: "https://evil.example" },
    });
    expect(evil.status).toBe(403);
    const nullOrigin = await SELF.fetch(`${BASE}/api/permits/${p.id}/cancel`, { method: "POST", headers: { Cookie: cookie, Origin: "null" } });
    expect(nullOrigin.status).toBe(403);
    expect((await permitDetail(p.id)).permit.status).toBe("SCHEDULED");
    expect((await api(`/api/permits/${p.id}/cancel`, { method: "POST", headers: { Origin: "https://evil.example" } })).status).toBe(200);
  });
});
