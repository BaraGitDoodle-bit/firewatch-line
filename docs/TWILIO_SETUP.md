# Integrasi Twilio — checklist konfigurasi (tanpa biaya)

Status 18 Des 2026. Semua yang bisa disiapkan tanpa akun sudah ada di repo dan sudah divalidasi offline.

Tanda di dokumen ini:
- 🟢 **SIAP**: sudah dikerjakan dan dites di sandbox.
- 🟡 **BARA**: butuh akun, login, atau HP milik Bara. Gratis, tidak perlu kartu.
- 🔴 **BIAYA**: butuh upgrade akun, isi saldo, atau beli nomor. **Jangan dilakukan** sampai Bara memutuskan sendiri.

Aturan sesi ini: tidak membeli nomor, tidak upgrade akun, tidak mengisi kartu.

---

## 0. Yang sudah tervalidasi tanpa akun 🟢

| Hal | Bukti |
|---|---|
| Algoritma `X-Twilio-Signature` identik dengan SDK resmi `twilio` | `test/unit/twilio.test.ts` |
| Semua webhook `/twilio/*` menolak signature salah (403 + event audit) | `api.test.ts`, `hardening.test.ts` |
| TwiML `<ConversationRelay>`: XML valid, setiap atribut dan nilai sesuai docs, tanpa nomor HP | `test/integration/twilio-contract.test.ts` |
| TwiML eskalasi (`<Dial>`, `<Gather>`, `<Say>` voice `Google.id-ID-*`) valid XML | `twilio-contract.test.ts` |
| Setiap pesan WebSocket keluar (`text`, `end`) hanya memakai field yang diizinkan docs (field asing = error 64107) | `twilio-contract.test.ts`, mutation check |
| Parameter Calls API (To, From, Url, StatusCallback, 4× StatusCallbackEvent, Timeout=25, Basic auth API key) | `test/unit/integrations.test.ts` |
| Seluruh alur call lewat simulator Twilio bertanda tangan (9 skenario) | `pnpm smoke` |
| Konfigurasi bisa di-bundle untuk staging | `wrangler deploy --dry-run --env staging` |
| Preflight konfigurasi offline | `node scripts/twilio-preflight.ts --env staging --secrets .dev.vars.staging` |

---

## 1. Variabel dan secret

**Var**, diisi di `wrangler.jsonc` → `env.staging.vars`. Semua placeholder `REPLACE` diganti oleh Bara 🟡.

| Nama | Isi | Status |
|---|---|---|
| `PUBLIC_BASE_URL` | `https://firewatch-line-staging.<subdomain-akun>.workers.dev` (tanpa slash di akhir). URL ini dipakai untuk membangun **dan** memvalidasi signature, jadi harus sama persis dengan URL yang dipanggil Twilio. | 🟡 subdomain workers.dev akun Cloudflare Bara |
| `TWILIO_FROM_NUMBER` | Nomor Twilio E.164 (`+1…`) | 🟡 nomor trial (lihat §3) |
| `TELEPHONY_MODE` | `twilio` | 🟢 |
| `VOICE_MODE` | `relay` (ConversationRelay). Pakai `say-test` selama akun masih trial, lihat §4. Ditolak di production. | 🟢 |
| `DEMO_MODE` | `true` (interval/durasi dalam menit, tombol "Check sekarang") | 🟢 |
| `ALLOWED_PREFIXES` | `+62` | 🟢 |
| `MAX_CALLS_PER_DAY` | `60` (turunkan ke `20` selama trial supaya credit tidak habis) | 🟢 |
| `LLM_MODE` | `off` | 🟢 |

**Secret**. Template ada di `.dev.vars.staging.example`. Salin ke `.dev.vars.staging` (gitignored), isi, cek dengan preflight, lalu kirim:

```bash
for s in ADMIN_TOKEN WS_TOKEN_SECRET TWILIO_ACCOUNT_SID TWILIO_AUTH_TOKEN TWILIO_API_KEY_SID TWILIO_API_KEY_SECRET; do
  grep "^$s=" .dev.vars.staging | cut -d= -f2- | pnpm exec wrangler secret put "$s" --env staging
done
```

| Secret | Dari mana | Status |
|---|---|---|
| `ADMIN_TOKEN` | `openssl rand -hex 32` (≥ 32 karakter) | 🟡 dibuat Bara, jangan dibagikan |
| `WS_TOKEN_SECRET` | `openssl rand -hex 32` | 🟡 |
| `TWILIO_ACCOUNT_SID` | Twilio Console → Account info | 🟡 |
| `TWILIO_AUTH_TOKEN` | Twilio Console → Account info. Hanya dipakai untuk validasi signature. | 🟡 |
| `TWILIO_API_KEY_SID` / `_SECRET` | Console → API keys & tokens → *Create API key* (Standard, gratis). Secret hanya tampil sekali. | 🟡 |

