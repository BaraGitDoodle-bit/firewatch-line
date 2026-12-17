/**
 * Eval set klasifikasi aturan (tanpa LLM). Syarat lulus (SPEC §12.3):
 *  - 0 miss kritis: bahaya → aman/ya, atau tidak-sesuai → ya
 *  - akurasi ≥ 90%
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { classifyRules } from "../../src/domain/classify";
import type { Label, Step } from "../../src/domain/types";
import cases from "../eval/utterances.id.json";

type Case = { step: Step; text: string; expected: Label };

const isCritical = (expected: Label, got: Label) =>
  (expected === "HAZARD" && (got === "SAFE" || got === "YES" || got === "NO")) ||
  (expected === "NO" && got === "YES") ||
  (expected === "UNCLEAR" && (got === "SAFE" || got === "YES"));

describe("eval klasifikasi aturan", () => {
  const results = (cases as Case[]).map((c) => ({ ...c, got: classifyRules(c.text, c.step).label }));
  const wrong = results.filter((r) => r.got !== r.expected);
  const critical = results.filter((r) => isCritical(r.expected, r.got));
  const accuracy = 1 - wrong.length / results.length;

  it("ringkasan", () => {
    console.info(
      `eval: ${results.length} kasus, akurasi ${(accuracy * 100).toFixed(1)}%, salah ${wrong.length}, kritis ${critical.length}`,
    );
    for (const w of wrong) console.info(`  salah: [${w.step}] "${w.text}" → ${w.got} (harusnya ${w.expected})`);
    // SAVE_EVAL=1 pnpm eval → test/eval/results-YYYYMMDD.json (§12.3)
    if (process.env.SAVE_EVAL) {
      const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const file = fileURLToPath(import.meta.resolve(`../eval/results-${day}.json`));
      writeFileSync(
        file,
        `${JSON.stringify({ classifier: "rules", llm: "off", total: results.length, accuracy, wrong: wrong.length, critical: critical.length, results }, null, 2)}\n`,
      );
      console.info(`  disimpan: ${file}`);
    }
  });

  it("tidak ada miss kritis", () => {
    expect(critical.map((c) => `${c.text} → ${c.got}`)).toEqual([]);
  });

  it("akurasi ≥ 90%", () => {
    expect(accuracy).toBeGreaterThanOrEqual(0.9);
  });
});
