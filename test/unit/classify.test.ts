import { describe, expect, it, vi } from "vitest";
import { classifyRules, classifyUtterance, normalize } from "../../src/domain/classify";

describe("normalize", () => {
  it("lowercase, buang tanda baca, gabungkan hasil STT terpecah", () => {
    expect(normalize("A man, Pak!").tokens).toEqual(["aman", "pak"]);
    expect(normalize("berapa lama?").question).toBe(true);
  });
});

describe("aturan darurat", () => {
  it("kata darurat tanpa negasi = HAZARD emergency", () => {
    const r = classifyRules("tolong ada kebakaran", "Q_CONDITION");
    expect(r).toMatchObject({ label: "HAZARD", emergency: true });
  });
  it("kata darurat dinegasikan bukan emergency", () => {
    expect(classifyRules("tidak ada kebakaran, aman", "Q_CONDITION")).toMatchObject({ label: "SAFE", emergency: false });
  });
  it("darurat berlaku di semua step", () => {
    expect(classifyRules("apinya membesar", "Q_FINAL_SWEEP").label).toBe("HAZARD");
  });
});

describe("negasi", () => {
  it("negasi menjangkau daftar kata bahaya", () => {
    expect(classifyRules("nggak ada asap, bara, atau api", "Q_CONDITION").label).toBe("SAFE");
  });
  it("'tapi' memutus negasi", () => {
    expect(classifyRules("nggak ada asap tapi ada bara", "Q_CONDITION").label).toBe("HAZARD");
  });
  it("'nggak tau' bukan jawaban tidak", () => {
    expect(classifyRules("nggak tau", "Q_CONDITION").label).toBe("UNCLEAR");
    expect(classifyRules("nggak tau", "Q_PRESENCE").label).toBe("UNCLEAR");
  });
  it("NEG yang dipakai untuk kata bahaya tidak dihitung sebagai 'tidak' di Q_PRESENCE", () => {
    expect(classifyRules("masih di sini, nggak ada api", "Q_PRESENCE").label).toBe("YES");
  });
});

describe("classifyUtterance + LLM", () => {
  it("tidak memanggil LLM kalau aturan sudah yakin", async () => {
    const llm = vi.fn();
    const r = await classifyUtterance("aman", "Q_CONDITION", { llm });
    expect(r).toMatchObject({ label: "SAFE", source: "rules" });
    expect(llm).not.toHaveBeenCalled();
  });

  it("memakai LLM kalau aturan UNCLEAR", async () => {
    const r = await classifyUtterance("semuanya terkendali komandan", "Q_CONDITION", { llm: async () => ({ label: "SAFE" }) });
    expect(r).toMatchObject({ source: "rules" }); // 'terkendali' ada di kosakata aman
    const r2 = await classifyUtterance("hmm gimana ya", "Q_CONDITION", { llm: async () => ({ label: "HAZARD" }) });
    expect(r2).toMatchObject({ label: "HAZARD", source: "llm" });
  });

  it("LLM tidak boleh mengubah penanda ragu jadi aman", async () => {
    const r = await classifyUtterance("kayaknya aman", "Q_CONDITION", { llm: async () => ({ label: "SAFE" }) });
    expect(r.label).toBe("UNCLEAR");
  });

  it("LLM null / error → paksa DTMF", async () => {
    const r1 = await classifyUtterance("hmm", "Q_CONDITION", { llm: async () => null });
    expect(r1).toMatchObject({ label: "UNCLEAR", forceDtmf: true, source: "llm_fallback" });
    const r2 = await classifyUtterance("hmm", "Q_CONDITION", {
      llm: async () => {
        throw new Error("boom");
      },
    });
    expect(r2.forceDtmf).toBe(true);
  });

  it("label LLM yang tidak valid untuk step jadi UNCLEAR; SAFE di Q_PRESENCE jadi YES", async () => {
    expect((await classifyUtterance("hmm", "Q_CONDITION", { llm: async () => ({ label: "YES" }) })).label).toBe("UNCLEAR");
    expect((await classifyUtterance("hmm", "Q_PRESENCE", { llm: async () => ({ label: "SAFE" }) })).label).toBe("YES");
  });

  it("mode DTMF_ONLY tidak memanggil LLM", async () => {
    const llm = vi.fn();
    await classifyUtterance("hmm", "Q_CONDITION", { llm, dtmfOnly: true });
    expect(llm).not.toHaveBeenCalled();
  });
});