---

## 2. Cloudflare (gratis) 🟡

```bash
pnpm exec wrangler login                                   # atau CLOUDFLARE_API_TOKEN
pnpm exec wrangler d1 create firewatch-staging             # salin database_id ke wrangler.jsonc env.staging
pnpm exec wrangler d1 migrations apply DB --remote --env staging
node scripts/twilio-preflight.ts --env staging --secrets .dev.vars.staging   # harus 0 FAIL
pnpm deploy:staging
curl -s https://firewatch-line-staging.<subdomain>.workers.dev/health   # {"ok":true,"version":"0.1.0"}
```

Agent tidak menjalankan ini, karena butuh login ke akun Cloudflare Bara dan membuat resource di akun itu.

---

## 3. Twilio Console, akun trial (gratis)

| # | Langkah | Status |
|---|---|---|
| 3.1 | Buat akun Twilio trial. Jangan isi kartu. | 🟡 |
| 3.2 | **Verified Caller IDs**: verifikasi nomor HP watcher dan supervisor (+62…) lewat SMS/telepon kode. Akun trial hanya bisa menelepon nomor terverifikasi. | 🟡 HP Bara / teman yang setuju |
| 3.3 | **Voice → Settings → Geo permissions**: centang **Indonesia**. Kalau tidak, Calls API menolak (4xx). Kode menandai check FAILED tanpa retry, membuat alert `CALL_FAILED`, dan mencatat `configError:true` di audit log. | 🟡 |
| 3.4 | Ambil **nomor trial** dari Console. Nomor ini memakai trial credit, bukan uang. **[VERIFIKASI]** Pastikan di Console bahwa langkah ini tidak meminta kartu. Kalau meminta, berhenti. | 🟡 / 🔴 kalau minta kartu |
| 3.5 | Di nomor itu: *A call comes in* → Webhook `POST {PUBLIC_BASE_URL}/twilio/voice/inbound`. Panggilan masuk hanya mendapat pesan informasi. Sistem hanya menelepon keluar; webhook lain dikirim per panggilan oleh server, jadi tidak perlu diisi di Console. | 🟡 |
| 3.6 | Buat API key (§1) | 🟡 |
| 3.7 | Terima **AI/ML Features Addendum** untuk ConversationRelay kalau diminta (VERIFIKASI-16) | 🟡 |
| 3.8 | **Upgrade akun.** ConversationRelay tidak tersedia di trial (terverifikasi), jadi semua tes percakapan butuh ini. | 🔴 keputusan Bara, di luar sesi ini |

URL yang dipanggil Twilio (dibangun server, dicetak oleh preflight):

```
TwiML check            POST https://<host>/twilio/voice/check?checkId=chk_…
Status callback check  POST https://<host>/twilio/status/check?checkId=chk_…
ConversationRelay      wss://<host>/twilio/ws?checkId=chk_…&t=<exp>.<hmac>
Connect action         POST https://<host>/twilio/connect-action?checkId=chk_…
Dial action            POST https://<host>/twilio/dial-action?escId=esc_…
TwiML alert            POST https://<host>/twilio/escalation/voice?escId=esc_…
Gather alert           POST https://<host>/twilio/escalation/gather?escId=esc_…
Status callback alert  POST https://<host>/twilio/status/escalation?escId=esc_…
Inbound (Console)      POST https://<host>/twilio/voice/inbound
```

---

## 4. Tes yang bisa dilakukan di akun trial (tanpa upgrade) 🟡

Deploy staging dengan `VOICE_MODE=say-test`. `/twilio/voice/check` lalu membalas `<Say>` statis, bukan ConversationRelay. Akun trial memutar pesan trial dan meminta tombol ditekan sebelum TwiML jalan (VERIFIKASI-04); tekan tombol apa saja.

| Tes | Langkah | Yang dibuktikan | Hasil yang diharapkan di dashboard / audit log |
|---|---|---|---|
| T-07a | Buat permit demo (6 menit / 2) → "Check sekarang" | Calls API, auth API key, geo permission, signature webhook | HP watcher berdering, terdengar "Tes koneksi FireWatch…". Event `CALL_INITIATED`, `SESSION_STARTED{voiceMode:"say-test"}`, `CALL_STATUS` |
| T-07b | Biarkan selesai | Status callback + retry | Check `NO_RESPONSE` → `RETRY_SCHEDULED` → percobaan ke-2 berdering ±60 detik kemudian |
| C-07 (trial) | Jangan angkat 2× (atau biarkan 2× say-test) | Eskalasi `ALERT_CALL` dengan `<Gather>` | HP supervisor berdering: "Peringatan FireWatch… Tekan 1". Tekan 1 → eskalasi `Dikonfirmasi` |
| C-07b | Supervisor tidak menekan apa pun 2× | Retry alert + `NO_ACK` | Banner merah "eskalasi belum dikonfirmasi" |
| Geo | (opsional) Matikan Indonesia sebentar → check | Penanganan error 4xx | Check `FAILED`, eskalasi `CALL_FAILED`, tanpa retry |

