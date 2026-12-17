import { describe, expect, it } from "vitest";
import { initialState, MAX_RELAY_ERRORS, MAX_TURNS, next, type Action, type DialogContext, type DialogState } from "../../src/domain/dialog";
import { estimateSpeechMs } from "../../src/domain/scripts";
import type { Label } from "../../src/domain/types";

const ctx: DialogContext = {
  supervisorName: "Pak Andi",
  remainingMinutes: 42,
  watchEndLabel: "15.00",
  nowLabel: "14.18",
  nextCheckLabel: "14.30",
};

const said = (actions: Action[]) => actions.filter((a) => a.type === "say").map((a) => (a as { text: string }).text);
const ended = (actions: Action[]) => actions.find((a) => a.type === "end") as Extract<Action, { type: "end" }> | undefined;
const cls = (label: Label, extra: { topic?: "REMAINING" | "SUPERVISOR" | "OTHER"; forceDtmf?: boolean } = {}) =>
  ({ type: "classified", result: { label, forceDtmf: false, ...extra } }) as const;

function run(state: DialogState, ...inputs: Parameters<typeof next>[1][]) {
  let s = state;
  let actions: Action[] = [];
  for (const i of inputs) ({ state: s, actions } = next(s, i, ctx));
  return { s, actions };
}

describe("alur aman", () => {
  it("routine: SAFE → YES → selesai SAFE via suara", () => {
    const { s, actions } = run(initialState("ROUTINE"), cls("SAFE"), cls("YES"));
    expect(s.done).toBe(true);
    expect(ended(actions)).toEqual({ type: "end", outcome: "SAFE", answeredVia: "SPEECH" });
    expect(said(actions)[0]).toContain("tercatat aman jam 14.18");
    expect(said(actions)[0]).toContain("14.30");
  });

  it("routine via DTMF 1, 1", () => {
    const { actions } = run(initialState("ROUTINE"), { type: "dtmf", digit: "1" }, { type: "dtmf", digit: "1" });
    expect(ended(actions)?.outcome).toBe("SAFE");
    expect(ended(actions)?.answeredVia).toBe("DTMF");
  });

  it("final menambah pertanyaan sweep sebelum selesai", () => {
    const a = run(initialState("FINAL"), cls("SAFE"), cls("YES"));
    expect(a.s.step).toBe("Q_FINAL_SWEEP");
    expect(ended(a.actions)).toBeUndefined();
    const b = run(a.s, cls("YES"));
    expect(ended(b.actions)?.outcome).toBe("SAFE");
    expect(said(b.actions)[0]).toContain("pengawasan selesai");
  });

  it("start hanya memasang timer (sapaan diputar lewat welcomeGreeting)", () => {
    const { actions } = next(initialState("ROUTINE"), { type: "start", greetingText: "x".repeat(140) }, ctx);
    expect(actions).toEqual([{ type: "expectInput", timeoutMs: 10_000 + 7000 }]);
  });
});

describe("bahaya", () => {
  it("HAZARD di Q_CONDITION → handoff, tidak bisa disela", () => {
    const { actions } = run(initialState("ROUTINE"), cls("HAZARD"));
    expect(ended(actions)?.outcome).toBe("HAZARD");
    const say = actions.find((a) => a.type === "say") as Extract<Action, { type: "say" }>;
    expect(say.interruptible).toBe(false);
    expect(say.text).toContain("Pak Andi");
  });

  it("DTMF 2 di Q_CONDITION = ada masalah → HAZARD", () => {
    expect(ended(run(initialState("ROUTINE"), { type: "dtmf", digit: "2" }).actions)?.outcome).toBe("HAZARD");
  });

  it("DTMF 9 dari state mana pun → HAZARD", () => {
    const atPresence = run(initialState("FINAL"), cls("SAFE")).s;
    const atSweep = run(initialState("FINAL"), cls("SAFE"), cls("YES")).s;
    for (const s of [initialState("ROUTINE"), atPresence, atSweep]) {
      expect(ended(next(s, { type: "dtmf", digit: "9" }, ctx).actions)?.outcome).toBe("HAZARD");
    }
  });

  it("HAZARD di Q_PRESENCE tetap HAZARD", () => {
    expect(ended(run(initialState("ROUTINE"), cls("SAFE"), cls("HAZARD")).actions)?.outcome).toBe("HAZARD");
  });

  it("HAZARD tetap diproses di mode DTMF_ONLY", () => {
    const s = run(initialState("ROUTINE"), cls("UNCLEAR"), cls("UNCLEAR")).s;
    expect(s.dtmfOnly).toBe(true);
    expect(ended(next(s, cls("HAZARD"), ctx).actions)?.outcome).toBe("HAZARD");
  });
});

describe("tidak sesuai", () => {
  it("NO di Q_PRESENCE → NONCOMPLIANT", () => {
    expect(ended(run(initialState("ROUTINE"), cls("SAFE"), cls("NO")).actions)?.outcome).toBe("NONCOMPLIANT");
  });
  it("DTMF 2 di Q_FINAL_SWEEP → NONCOMPLIANT", () => {
    const s = run(initialState("FINAL"), cls("SAFE"), cls("YES")).s;
    expect(ended(next(s, { type: "dtmf", digit: "2" }, ctx).actions)?.outcome).toBe("NONCOMPLIANT");
  });
});

