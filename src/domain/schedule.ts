import type { CheckKind } from "./types";

export interface ScheduleInput {
  workEndAt: number;
  watchMinutes: number;
  intervalMinutes: number;
}

export interface ScheduledCheck {
  seq: number;
  kind: CheckKind;
  at: number;
}

export interface ScheduleLimits {
  demoMode: boolean;
}

const MIN = 60_000;

/** Validasi parameter jadwal. Mengembalikan daftar pesan error (kosong = valid). */
export function validateSchedule(input: ScheduleInput, limits: ScheduleLimits): string[] {
  const errors: string[] = [];
  const { watchMinutes: w, intervalMinutes: i } = input;
  if (!Number.isInteger(w) || !Number.isInteger(i)) errors.push("Durasi dan interval harus bilangan bulat menit.");
  if (limits.demoMode) {
    if (i < 1) errors.push("Interval minimal 1 menit (mode demo).");
    if (w < 2) errors.push("Durasi pengawasan minimal 2 menit (mode demo).");
  } else {
    if (i < 10 || i > 30) errors.push("Interval harus 10–30 menit.");
    if (w < 30 || w > 240) errors.push("Durasi pengawasan harus 30–240 menit.");
  }
  if (i > w) errors.push("Interval tidak boleh lebih panjang dari durasi pengawasan.");
  return errors;
}

/**
 * Jadwal check berpatokan ke jam tetap (tidak bergeser mengikuti selesainya call sebelumnya).
 * Routine: workEnd + k*interval selama < watchEnd. Final: tepat di watchEnd.
 */
export function computeSchedule(input: ScheduleInput): ScheduledCheck[] {
  const watchEnd = input.workEndAt + input.watchMinutes * MIN;
  const out: ScheduledCheck[] = [];
  let seq = 1;
  for (let at = input.workEndAt + input.intervalMinutes * MIN; at < watchEnd; at += input.intervalMinutes * MIN) {
    out.push({ seq: seq++, kind: "ROUTINE", at });
  }
  out.push({ seq, kind: "FINAL", at: watchEnd });
  return out;
}

export function watchEndAt(input: ScheduleInput): number {
  return input.workEndAt + input.watchMinutes * MIN;
}

/** Sisa menit pengawasan (dibulatkan ke atas, minimal 0). */
export function remainingMinutes(input: ScheduleInput, now: number): number {
  return Math.max(0, Math.ceil((watchEndAt(input) - now) / MIN));
}

/** Check terjadwal berikutnya setelah `now` (untuk kalimat penutup "pengecekan berikutnya jam ..."). */
export function nextCheckAfter(schedule: ScheduledCheck[], now: number): ScheduledCheck | undefined {
  return schedule.find((c) => c.at > now);
}
