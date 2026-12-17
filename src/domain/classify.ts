/**
 * Klasifikasi ucapan fire watcher. Aturan berbasis kata kunci adalah penentu utama;
 * LLM (opsional) hanya dipanggil kalau aturan menghasilkan UNCLEAR.
 *
 * Prinsip: ragu = eskalasi. Kata bahaya yang tidak dinegasikan selalu menang atas kata aman.
 */
import type { Label, Step } from "./types";

export type QuestionTopic = "REMAINING" | "SUPERVISOR" | "OTHER";

export interface RuleResult {
  label: Label;
  emergency: boolean;
  uncertain: boolean;
  topic?: QuestionTopic;
  reason: string;
}

export interface ClassifyResult extends RuleResult {
  source: "rules" | "llm" | "llm_fallback";
  forceDtmf: boolean;
}

export type LlmClassifier = (text: string, step: Step) => Promise<{ label: Label } | null>;

const NEG = new Set([
  "nggak", "ngga", "enggak", "engga", "gak", "ga", "gk", "tidak", "tdk", "tak", "ndak", "nda", "kagak",
  "belum", "blm", "bukan", "no",
]);
const BREAKERS = new Set(["tapi", "tetapi", "namun", "cuma", "hanya", "tp", "kecuali", "cuman"]);
const FILLERS = new Set([
  "ada", "sih", "kok", "deh", "ya", "yang", "lagi", "masih", "juga", "sama", "sekali", "apa", "apapun",
  "atau", "ataupun", "dan", "maupun", "sedikit", "dikit", "pun", "lihat", "liat", "kelihatan", "keliatan",
  "tercium", "kecium", "ketemu", "muncul", "nemu",
]);
const HAZARD_WORDS = new Set([
  "asap", "asapnya", "berasap", "ngebul", "bara", "baranya", "api", "apinya", "gosong", "hangus",
  "percikan", "bau", "baunya", "meleleh", "masalah", "panas",
]);
const SAFE_WORDS = new Set([
  "aman", "clear", "bersih", "beres", "normal", "kondusif", "oke", "ok", "okay", "sip", "mantap", "nihil",
  "kosong", "terkendali",
]);
const YES_WORDS = new Set([
  "iya", "ya", "yes", "yoi", "betul", "benar", "bener", "siap", "ada", "masih", "sudah", "udah", "sdh",
  "aman", "oke", "ok", "sip", "standby", "lengkap", "semua", "stay",
]);
const AWAY_WORDS = new Set([
  "toilet", "wc", "istirahat", "makan", "pulang", "pergi", "keluar", "sholat", "solat", "ngopi", "rokok",
  "ngerokok", "ninggalin", "tinggal",
]);
const EMERGENCY = [
  /\b(kebakaran|terbakar|kebakar|tolong|darurat|meledak|ledakan|pingsan|terluka)\b/,
  /\bapi(nya)? (makin )?(besar|membesar|menyala|nyala|gede|merembet|menjalar)\b/,
  /\bnyala lagi\b/,
];
const UNSURE = [
  /\b(nggak|ngga|enggak|gak|ga|tidak|kurang) (tau|tahu|yakin|jelas|pasti)\b/,
  /\b(entah|mungkin|kayaknya|kayanya|sepertinya|ragu|kurang yakin)\b/,
  /\bbelum (di)?(cek|lihat|liat|periksa)\b/,
];
const QUESTION = /\b(berapa|kapan|siapa|sampai jam|masih lama|sisa waktu|sisanya)\b/;

export function normalize(text: string): { norm: string; tokens: string[]; question: boolean } {
  const question = text.includes("?");
  let norm = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Perbaikan hasil STT yang terpecah.
  norm = norm.replace(/\ba man\b/g, "aman").replace(/\ba da\b/g, "ada").replace(/\bapa apa\b/g, "apaapa");
  return { norm, tokens: norm ? norm.split(" ") : [], question };
}

/** Cari NEG yang menegasikan token di index i. Mengembalikan index NEG atau -1. */
function negationIndex(tokens: string[], i: number): number {
  let others = 0;
  for (let j = i - 1; j >= 0 && j >= i - 6; j--) {
    const t = tokens[j]!;
    if (NEG.has(t)) return j;
    if (BREAKERS.has(t)) return -1;
    if (FILLERS.has(t) || HAZARD_WORDS.has(t)) continue;
    if (++others > 1) return -1;
  }
  return -1;
}

function findEmergency(norm: string): boolean {
  for (const re of EMERGENCY) {
    const m = re.exec(norm);
    if (!m) continue;
    const before = norm.slice(0, m.index).trim().split(" ").filter(Boolean);
    const tokens = [...before, "__x__"];
    if (negationIndex(tokens, tokens.length - 1) === -1) return true;
  }
  return false;
}

export function questionTopic(norm: string): QuestionTopic {
  if (/\b(berapa lama|sampai jam|sampai kapan|kapan selesai|masih lama|sisa|sisanya|jam berapa)\b/.test(norm)) {
    return "REMAINING";
  }
  if (/\b(supervisor|spv|pengawas|siapa)\b/.test(norm)) return "SUPERVISOR";
  return "OTHER";
}