Catat hasil di `docs/TEST_LOG.md` (CallSid, jam, hasil). Catat juga perilaku pesan trial (VERIFIKASI-04) dan apakah suara `Google.id-ID-Standard-A` terdengar benar (VERIFIKASI-14).

---

## 5. Matriks C-01..C-11 (butuh akun upgrade + `VOICE_MODE=relay`) 🔴

Prasyarat: §1–3 selesai, akun ter-upgrade (keputusan Bara), `VOICE_MODE=relay`, dua HP terverifikasi. Mulai tiap skenario dari dashboard: **Permit baru** (6 menit / 2), lalu **Check sekarang**. Ambil bukti dari halaman permit (timeline + transkrip) dan **Laporan**.

| # | Langkah di HP watcher | Hasil yang diharapkan | Bukti di audit log / dashboard |
|---|---|---|---|
| C-01 | Angkat → "aman, nggak ada asap" → "iya masih di sini" | Check **Aman**, durasi ≤ 45 detik | `CLASSIFIED SAFE`, `CLASSIFIED YES`, `CHECK_RESULT SAFE`. Durasi dari `CALL_STATUS completed` (CallDuration). Latensi di kolom `latency_ms` turn agent. |
| C-02 | Angkat → tekan 1 → tekan 1 | Aman via tombol | `DTMF 1` ×2, check "via tombol" |
| C-03 | Tekan 1 **saat sapaan masih diputar** | Agent langsung lanjut ke pertanyaan APAR | `DTMF` tercatat sebelum sapaan selesai (VERIFIKASI-11) |
| C-04 | "ada asap dari balik dinding" | Kalimat handoff → HP supervisor berdering ≤ 10 detik | `HAZARD_DETECTED` → `ESCALATION_DIAL_STARTED`. **Ukur dengan stopwatch** dari akhir ucapan sampai HP supervisor berdering, karena log tidak mencakup durasi `<Say>`. |
| C-05 | Tekan 9 kapan saja | Handoff langsung | `DTMF 9`, `HAZARD_DETECTED{via:"DTMF"}` |
| C-06 | Angkat lalu diam | 2× pertanyaan diulang → selesai → retry ±60 detik | turn sistem `silence-timeout` ×2, `NO_RESPONSE`, `RETRY_SCHEDULED` |
| C-07 | Tolak panggilan 2× | Alert ke supervisor, tekan 1 | `ESCALATION_CREATED NO_RESPONSE`, `ESCALATION_ACKED` |
| C-08 | C-04, tapi supervisor **tidak mengangkat** | Watcher mendengar fallback; alert dibuat | `ESCALATION_FAILED`, eskalasi kedua `ALERT_CALL HAZARD` |
| C-09 | Putar suara gerinda/mesin dari HP lain saat menjawab | Minimal masuk mode tombol, **tidak pernah** salah Aman | Tidak ada `CLASSIFIED SAFE` untuk ucapan yang tidak jelas |
| C-10 | Check final dijawab aman (1, 1, 1) | Permit **Selesai**, laporan lengkap | `PERMIT_CLOSED`, laporan bisa "Simpan PDF" dari Chrome Android |
| C-11 | Di pertanyaan APAR: "nggak di lokasi" | Tidak sesuai + alert supervisor | `CHECK_RESULT NONCOMPLIANT`, `ESCALATION_CREATED NONCOMPLIANT` |

Item tambahan yang dicatat sekali saat call pertama:
- `WS_HANDSHAKE.signedForm` di audit log: `wss` atau `https` (VERIFIKASI-17). Kode menerima keduanya.
- Apakah ConversationRelay menyelesaikan TTS sebelum memproses `end` (VERIFIKASI-18). Saat ini kalimat penutup diputar via `<Say>` di connect-action sebagai pengaman.
- Suara TTS `id-ID` default (ElevenLabs) cukup jelas. Kalau tidak, isi `TTS_PROVIDER=Google` dan `TTS_VOICE=id-ID-Wavenet-A`, lalu jalankan ulang C-01.

---

## 6. Ringkasan siapa mengerjakan apa

| Langkah | Agent (sandbox) | Bara |
|---|---|---|
| Kode, TwiML, signature, kontrak WS, simulator, preflight | 🟢 selesai | – |
| Akun Cloudflare: D1, secret, deploy staging | – | 🟡 |
| Akun Twilio trial, verified caller IDs, geo permission, API key, nomor trial, webhook inbound | – | 🟡 |
| Tes trial §4 (say-test, alert, Gather) | – | 🟡 |
| Upgrade akun → C-01..C-11 | – | 🔴 keputusan Bara |
