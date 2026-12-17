# Test log

## Otomatis (sandbox, tanpa Twilio) — 18 Des 2026, setelah code review

| Jenis | Perintah | Hasil |
|---|---|---|
| Typecheck | `pnpm typecheck` | exit 0, 0 error |
| Lint | `pnpm lint` | exit 0, 44 file, 0 temuan |
| Unit + integrasi | `pnpm test` | exit 0, **134/134 lulus** (14 file) |
| Eval klasifikasi | `SAVE_EVAL=1 pnpm eval` | 82 kasus, akurasi 100%, 0 miss kritis → `test/eval/results-20261217.json` |
| Simulator Twilio | `pnpm smoke` | exit 0, **9/9 lulus**: safe, dtmf, hazard, darurat9, unclear, noanswer, silence, llmfail, saytest |
| Dashboard | `pnpm smoke:ui` | exit 0: login salah 401, benar 302, cookie HttpOnly, form invalid ditolak, form valid tersimpan, CSP + X-Frame-Options, POST tanpa login → /login, origin asing 403, 0 error server |
| Bundle staging | `wrangler deploy --dry-run --env staging` | 985 KiB (gzip 175 KiB) |
| Preflight Twilio | `pnpm twilio:preflight --env staging --secrets .dev.vars.staging.example` | 10 OK, 2 FAIL + 7 BARA. Ini diharapkan, karena template masih berisi placeholder. |

Tes regresi code review (`test/integration/review.test.ts`, `review-auth.test.ts`): 12 dari 14 tes **merah di commit `65d3ddc`** (kode sebelum fix, dijalankan di git worktree terpisah) dan hijau setelah fix. Dua tes BUG-2b dan BUG-5 awalnya lolos di kode lama; BUG-5 diperketat sampai merah di kode lama (penutupan socket lama terlambat). BUG-2b memang menguji urutan yang tidak rusak di kode lama dan disimpan sebagai tes perlindungan. Putaran kedua (BUG-9..13) ditulis dulu dan terbukti merah (6/6) sebelum fix.

## Call nyata — belum dijalankan

Langkah dan prasyaratnya ada di [`TWILIO_SETUP.md`](TWILIO_SETUP.md) §4 (akun trial, `VOICE_MODE=say-test`) dan §5 (C-01..C-11, butuh akun upgrade).

| # | Skenario | CallSid | Hasil | Latensi p50 | Catatan |
|---|---|---|---|---|---|
| T-07a | say-test: HP berdering, `<Say>` terdengar | | | | VERIFIKASI-04, -14 |
| T-07b | say-test: NO_RESPONSE → retry | | | | |
| C-01 | "aman nggak ada asap", "iya masih di sini" | | | | |
| C-02 | tekan 1, tekan 1 | | | | |
| C-03 | tekan 1 di tengah sapaan | | | | VERIFIKASI-11 |
| C-04 | "ada asap dari balik dinding" | | | | stopwatch: dering ≤ 10 detik |
| C-05 | tekan 9 | | | | |
| C-06 | angkat lalu diam | | | | |
| C-07 | tolak panggilan 2x | | | | bisa di trial |
| C-08 | supervisor tidak angkat saat bridge | | | | |
| C-09 | area bising | | | | tidak boleh salah SAFE |
| C-10 | check final aman | | | | |
| C-11 | "nggak di lokasi" | | | | |