export function classifyRules(text: string, step: Step): RuleResult {
  const { norm, tokens, question } = normalize(text);
  if (!tokens.length) return { label: "UNCLEAR", emergency: false, uncertain: false, reason: "empty" };

  if (findEmergency(norm)) return { label: "HAZARD", emergency: true, uncertain: false, reason: "emergency" };

  const uncertain = UNSURE.some((re) => re.test(norm));
  const consumedNeg = new Set<number>();
  let hazardHit: string | null = null;
  let negatedHazard = false;
  tokens.forEach((t, i) => {
    if (!HAZARD_WORDS.has(t)) return;
    const n = negationIndex(tokens, i);
    if (n >= 0) {
      consumedNeg.add(n);
      negatedHazard = true;
    } else if (t !== "panas") {
      // "panas" sendirian terlalu umum (cuaca). Hanya dipakai sebagai bukti aman kalau dinegasikan.
      hazardHit ??= t;
    }
  });
  // Kata NEG yang sedang dipakai frasa "nggak tau" bukan jawaban "tidak".
  tokens.forEach((t, i) => {
    if (NEG.has(t) && /^(tau|tahu|yakin|jelas|pasti)$/.test(tokens[i + 1] ?? "")) consumedNeg.add(i);
  });

  if (hazardHit) return { label: "HAZARD", emergency: false, uncertain, reason: `hazard:${hazardHit}` };

  const isQuestion = QUESTION.test(norm) || (question && tokens.length >= 2);
  const freeNeg = tokens.some((t, i) => NEG.has(t) && !consumedNeg.has(i));

  if (step === "Q_CONDITION") {
    const safe = negatedHazard || tokens.some((t) => SAFE_WORDS.has(t));
    if (uncertain) return { label: "UNCLEAR", emergency: false, uncertain, reason: "uncertain" };
    if (safe) return { label: "SAFE", emergency: false, uncertain, reason: negatedHazard ? "negated-hazard" : "safe-word" };
    if (isQuestion) return { label: "QUESTION", emergency: false, uncertain, topic: questionTopic(norm), reason: "question" };
    // Jawaban pendek "nggak" / "tidak ada" atas "Apakah ada asap...?" = aman.
    if (freeNeg && tokens.length <= 4) return { label: "SAFE", emergency: false, uncertain, reason: "bare-negation" };
    // Jawaban pendek yang diawali "iya" / "ada" atas pertanyaan bahaya = ada bahaya.
    // ("ya" di akhir kalimat seperti "bentar ya" hanya partikel, bukan jawaban.)
    if (tokens.length <= 3 && /^(ada|iya|ya|yes|betul|benar|bener)$/.test(tokens[0]!)) {
      return { label: "HAZARD", emergency: false, uncertain, reason: "affirmed-hazard-question" };
    }
    return { label: "UNCLEAR", emergency: false, uncertain, reason: "no-evidence" };
  }

  // Q_PRESENCE / Q_FINAL_SWEEP: ya/tidak.
  const away = tokens.some((t) => AWAY_WORDS.has(t)) || /\bdi luar\b/.test(norm);
  if (away || freeNeg) return { label: "NO", emergency: false, uncertain, reason: away ? "away" : "negation" };
  if (uncertain) return { label: "UNCLEAR", emergency: false, uncertain, reason: "uncertain" };
  const yes = tokens.some((t) => YES_WORDS.has(t)) || /\bdi (sini|lokasi|tempat|pos)\b/.test(norm);
  if (yes) return { label: "YES", emergency: false, uncertain, reason: "yes-word" };
  if (isQuestion) return { label: "QUESTION", emergency: false, uncertain, topic: questionTopic(norm), reason: "question" };
  return { label: "UNCLEAR", emergency: false, uncertain, reason: "no-evidence" };
}

const VALID: Record<Step, Label[]> = {
  Q_CONDITION: ["SAFE", "HAZARD", "UNCLEAR", "QUESTION"],
  Q_PRESENCE: ["YES", "NO", "HAZARD", "UNCLEAR", "QUESTION"],
  Q_FINAL_SWEEP: ["YES", "NO", "HAZARD", "UNCLEAR", "QUESTION"],
};

/**
 * Gabungan aturan + LLM.
 * - Aturan tidak UNCLEAR → pakai aturan (LLM tidak dipanggil, hemat kuota & privasi).
 * - Aturan UNCLEAR + LLM tersedia → pakai LLM, kecuali LLM bilang aman/ya padahal ada penanda ragu.
 * - LLM error / kuota habis → paksa mode DTMF.
 */
export async function classifyUtterance(
  text: string,
  step: Step,
  opts: { llm?: LlmClassifier; dtmfOnly?: boolean } = {},
): Promise<ClassifyResult> {
  const rules = classifyRules(text, step);
  if (rules.label !== "UNCLEAR" || opts.dtmfOnly || !opts.llm) {
    return { ...rules, source: "rules", forceDtmf: false };
  }
  let llm: { label: Label } | null = null;
  try {
    llm = await opts.llm(text, step);
  } catch {
    llm = null;
  }
  if (!llm) return { ...rules, source: "llm_fallback", forceDtmf: true };
  let label = llm.label;
  if (step !== "Q_CONDITION" && label === "SAFE") label = "YES";
  if (!VALID[step].includes(label)) label = "UNCLEAR";
  if (rules.uncertain && (label === "SAFE" || label === "YES")) label = "UNCLEAR";
  const { norm } = normalize(text);
  return {
    ...rules,
    label,
    topic: label === "QUESTION" ? questionTopic(norm) : undefined,
    reason: `llm:${llm.label}`,
    source: "llm",
    forceDtmf: false,
  };
}