describe("tidak jelas, diam, pertanyaan", () => {
  it("UNCLEAR 1x → ulangi, 2x → DTMF_ONLY", () => {
    const a = run(initialState("ROUTINE"), cls("UNCLEAR"));
    expect(a.s.dtmfOnly).toBe(false);
    expect(said(a.actions)[0]).toContain("Maaf, kurang jelas");
    const b = run(a.s, cls("UNCLEAR"));
    expect(b.s.dtmfOnly).toBe(true);
    expect(said(b.actions)[0]).toContain("Tekan 9");
  });

  it("forceDtmf (LLM gagal) langsung ke DTMF_ONLY", () => {
    expect(run(initialState("ROUTINE"), cls("UNCLEAR", { forceDtmf: true })).s.dtmfOnly).toBe(true);
  });

  it("di DTMF_ONLY ucapan SAFE tidak diterima, tombol 1 diterima", () => {
    const s = run(initialState("ROUTINE"), cls("UNCLEAR", { forceDtmf: true })).s;
    const a = next(s, cls("SAFE"), ctx);
    expect(a.state.step).toBe("Q_CONDITION");
    const b = next(a.state, { type: "dtmf", digit: "1" }, ctx);
    expect(b.state.step).toBe("Q_PRESENCE");
  });

  it("diam 1x → ulangi dengan petunjuk tombol, 2x → NO_RESPONSE", () => {
    const a = run(initialState("ROUTINE"), { type: "silence" });
    expect(said(a.actions)[0]).toContain("Tekan 1");
    expect(ended(run(a.s, { type: "silence" }).actions)?.outcome).toBe("NO_RESPONSE");
  });

  it("input watcher mereset hitungan diam", () => {
    const s = run(initialState("ROUTINE"), { type: "silence" }, { type: "dtmf", digit: "0" }, { type: "silence" }).s;
    expect(s.done).toBe(false);
  });

  it("diam setelah pindah step dihitung ulang", () => {
    const s = run(initialState("ROUTINE"), { type: "silence" }, cls("SAFE"), { type: "silence" }).s;
    expect(s.done).toBe(false);
    expect(s.step).toBe("Q_PRESENCE");
  });

  it("pertanyaan sisa waktu dijawab dari konteks lalu pertanyaan diulang", () => {
    const { s, actions } = run(initialState("ROUTINE"), cls("QUESTION", { topic: "REMAINING" }));
    expect(said(actions)[0]).toContain("42 menit");
    expect(said(actions)[0]).toContain("asap");
    expect(s.step).toBe("Q_CONDITION");
    expect(s.unclear).toBe(0);
  });

  it("pertanyaan supervisor", () => {
    expect(said(run(initialState("ROUTINE"), cls("QUESTION", { topic: "SUPERVISOR" })).actions)[0]).toContain("Pak Andi");
  });

  it(`batas ${MAX_TURNS} giliran → NO_RESPONSE`, () => {
    const inputs = Array.from({ length: MAX_TURNS + 1 }, () => cls("QUESTION", { topic: "OTHER" }));
    expect(ended(run(initialState("ROUTINE"), ...inputs).actions)?.outcome).toBe("NO_RESPONSE");
  });

  it("tombol 0 dan tombol tak dikenal mengulang pertanyaan tanpa pindah step", () => {
    for (const digit of ["0", "5", "#"]) {
      const { s, actions } = run(initialState("ROUTINE"), { type: "dtmf", digit });
      expect(s.step).toBe("Q_CONDITION");
      expect(said(actions)[0]).toContain("asap");
    }
  });

  it("resume (reconnect) mengulang pertanyaan aktif", () => {
    const s = run(initialState("ROUTINE"), cls("SAFE")).s;
    const { actions } = next(s, { type: "resume" }, ctx);
    expect(said(actions)[0]).toContain("terputus");
    expect(said(actions)[0]).toContain("APAR");
  });

  it("Q_FINAL_SWEEP: jawaban tidak jelas = NONCOMPLIANT (§7.2)", () => {
    const s = run(initialState("FINAL"), cls("SAFE"), cls("YES")).s;
    expect(s.step).toBe("Q_FINAL_SWEEP");
    expect(ended(next(s, cls("UNCLEAR"), ctx).actions)?.outcome).toBe("NONCOMPLIANT");
    expect(ended(next(s, cls("NO"), ctx).actions)?.outcome).toBe("NONCOMPLIANT");
  });

  it(`error ConversationRelay ${MAX_RELAY_ERRORS}x → end ERROR`, () => {
    let s = initialState("ROUTINE");
    for (let i = 1; i < MAX_RELAY_ERRORS; i++) {
      const t = next(s, { type: "relayError" }, ctx);
      expect(t.actions).toEqual([]);
      s = t.state;
    }
    expect(ended(next(s, { type: "relayError" }, ctx).actions)?.outcome).toBe("ERROR");
  });

  it("kalimat handoff bahaya cukup pendek supaya supervisor berdering ≤ 10 detik (US-04)", () => {
    const longName = { ...ctx, supervisorName: "Pak Andi Wijaya Kusumanegara" };
    const say = next(initialState("ROUTINE"), cls("HAZARD"), longName).actions.find((a) => a.type === "say") as { text: string };
    expect(estimateSpeechMs(say.text)).toBeLessThanOrEqual(7000);
  });

  it("state selesai mengabaikan input lanjutan", () => {
    const s = run(initialState("ROUTINE"), cls("HAZARD")).s;
    expect(next(s, { type: "dtmf", digit: "1" }, ctx).actions).toEqual([]);
  });
});
