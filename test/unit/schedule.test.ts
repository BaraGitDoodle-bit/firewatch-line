import { describe, expect, it } from "vitest";
import { computeSchedule, nextCheckAfter, remainingMinutes, validateSchedule } from "../../src/domain/schedule";

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 17, 7, 0); // 14.00 WIB

describe("computeSchedule", () => {
  it("produksi: 60 menit / interval 15 → 3 routine + final", () => {
    const s = computeSchedule({ workEndAt: T0, watchMinutes: 60, intervalMinutes: 15 });
    expect(s.map((c) => [c.seq, c.kind, (c.at - T0) / MIN])).toEqual([
      [1, "ROUTINE", 15],
      [2, "ROUTINE", 30],
      [3, "ROUTINE", 45],
      [4, "FINAL", 60],
    ]);
  });

  it("demo: 6 menit / interval 2 → 2', 4', final 6'", () => {
    const s = computeSchedule({ workEndAt: T0, watchMinutes: 6, intervalMinutes: 2 });
    expect(s.map((c) => [c.kind, (c.at - T0) / MIN])).toEqual([
      ["ROUTINE", 2],
      ["ROUTINE", 4],
      ["FINAL", 6],
    ]);
  });

  it("durasi tidak habis dibagi interval: final tetap di akhir masa pengawasan", () => {
    const s = computeSchedule({ workEndAt: T0, watchMinutes: 40, intervalMinutes: 15 });
    expect(s.map((c) => (c.at - T0) / MIN)).toEqual([15, 30, 40]);
    expect(s.at(-1)!.kind).toBe("FINAL");
  });

  it("interval = durasi → hanya check final", () => {
    const s = computeSchedule({ workEndAt: T0, watchMinutes: 30, intervalMinutes: 30 });
    expect(s).toEqual([{ seq: 1, kind: "FINAL", at: T0 + 30 * MIN }]);
  });

  it("jadwal berpatokan ke jam tetap (deterministik)", () => {
    const a = computeSchedule({ workEndAt: T0, watchMinutes: 60, intervalMinutes: 15 });
    const b = computeSchedule({ workEndAt: T0, watchMinutes: 60, intervalMinutes: 15 });
    expect(a).toEqual(b);
  });
});

describe("validateSchedule", () => {
  it("produksi menolak interval < 10 dan durasi < 30", () => {
    expect(validateSchedule({ workEndAt: T0, watchMinutes: 20, intervalMinutes: 5 }, { demoMode: false })).toHaveLength(2);
  });
  it("produksi menerima 60/15", () => {
    expect(validateSchedule({ workEndAt: T0, watchMinutes: 60, intervalMinutes: 15 }, { demoMode: false })).toEqual([]);
  });
  it("demo menerima 6/2 tapi menolak interval > durasi", () => {
    expect(validateSchedule({ workEndAt: T0, watchMinutes: 6, intervalMinutes: 2 }, { demoMode: true })).toEqual([]);
    expect(validateSchedule({ workEndAt: T0, watchMinutes: 3, intervalMinutes: 5 }, { demoMode: true })).not.toEqual([]);
  });
  it("menolak bukan bilangan bulat", () => {
    expect(validateSchedule({ workEndAt: T0, watchMinutes: Number.NaN, intervalMinutes: 2 }, { demoMode: true })).not.toEqual([]);
  });
});

describe("helper waktu", () => {
  it("remainingMinutes dibulatkan ke atas dan tidak negatif", () => {
    const s = { workEndAt: T0, watchMinutes: 60, intervalMinutes: 15 };
    expect(remainingMinutes(s, T0 + 30 * MIN + 1)).toBe(30);
    expect(remainingMinutes(s, T0 + 90 * MIN)).toBe(0);
  });
  it("nextCheckAfter", () => {
    const s = computeSchedule({ workEndAt: T0, watchMinutes: 60, intervalMinutes: 15 });
    expect(nextCheckAfter(s, T0 + 16 * MIN)?.seq).toBe(2);
    expect(nextCheckAfter(s, T0 + 61 * MIN)).toBeUndefined();
  });
});
