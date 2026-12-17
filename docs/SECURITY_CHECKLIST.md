# Checklist keamanan (SPEC §11)

Status per 17 Des 2026. "Dites" = ada tes otomatis yang gagal kalau kontrolnya rusak.

| Kontrol | Status | Bukti |
|---|---|---|
| Validasi `X-Twilio-Signature` di semua `/twilio/*` POST | ✅ dites | `test/integration/api.test.ts`, mutation check |
| Signature gagal → 403 + event `ERROR` | ✅ dites | `hardening.test.ts` |
| Signature handshake WebSocket + token HMAC 10 menit | ✅ dites | `twilio.test.ts`, `flow.test.ts` (token check lain ditolak) |
| `checkId` setup harus cocok URL; check harus CALLING/IN_PROGRESS | ✅ | `call-session.ts`, `routes/twilio.ts` |
| Admin token ≥ 32 karakter, constant-time | ✅ | `env.ts` (fail-fast), `lib/crypto.ts` |
| Cookie HttpOnly/Secure/SameSite=Strict, isi `exp.HMAC` (bukan token), kedaluwarsa di server 12 jam | ✅ dites | `smoke-ui.sh`, `review-auth.test.ts` |
| POST `/api` dengan cookie dari origin asing / `Origin: null` → 403 (Bearer tidak terdampak) | ✅ dites | `review-auth.test.ts` |
| `/health` tidak membocorkan mode environment/telephony | ✅ dites | `review.test.ts` |
| Rate limit login 5 gagal / 10 menit per IP (IP di-hash) | ✅ dites | `hardening.test.ts` |
| CSRF: cek Origin pada semua POST UI | ✅ dites | `smoke-ui.sh` (origin asing → 403) |
| Zod di body API, panjang lokasi/nama dibatasi | ✅ dites | `api.test.ts` |
| `xmlEscape()` di semua nilai TwiML; TwiML valid XML | ✅ dites | `integrations.test.ts` (parse balik) |
| HTML escaping Hono JSX | ✅ dites | `smoke-ui.sh` (`<C>` ter-escape) |
| Query D1 hanya `prepare().bind()` | ✅ | `db/repo.ts` (placeholder `IN (?,...)` dibangun dari jumlah nilai, bukan nilai) |
| Hanya admin membuat permit; maks 5 permit aktif; maks 60 call/hari | ✅ dites (sebagian) | `flow.ts`; batas permit terlihat di simulator |
| Allowlist prefix nomor (`ALLOWED_PREFIXES`, default `+62`) | ✅ dites | `api.test.ts` |
| Nomor HP disamarkan di UI, API, laporan, dan log | ✅ dites | `api.test.ts`, `dod.test.ts` (nomor lengkap tidak ada di laporan) |
| Nama/nomor/lokasi tidak dikirim ke LLM | ✅ dites | `integrations.test.ts` (isi body Gemini) |
| `consent_at` wajib | ✅ dites | `api.test.ts` |
| Agent memperkenalkan diri sebagai asisten otomatis | ✅ | `scripts.ts` greeting |
| Secret hanya di `wrangler secret` / `.dev.vars` (gitignored) | ✅ | `.gitignore`, arsip dicek tanpa `.dev.vars` |
| Logger + payload audit menghapus field `*token*`/`*secret*`/`*phone*` dan menyamarkan E.164 | ✅ dites | `lib/log.ts`, `integrations.test.ts` |
| `events` append-only (trigger SQL tolak UPDATE/DELETE, tidak ada endpoint) | ✅ dites | `api.test.ts` |
| Header CSP, X-Frame-Options DENY | ✅ dites | `smoke-ui.sh` |
| Referrer-Policy | ⚠️ `same-origin`, bukan `no-referrer` | `no-referrer` membuat Chromium mengirim `Origin: null`, sehingga cek CSRF menolak login yang sah. `same-origin` tetap tidak mengirim referrer ke situs lain. |
| `TELEPHONY_MODE=sim`, `LLM_MODE=fail`, `VOICE_MODE=say-test` ditolak di production | ✅ dites | `env.ts`, `test/unit/env.test.ts` |
| Pesan error konfigurasi tidak memuat nilai secret | ✅ dites | `test/unit/env.test.ts` |
| Rate limit / batas untuk endpoint Twilio publik | ⏳ | Dilindungi signature. Rule rate limiting Cloudflare disarankan saat deploy. |
