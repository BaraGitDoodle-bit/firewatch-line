/**
 * Klasifikasi cadangan via Gemini (opsional, hanya DEMO_MODE).
 * Free tier: data dipakai untuk improve produk + human review, kuota ±20 request/hari.
 * Karena itu: hanya teks ucapan + step yang dikirim (tanpa nama, nomor, lokasi), dan ada kuota harian.
 */
import type { LlmClassifier } from "../domain/classify";
import type { Label, Step } from "../domain/types";

const SYSTEM = [
  "Kamu mengklasifikasikan jawaban lisan fire watcher (pengawas api setelah pekerjaan las/gerinda) dalam Bahasa Indonesia.",
  "Step Q_CONDITION menanyakan: apakah ada asap, bara, api, atau bau gosong. Label: SAFE, HAZARD, UNCLEAR, QUESTION.",
  "Step Q_PRESENCE menanyakan: apakah masih di lokasi dan APAR ada di dekatnya. Label: YES, NO, HAZARD, UNCLEAR, QUESTION.",
  "Step Q_FINAL_SWEEP menanyakan: apakah area sekitar, balik dinding, dan lantai bawah sudah dicek. Label: YES, NO, HAZARD, UNCLEAR, QUESTION.",
  "Kalau ragu antara aman dan bahaya, pilih HAZARD. Kalau ucapan tidak menjawab pertanyaan, pilih UNCLEAR.",
  "Balas hanya JSON sesuai schema.",
].join("\n");

const LABELS: Label[] = ["SAFE", "HAZARD", "UNCLEAR", "QUESTION", "YES", "NO"];

export interface GeminiOptions {
  apiKey: string;
  model: string;
  timeoutMs?: number;
  /** Dipanggil sebelum request; return false kalau kuota harian habis. */
  takeQuota: () => Promise<boolean>;
  fetchImpl?: typeof fetch;
}

export function geminiClassifier(opts: GeminiOptions): LlmClassifier {
  const doFetch = opts.fetchImpl ?? fetch;
  return async (text: string, step: Step) => {
    if (!(await opts.takeQuota())) return null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 2500);
    try {
      const res = await doFetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(opts.model)}:generateContent`,
        {
          method: "POST",
          signal: ctrl.signal,
          headers: { "Content-Type": "application/json", "x-goog-api-key": opts.apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: SYSTEM }] },
            contents: [{ role: "user", parts: [{ text: JSON.stringify({ step, utterance: text.slice(0, 300) }) }] }],
            generationConfig: {
              temperature: 0,
              maxOutputTokens: 100,
              responseMimeType: "application/json",
              responseSchema: {
                type: "object",
                properties: { label: { type: "string", enum: LABELS }, evidence: { type: "string" } },
                required: ["label"],
              },
            },
          }),
        },
      );
      if (!res.ok) return null;
      const json = (await res.json()) as {
        candidates?: { content?: { parts?: { text?: string }[] } }[];
      };
      const raw = json.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { label?: string };
      return LABELS.includes(parsed.label as Label) ? { label: parsed.label as Label } : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}
