/**
 * Semua kalimat agent. Kalimat keselamatan sengaja berupa template tetap, bukan buatan LLM.
 * Ditulis pendek supaya check rutin selesai < 45 detik.
 */
import type { Step } from "./types";

export interface GreetingParams {
  watcherName: string;
  location: string;
  seq: number;
  kind: "ROUTINE" | "FINAL";
}

export const DTMF_HINT = "Tekan 1 kalau aman, 2 kalau ada masalah.";

export const QUESTIONS: Record<Step, string> = {
  Q_CONDITION: "Apakah ada asap, bara, api, atau bau gosong di area?",
  Q_PRESENCE: "Anda masih di lokasi, dan APAR ada di dekat Anda?",
  Q_FINAL_SWEEP: "Area sekitar, sisi balik dinding, dan lantai bawah sudah dicek semua?",
};

const DTMF_YES_NO = "Tekan 1 untuk ya, 2 untuk tidak.";

export function dtmfHintFor(step: Step): string {
  return step === "Q_CONDITION" ? DTMF_HINT : DTMF_YES_NO;
}

export function greeting(p: GreetingParams): string {
  const label = p.kind === "FINAL" ? "Pengecekan terakhir" : `Pengecekan ke-${p.seq}`;
  return (
    `Halo ${p.watcherName}, ini asisten otomatis FireWatch untuk izin kerja panas di ${p.location}. ` +
    `${label}. ${QUESTIONS.Q_CONDITION} Jawab langsung, atau ${DTMF_HINT.toLowerCase()}`
  );
}

export const S = {
  notClear: (step: Step) => `Maaf, kurang jelas. ${QUESTIONS[step]}`,
  dtmfOnly: (step: Step) =>
    `Suara kurang jelas. ${QUESTIONS[step]} ${dtmfHintFor(step)} Tekan 9 kalau darurat.`,
  repeatWithHint: (step: Step) => `${QUESTIONS[step]} ${dtmfHintFor(step)}`,
  // Sengaja pendek (≤ ~6 detik TTS): diputar sebelum <Dial>, jadi panjangnya langsung menambah
  // waktu sampai supervisor berdering (US-04: ≤ 10 detik). Instruksi lengkap ada di hazardFallback.
  hazardHandoff: (supervisorName: string) =>
    `Baik, saya sambungkan ke supervisor ${shortName(supervisorName)}. Kalau berbahaya, menjauh dan bunyikan alarm.`,
  hazardFallback:
    "Supervisor tidak menjawab. Kalau kondisi membahayakan, menjauh dari api, bunyikan alarm, " +
    "dan ikuti prosedur darurat site. Supervisor akan ditelepon ulang.",
  sessionError: "Maaf, terjadi gangguan sistem. Panggilan akan diulang sebentar lagi.",
  noncompliant: (supervisorName: string) =>
    `Baik, tercatat. Supervisor ${supervisorName} akan dihubungi. Mohon kembali ke posisi pengawasan.`,
  noResponse: "Tidak ada jawaban. Panggilan akan diulang sebentar lagi.",
  closingSafe: (nowLabel: string, nextLabel: string | null) =>
    nextLabel
      ? `Terima kasih, tercatat aman jam ${nowLabel}. Pengecekan berikutnya jam ${nextLabel}.`
      : `Terima kasih, tercatat aman jam ${nowLabel}.`,
  closingFinal: (nowLabel: string) =>
    `Terima kasih, pengawasan selesai dan tercatat aman jam ${nowLabel}. Izin kerja panas bisa ditutup.`,
  answerRemaining: (minutes: number, endLabel: string) =>
    `Sisa pengawasan sekitar ${minutes} menit, sampai jam ${endLabel}.`,
  answerSupervisor: (name: string) => `Supervisor Anda hari ini ${name}.`,
  answerGeneric: "Maaf, saya hanya bisa bantu pengecekan. Untuk hal lain hubungi supervisor.",
} as const;

/** Dua kata pertama, maks 20 karakter ("Pak Andi Wijaya Kusuma" → "Pak Andi"). */
export function shortName(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).join(" ").slice(0, 20);
}

/** Estimasi durasi TTS (±14 karakter/detik) untuk timer diam. */
export function estimateSpeechMs(text: string): number {
  return Math.ceil((text.length / 14) * 1000);
}
