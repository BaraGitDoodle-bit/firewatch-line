# Spec Teknis — FireWatch Line

Versi: 0.1 · Tanggal: 17 Des 2026 · Pasangan dokumen: `PRD.md`

Penanda: **[VERIFIKASI-xx]** = cek ke rules Devpost atau dokumentasi resmi. Daftar lengkap di §14.
Bagian yang ditandai **[TERKONFIRMASI DOCS]** sudah dicocokkan dengan dokumentasi Twilio versi 18 Nov 2026 (halaman *ConversationRelay TwiML* dan *WebSocket messages*).

---

## 0. Perubahan v0.2 (17 Des 2026, setelah verifikasi + build MVP)

Perubahan ini **menggantikan** bagian lama yang bertentangan dengannya.

1. **Gemini default mati.** Free tier memakai data untuk improve produk dan ada human reviewer, kuota ±20 RPD. Klasifikasi utama sekarang berbasis aturan (§9.1, diperluas: kata aman, ya/tidak, penanda ragu, pertanyaan). Gemini hanya dipanggil kalau aturan menghasilkan UNCLEAR, hanya saat `LLM_MODE=gemini` **dan** `DEMO_MODE=true`, dengan kuota harian `LLM_DAILY_LIMIT` (default 15) di tabel `usage_counters`. Tabel penggabungan §9.3 disederhanakan: aturan HAZARD/SAFE/YES/NO final, dan LLM tidak boleh mengubah penanda ragu ("kayaknya", "nggak tau") menjadi aman.
2. **SMS keluar dari roadmap MVP.** Registrasi sender Indonesia makan 3–4 minggu. N-05 ditunda permanen untuk hackathon.
3. **Saldo pasca-promo.** Akses juri sampai 16 Feb 2027, sedangkan promo berakhir 25 Jan. Mitigasinya di PRD §7 R-14 (baru): siapkan saldo top-up kecil, batasi `MAX_CALLS_PER_DAY`, dan sediakan simulator (`scripts/smoke-local.sh`) sebagai jalur demo tanpa biaya.
4. **ConversationRelay butuh akun upgrade** ($0.07/menit, tidak tersedia di trial). VERIFIKASI-04/15 selesai.
5. **Hibernation API wajib.** `CallSession` memakai `ctx.acceptWebSocket()`. Tidak ada state di memori, timer diam memakai alarm DO, dan semua pesan diproses dalam `blockConcurrencyWhile` (bug urutan setup→prompt ditemukan lewat simulator).
6. **Kalimat penutup lewat `<Say>`.** Kalimat terakhir sebelum `end` tidak dikirim sebagai token `text` (bisa terpotong). Kalimat itu dikirim di `handoffData.say` dan diputar oleh `/twilio/connect-action` dengan `<Say>` sebelum `<Dial>`/`<Hangup/>`. **[VERIFIKASI-18]** Cek apakah ConversationRelay menyelesaikan TTS sebelum memproses `end`. Kalau ya, kalimat bisa kembali memakai suara ConversationRelay.
7. **Tambahan:** endpoint `POST /api/escalations/:id/resolve` + tombol dashboard "Tandai ditangani" (eskalasi `NO_ACK` tidak lagi bisa memblokir penutupan permit selamanya), `TELEPHONY_MODE=sim` + tabel `sim_calls` + simulator, trigger SQL yang menolak UPDATE/DELETE di `events`.
8. Eligibility Indonesia OK. Track 1 $7.500/$3.000. Wajib: repo publik + lisensi (MIT), video YouTube publik < 3 menit dengan live call.

### Perubahan v0.3 (audit kode vs PDF v0.1)

Gap yang ditutup:
- Calls API: 5xx/429/jaringan → retry 1x setelah 5 detik (`createCallWithRetry`). 4xx → check FAILED tanpa retry + alert `CALL_FAILED` ke supervisor (§8.3).
- Check final yang berakhir HAZARD / NONCOMPLIANT / tidak terjawab menjadwalkan check final baru +interval. Sebelumnya permit bisa macet tanpa check lagi.
- Q_FINAL_SWEEP: jawaban tidak jelas = NONCOMPLIANT (§7.2).
- Pesan `error` ConversationRelay 3x → sesi berakhir ERROR → check FAILED + retry (§8.2).
- Signature gagal → event `ERROR` (§11). Rate limit login 5 gagal/10 menit per IP. ADMIN_TOKEN ≥ 32 karakter.
- Logger + payload audit menghapus field sensitif dan menyamarkan nomor (`lib/log.ts`, `db/events.ts`).
- Laporan: kolom target eskalasi + transkrip lengkap per check (US-09).
- Event `UTTERANCE`. 404 `/api/*` berbentuk JSON.
- Tes: Calls API dengan fetch di-mock, Gemini di-mock, TwiML di-parse balik, Definition of Done §8.1 end-to-end. Simulator: tambah `darurat9`, `unclear`, `llmfail` (`LLM_MODE=fail`, ditolak di production). Lint Biome.

Penyimpangan yang disengaja:
- Kalimat handoff bahaya diperpendek (≤ ~6,5 detik TTS) karena diputar sebelum `<Dial>`. Instruksi keselamatan lengkap dipindah ke fallback saat supervisor tidak menjawab. Alasan: US-04 menuntut supervisor berdering ≤ 10 detik.
- §9.3 tabel penggabungan: kata bahaya tanpa negasi langsung HAZARD (LLM tidak dipanggil), lebih ketat dari "HAZARD_HINT + LLM SAFE → UNCLEAR".
- §12.4 simulator: tidak ada bypass signature `X-Sim-Key`. Simulator menandatangani request dengan auth token dev, jadi validasi tetap aktif.
- §6: PermitScheduler menyimpan antrian task di storage DO (durable), bukan menghitung ulang dari permit di setiap alarm. Tahan restart dengan cara yang sama.
- Referrer-Policy `same-origin` (lihat SECURITY_CHECKLIST.md).
- Whisper (`/twilio/whisper`) opsional, tidak diimplementasikan.

### Perubahan v0.4 (code review 18 Des 2026)

Bug yang diperbaiki, masing-masing dengan tes regresi di `test/integration/review*.test.ts` yang terbukti merah di commit `65d3ddc`:
- BUG-1: status callback alert yang dikirim ulang menjadwalkan retry ganda → klaim compare-and-set pada `call_sid`.
- BUG-2: watcher menutup telepon sebelum `<Dial>` → callback `completed` pada check HAZARD dengan bridge PENDING menandai bridge FAILED dan menelepon supervisor.
- BUG-3: handoff HAZARD tanpa `escId` (finalize gagal) atau dengan `escId` milik check lain → connect-action mencari/membuat ulang eskalasi untuk check itu.
- BUG-4: Twilio bisa meminta TwiML sebelum CallSid tersimpan → `/voice/check` dan `/ws` menerima check `PENDING` (**penyimpangan dari §11**, yang hanya menyebut CALLING/IN_PROGRESS; signature + token tetap wajib).
- BUG-5: setelah reconnect, penutupan socket lama menghapus timer diam sesi baru → socket lama ditutup saat reconnect dan alarm hanya dihapus kalau tidak ada socket terbuka lain.
- BUG-6: permit dengan jam selesai kerja di masa lalu menembakkan semua check lewat sekaligus → diganti satu check segera.
- BUG-7: `addTask` setelah `cancel()` menghidupkan lagi jadwal → flag `closed` di DO.
- BUG-8: cookie sesi tidak pernah kedaluwarsa di server; POST `/api` dengan cookie tanpa cek Origin → cookie `exp.HMAC` 12 jam + cek Origin untuk request cookie yang mengubah data.
- BUG-9: ucapan bahaya yang selesai diklasifikasi setelah callback `completed` hilang → HAZARD/NONCOMPLIANT meng-upgrade NO_RESPONSE/FAILED dan langsung menelepon supervisor.
- BUG-10: check FINAL yang SKIPPED atau kena batas harian tidak diganti → permit tidak bisa ditutup → final dijadwalkan ulang.
- BUG-11: pesan `error` ConversationRelay membatalkan timer diam → timer dibiarkan berjalan.
- BUG-12: check yang macet live (callback hilang) memblokir semua check berikutnya → check live > 5 menit ditutup FAILED.
- BUG-13: `/health` membocorkan mode environment; `/api/permits/:id/tasks` membuat DO untuk id apa pun → `/health` = `{ok, version}` (§10.4), tasks 404 untuk permit tak dikenal.
- Lainnya: untuk hasil selain SAFE/HAZARD, `end` dikirim ke Twilio sebelum panggilan alert dibuat (tidak ada hening hingga ±25 detik).

Tambahan untuk integrasi tanpa biaya: `VOICE_MODE=say-test` (`<Say>` statis untuk akun trial, ditolak di production), route `/twilio/voice/inbound`, `scripts/twilio-preflight.ts`, tes kontrak TwiML/WebSocket, dan `docs/TWILIO_SETUP.md`.

Temuan review yang sengaja tidak diubah: token WebSocket bisa dipakai ulang sampai kedaluwarsa (10 menit), karena reconnect `applicationReconnect` memakai URL yang sama. Signature Twilio tetap wajib.

## 1. Prinsip desain

1. **LLM untuk bahasa, kode untuk keputusan.** State machine deterministik menentukan urutan pertanyaan, kapan eskalasi, dan kapan selesai. LLM hanya mengklasifikasikan ucapan watcher dan (opsional) menyusun jawaban singkat untuk pertanyaan bebas.
2. **Ragu = eskalasi.** Hasil klasifikasi tidak jelas, LLM error, atau aturan dan LLM berbeda pendapat → pilih hasil yang lebih parah. False alarm itu murah. Kebakaran yang terlewat tidak.
3. **Aman hanya kalau dijawab eksplisit.** Panggilan yang diangkat tapi tanpa jawaban jelas (voicemail, diam) = TIDAK ADA RESPONS.
4. **Kalimat keselamatan pakai template tetap.** Tidak ada instruksi keselamatan yang dibuat LLM.
5. **Audit trail append-only.** Semua kejadian penting ditulis ke tabel `events` dan tidak pernah diubah.
6. **Satu deployable, gratis.** Seluruh sistem jalan di Cloudflare Workers free tier + Gemini free tier. Biaya hanya dari Twilio.

## 2. Arsitektur

```
                         ┌──────────────────────────── Cloudflare ───────────────────────────────┐
 Supervisor (HP browser) │                                                                        │
   ── HTTPS ──────────▶  │  Worker "firewatch" (Hono)                                             │
                         │   ├─ /            dashboard (HTML server-rendered)                     │
                         │   ├─ /api/*       REST permit (admin token)                            │
                         │   ├─ /twilio/*    webhook TwiML + status callback (signature check)    │
                         │   └─ /twilio/ws   upgrade WebSocket ──▶ DO CallSession                 │
                         │                                                                        │
                         │  Durable Object PermitScheduler (1 per permit)                         │
                         │   └─ alarm() → buat check → panggil Twilio Calls API                   │
                         │                                                                        │
                         │  Durable Object CallSession (1 per check)                              │
                         │   ├─ pegang WebSocket ConversationRelay                                │
                         │   ├─ state machine percakapan + timer diam                             │
                         │   └─ panggil Gemini (klasifikasi)                                      │
                         │                                                                        │
                         │  D1 (SQLite): permits, checks, turns, escalations, events              │
                         └────────────────────────────────────────────────────────────────────────┘
                                   │ REST (Calls API)          ▲ webhook / wss
                                   ▼                           │
                         ┌─────────────────── Twilio ───────────────────┐
                         │ Programmable Voice + ConversationRelay        │
                         │  STT: Deepgram nova-3-general (default id-ID) │
                         │  TTS: ElevenLabs/Google (id-ID)               │
                         └───────────────────────────────────────────────┘
                                   │ PSTN
                                   ▼
                         HP fire watcher / HP supervisor
```

### 2.1 Kenapa komponen ini
| Keputusan | Alternatif | Alasan memilih |
|---|---|---|
| Cloudflare Workers | Node di Render/Railway free | Tidak ada cold start (webhook Twilio sensitif terhadap timeout), gratis, Bara sudah pakai Cloudflare dan wrangler, deploy bisa dari sandbox cloud. |
| Durable Object untuk sesi call | WebSocket langsung di Worker | DO memberi instance tunggal yang stateful per call (timer diam, state machine, reconnect). |
| DO alarm untuk penjadwal | Cron Trigger | Cron minimal per menit dan global. Alarm per permit lebih presisi dan terisolasi. |
| D1 | KV, DO storage saja | Query relasional untuk dashboard & laporan. |
| Hono | itty-router, raw fetch | Router kecil, dukung JSX server-side untuk dashboard tanpa build frontend terpisah. |
| Gemini free tier | OpenAI, Claude API berbayar | Sesuai preferensi tanpa modal API berbayar. Volume rendah. |
| ConversationRelay | Media Streams + STT/TTS sendiri | STT, TTS, barge-in, DTMF sudah ditangani Twilio. Sesuai fokus hackathon. |

**[VERIFIKASI-08]** Durable Objects (SQLite-backed) tersedia di Workers Free plan beserta batasnya. D1 free tier.

## 3. Stack

| Lapisan | Teknologi | Catatan |
|---|---|---|
| Bahasa | TypeScript (strict) | |
| Runtime | Cloudflare Workers + Durable Objects | `compatibility_date` terbaru saat setup, `nodejs_compat` flag |
| Router & UI | Hono + Hono JSX | Dashboard server-rendered, CSS minimal satu file |
| Database | Cloudflare D1 | Migrasi via `wrangler d1 migrations` |
| Validasi input | Zod | Semua body API dan payload Twilio |
| LLM | Gemini API (`generateContent`, JSON schema output) | Model dari env `GEMINI_MODEL` **[VERIFIKASI-09]** |
| Telephony | Twilio REST (fetch langsung, tanpa SDK) | SDK Node Twilio kurang cocok di Workers. Calls API + validasi signature ditulis manual dengan WebCrypto. |
| Tes | Vitest + `@cloudflare/vitest-pool-workers` | Plus skrip simulator ConversationRelay (§11.4) |
| Package manager | pnpm | Sama dengan repo portfolio |
| Deploy | `wrangler deploy --env staging` / `--env production` | Dijalankan dari sandbox cloud |

### 3.1 Struktur repo

```
firewatch-line/
├─ docs/                  PRD.md, SPEC.md, DEMO_SCRIPT.md
├─ migrations/            0001_init.sql, ...
├─ src/
│  ├─ index.ts            entry Worker, export DO classes
│  ├─ env.ts              tipe Env + validasi env
│  ├─ routes/
│  │  ├─ api.ts           /api/*
│  │  ├─ twilio.ts        /twilio/* (TwiML, callbacks, ws upgrade)
│  │  └─ ui.tsx           dashboard & laporan
│  ├─ do/
│  │  ├─ permit-scheduler.ts
│  │  └─ call-session.ts
│  ├─ domain/
│  │  ├─ schedule.ts      hitung jadwal check (pure)
│  │  ├─ dialog.ts        state machine percakapan (pure)
│  │  ├─ classify.ts      aturan kata kunci + gabung hasil LLM (pure)
│  │  └─ scripts.ts       template kalimat agent (Bahasa Indonesia)
│  ├─ integrations/
│  │  ├─ twilio.ts        createCall, validateSignature, twiml builders
│  │  └─ gemini.ts        classifyUtterance
│  ├─ db/
│  │  ├─ repo.ts          query D1
│  │  └─ events.ts        appendEvent
│  └─ lib/                time (WIB), ids, mask phone, hmac
├─ test/
│  ├─ unit/               schedule, dialog, classify, signature
│  ├─ eval/               utterances.id.json + runner
│  └─ sim/                relay-simulator.ts
├─ wrangler.jsonc
├─ package.json
└─ README.md
```

## 4. Konfigurasi dan secret

| Nama | Jenis | Contoh / keterangan |
|---|---|---|
| `PUBLIC_BASE_URL` | var | `https://firewatch.<akun>.workers.dev`, dipakai untuk membangun URL webhook dan memvalidasi signature |
| `TWILIO_ACCOUNT_SID` | secret | `AC...` |
| `TWILIO_API_KEY_SID` / `TWILIO_API_KEY_SECRET` | secret | Untuk REST call. API key bisa dicabut tanpa mengganti auth token. |
| `TWILIO_AUTH_TOKEN` | secret | Hanya untuk validasi `X-Twilio-Signature` |
| `TWILIO_FROM_NUMBER` | var | Nomor Twilio E.164 |
| `GEMINI_API_KEY` | secret | |
| `GEMINI_MODEL` | var | Model Flash terbaru di free tier **[VERIFIKASI-09]** |
| `ADMIN_TOKEN` | secret | ≥ 32 karakter acak, untuk dashboard & API |
| `WS_TOKEN_SECRET` | secret | HMAC untuk token sekali pakai di URL WebSocket |
| `DEMO_MODE` | var | `true` mengizinkan interval/durasi dalam menit kecil dan tombol "check sekarang" |
| `TTS_PROVIDER` / `TTS_VOICE` | var | Kosong = default Twilio untuk `id-ID` |

Secret di-set dengan `wrangler secret put`. Tidak ada secret di repo atau log.

## 5. Skema data (D1)

Waktu disimpan sebagai epoch milidetik UTC (`INTEGER`). Tampilan dikonversi ke `Asia/Jakarta`. ID memakai prefix + ULID (`pmt_`, `chk_`, `esc_`, `evt_`, `trn_`).

```sql
-- migrations/0001_init.sql

CREATE TABLE permits (
  id                TEXT PRIMARY KEY,
  location          TEXT NOT NULL,             -- "Area Pump House B, Lt.2"
  work_type         TEXT NOT NULL,             -- "Pengelasan", "Gerinda", "Cutting"
  watcher_name      TEXT NOT NULL,
  watcher_phone     TEXT NOT NULL,             -- E.164, mis. +62812...
  supervisor_name   TEXT NOT NULL,
  supervisor_phone  TEXT NOT NULL,
  work_end_at       INTEGER NOT NULL,          -- jam hot work selesai
  watch_minutes     INTEGER NOT NULL,          -- durasi pengawasan setelah kerja
  interval_minutes  INTEGER NOT NULL,
  consent_at        INTEGER NOT NULL,          -- watcher setuju ditelepon & dicatat
  status            TEXT NOT NULL CHECK (status IN
                      ('SCHEDULED','ACTIVE','ESCALATED','CLOSED','CANCELLED')),
  created_at        INTEGER NOT NULL,
  closed_at         INTEGER
);

CREATE TABLE checks (
  id              TEXT PRIMARY KEY,
  permit_id       TEXT NOT NULL REFERENCES permits(id),
  seq             INTEGER NOT NULL,            -- 1,2,3...
  kind            TEXT NOT NULL CHECK (kind IN ('ROUTINE','FINAL')),
  scheduled_at    INTEGER NOT NULL,
  attempt         INTEGER NOT NULL DEFAULT 1,  -- 1 atau 2 (retry)
  call_sid        TEXT,
  status          TEXT NOT NULL CHECK (status IN
                    ('PENDING','CALLING','IN_PROGRESS','SAFE','HAZARD',
                     'NONCOMPLIANT','NO_RESPONSE','FAILED','SKIPPED')),
  answered_via    TEXT CHECK (answered_via IN ('SPEECH','DTMF')),
  started_at      INTEGER,
  ended_at        INTEGER,
  UNIQUE (permit_id, seq, attempt)
);
CREATE INDEX idx_checks_permit ON checks(permit_id, seq);

CREATE TABLE turns (
  id          TEXT PRIMARY KEY,
  check_id    TEXT NOT NULL REFERENCES checks(id),
  role        TEXT NOT NULL CHECK (role IN ('agent','watcher','system')),
  step        TEXT NOT NULL,                   -- Q_CONDITION, Q_PRESENCE, ...
  text        TEXT,                            -- transkrip / ucapan agent
  dtmf        TEXT,
  label       TEXT,                            -- hasil klasifikasi
  latency_ms  INTEGER,                         -- prompt diterima → token pertama
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_turns_check ON turns(check_id, created_at);

CREATE TABLE escalations (
  id            TEXT PRIMARY KEY,
  permit_id     TEXT NOT NULL REFERENCES permits(id),
  check_id      TEXT REFERENCES checks(id),
  reason        TEXT NOT NULL CHECK (reason IN
                  ('HAZARD','NO_RESPONSE','NONCOMPLIANT','CALL_FAILED')),
  mode          TEXT NOT NULL CHECK (mode IN ('LIVE_BRIDGE','ALERT_CALL')),
  target_phone  TEXT NOT NULL,
  call_sid      TEXT,
  attempt       INTEGER NOT NULL DEFAULT 1,
  ack_status    TEXT NOT NULL CHECK (ack_status IN
                  ('PENDING','ACKED','BRIDGED','NO_ACK','FAILED')),
  created_at    INTEGER NOT NULL,
  acked_at      INTEGER
);

CREATE TABLE events (                          -- append-only audit log
  id          TEXT PRIMARY KEY,
  permit_id   TEXT NOT NULL,
  check_id    TEXT,
  type        TEXT NOT NULL,                   -- lihat daftar di bawah
  payload     TEXT NOT NULL DEFAULT '{}',      -- JSON, tanpa nomor HP lengkap
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_events_permit ON events(permit_id, created_at);
```

Tipe event: `PERMIT_CREATED`, `PERMIT_ACTIVATED`, `PERMIT_CANCELLED`, `PERMIT_CLOSED`, `CHECK_SCHEDULED`, `CALL_INITIATED`, `CALL_STATUS`, `SESSION_STARTED`, `UTTERANCE`, `DTMF`, `CLASSIFIED`, `LLM_FALLBACK`, `HAZARD_DETECTED`, `NO_RESPONSE`, `CHECK_RESULT`, `ESCALATION_CREATED`, `ESCALATION_DIAL_STARTED`, `ESCALATION_ACKED`, `ESCALATION_FAILED`, `WS_RECONNECT`, `ERROR`.

Aturan: kode aplikasi hanya melakukan `INSERT` ke `events`. Tidak ada `UPDATE`/`DELETE` dan tidak ada endpoint untuk itu.

### 5.1 Transisi status

Permit:
```
SCHEDULED ──(waktu check pertama)──▶ ACTIVE ──(check final SAFE)──▶ CLOSED
    │                                   │
    │                                   ├──(eskalasi)──▶ ESCALATED ──(check berikut SAFE)──▶ ACTIVE
    └──(cancel)──▶ CANCELLED ◀──────────┘
```
Permit `ESCALATED` tetap menjalankan jadwal check. Permit tidak bisa `CLOSED` selama ada eskalasi berstatus `PENDING` atau `NO_ACK`. Dalam kondisi itu, check final dijadwalkan ulang +interval.

Check: `PENDING → CALLING → IN_PROGRESS → {SAFE | HAZARD | NONCOMPLIANT | NO_RESPONSE}` atau `CALLING → FAILED` (no-answer/busy/failed). Transisi hanya maju. Update memakai `WHERE status IN (...)` supaya callback ganda dari Twilio tidak merusak data (idempoten).

## 6. Jadwal check (`domain/schedule.ts`)

Input: `work_end_at`, `watch_minutes`, `interval_minutes`.

```
watch_end = work_end_at + watch_minutes
jadwal routine: work_end_at + k*interval, untuk k = 1.. selama < watch_end
jadwal final:   watch_end
```
Contoh produksi: kerja selesai 14.00, pengawasan 60 menit, interval 15 → routine 14.15, 14.30, 14.45 lalu final 15.00.
Contoh demo: pengawasan 6 menit, interval 2 → 2', 4', final 6'.

Aturan:
- Jadwal berpatokan ke jam tetap, bukan ke selesainya call sebelumnya (tidak bergeser).
- Kalau saat alarm masih ada call aktif untuk permit yang sama → check ditandai `SKIPPED` + event, lanjut ke jadwal berikutnya.
- Validasi: `interval_minutes` 10–30 dan `watch_minutes` 30–240 di produksi. Kalau `DEMO_MODE=true`: interval ≥ 1, watch ≥ 2.
- `PermitScheduler.alarm()` hanya menyimpan pointer "jadwal berikutnya". Daftar jadwal dihitung ulang dari data permit (pure function) supaya tahan restart.

## 7. Alur call

### 7.1 Outbound check (urutan lengkap)

```
PermitScheduler.alarm()
  1. INSERT checks (status=PENDING)                      event CHECK_SCHEDULED
  2. POST Twilio Calls API                                event CALL_INITIATED
       To=watcher_phone, From=TWILIO_FROM_NUMBER
       Url=${BASE}/twilio/voice/check?checkId=…  (POST)
       StatusCallback=${BASE}/twilio/status/check?checkId=…
       StatusCallbackEvent=initiated ringing answered completed
       Timeout=25   (detik dering)
  3. UPDATE checks status=CALLING, call_sid
  4. set alarm berikutnya

Twilio menelepon watcher → diangkat
  5. Twilio POST /twilio/voice/check → validasi signature → balas TwiML ConversationRelay (§8.1)
  6. Twilio membuka wss ${BASE}/twilio/ws?checkId=…&t=<token>
     Worker validasi signature + token → forward ke DO CallSession(checkId)
  7. Twilio kirim "setup" → CallSession: status IN_PROGRESS, event SESSION_STARTED
  8. welcomeGreeting diputar (sapaan + pertanyaan 1)
  9. Percakapan (§7.2)
 10. CallSession kirim {"type":"end","handoffData":"{…}"}
 11. Twilio POST /twilio/connect-action → TwiML lanjutan: <Hangup/> atau <Dial> supervisor (§7.4)
 12. Status callback "completed" → finalisasi check kalau belum final
```

Kalau status callback berisi `no-answer`, `busy`, `failed`, atau `canceled` sebelum sesi dimulai:
- `attempt = 1` → check status `FAILED`, buat check baru `attempt = 2` dengan jadwal +60 detik (alarm khusus retry).
- `attempt = 2` → check `FAILED`, buat eskalasi `NO_RESPONSE` mode `ALERT_CALL` (§7.5).

Sesi yang berakhir dengan `NO_RESPONSE` (diangkat tapi tidak ada jawaban jelas) diperlakukan sama dengan panggilan tidak diangkat: retry sekali, lalu eskalasi.

**[VERIFIKASI-04]** Di akun trial, Twilio memutar pesan trial dan meminta penerima menekan tombol sebelum TwiML dijalankan. Ini mengganggu UX dan bisa memicu DTMF palsu. Uji dan catat perilakunya.

### 7.2 State machine percakapan (`domain/dialog.ts`)

Fungsi pure: `next(state, input) → { state, actions[] }`. `input` berupa `prompt | dtmf | silenceTimeout | classified | interrupt | llmError`. `actions` berupa `say(text)`, `classify(text, step)`, `startSilenceTimer(ms)`, `end(handoff)`, `log(...)`. CallSession hanya mengeksekusi actions. Dengan begitu seluruh logika bisa dites tanpa Twilio.

```
            ┌───────────────┐
 setup ───▶ │  Q_CONDITION  │  "Ada asap, bara, api, atau bau gosong di area?"
            └──────┬────────┘
     SAFE          │        HAZARD / dtmf 2 / dtmf 9 / aturan darurat
   ┌───────────────┤──────────────────────────────────────────────┐
   ▼               │ UNCLEAR (1x) → ulangi pertanyaan             ▼
┌──────────────┐   │ UNCLEAR (2x) → DTMF_ONLY                ┌──────────────┐
│  Q_PRESENCE  │   │ QUESTION → jawab singkat, ulangi Q      │ HAZARD_HANDOFF│
└──────┬───────┘   │ diam (2x) → NO_RESPONSE_END             └──────┬───────┘
       │ "Anda masih di lokasi dan APAR ada di dekat Anda?"          │ ucapkan template handoff
  YES  │  NO → NONCOMPLIANT (eskalasi ALERT_CALL, tidak darurat)      │ end(handoff HAZARD)
       ▼                                                             ▼
┌──────────────┐  (khusus kind=FINAL)                          connect-action → <Dial>
│ Q_FINAL_SWEEP│  "Area sekitar, sisi balik dinding, dan lantai bawah sudah dicek?"
└──────┬───────┘   YES → CLOSING · NO/UNCLEAR → perlakukan sebagai NONCOMPLIANT
       ▼
┌──────────────┐  "Terima kasih, tercatat aman jam 14.30. Pengecekan berikutnya 14.45."
│   CLOSING    │  end(handoff SAFE)
└──────────────┘
```

Detail:
- **Batas langkah:** maksimal 8 giliran watcher per call. Kalau terlampaui → `NO_RESPONSE_END`. Mencegah loop.
- **Timer diam:** setelah agent selesai mengirim token terakhir, mulai timer `estimasiDurasiTTS(text) + 7000 ms` (estimasi ±14 karakter/detik). Timeout pertama → ulangi pertanyaan dengan tambahan "Tekan 1 kalau aman, 2 kalau ada masalah." Timeout kedua → `NO_RESPONSE_END`. Timer dibatalkan begitu ada `prompt` atau `dtmf`. Ini perlu karena ConversationRelay tidak mengirim `prompt` kalau penelepon diam **[TERKONFIRMASI DOCS]**.
- **DTMF_ONLY:** agent bilang "Suara kurang jelas. Tekan 1 kalau aman, 2 kalau ada masalah, 9 kalau darurat." Input suara tetap dicek terhadap aturan darurat, tapi tidak lagi dikirim ke LLM.
- **QUESTION (N-01):** kalau LLM menandai ucapan sebagai pertanyaan, agent menjawab dari konteks permit (sisa menit, nama supervisor), lalu mengulangi pertanyaan aktif. Jawaban LLM dibatasi ≤ 25 kata dan tidak boleh memuat instruksi keselamatan. Kalau validasi gagal, gunakan template "Maaf, saya hanya bisa bantu pengecekan. Untuk hal lain hubungi supervisor."
- **Interrupt:** saat menerima `interrupt`, catat `utteranceUntilInterrupt` di turns. Tidak ada aksi lain karena prompt berikutnya akan datang.

### 7.3 DTMF fallback

Mapping berlaku di semua state:

| Tombol | Q_CONDITION | Q_PRESENCE / Q_FINAL_SWEEP | Semua state |
|---|---|---|---|
| `1` | AMAN | YA | |
| `2` | ADA MASALAH → HAZARD_HANDOFF | TIDAK → NONCOMPLIANT | |
| `9` | | | DARURAT → HAZARD_HANDOFF langsung |
| `0` | | | Ulangi pertanyaan |
| lainnya | | | Abaikan + catat |

Konfigurasi yang diperlukan: `dtmfDetection="true"` **[TERKONFIRMASI DOCS]**. Supaya tombol yang ditekan saat agent bicara tetap terkirim, set `reportInputDuringAgentSpeech="any"` (default-nya sekarang `none`) **[TERKONFIRMASI DOCS]**. Interaksinya dengan `interruptible` dijelaskan di docs **[VERIFIKASI-11]**. Uji: tekan 1 di tengah sapaan → harus tercatat dan agent lanjut.

### 7.4 Eskalasi bahaya (LIVE_BRIDGE)

1. Pemicu: label `HAZARD` (gabungan aturan + LLM), DTMF `2` di Q_CONDITION, atau DTMF `9`.
2. CallSession langsung:
   - `INSERT escalations (reason=HAZARD, mode=LIVE_BRIDGE, ack_status=PENDING)`, event `HAZARD_DETECTED`.
   - Kirim template (tidak bisa disela, `interruptible=false`): *"Baik, saya sambungkan ke supervisor {nama} sekarang. Kalau kondisi membahayakan, menjauh dari api, bunyikan alarm, dan ikuti prosedur darurat site."*
   - Kirim `{"type":"end","handoffData":"{\"reason\":\"HAZARD\",\"checkId\":\"…\",\"escId\":\"…\"}"}` **[TERKONFIRMASI DOCS]**.
3. `/twilio/connect-action` menerima `HandoffData` **[TERKONFIRMASI DOCS]**, lalu membalas:
   ```xml
   <Response>
     <Dial callerId="+1TWILIO" timeout="20" action="${BASE}/twilio/dial-action?escId=…">
       <Number>+62SUPERVISOR</Number>
     </Dial>
   </Response>
   ```
   Event `ESCALATION_DIAL_STARTED`.
4. `/twilio/dial-action`: `DialCallStatus=completed` → eskalasi `BRIDGED`. Selain itu → eskalasi `FAILED`, putar *"Supervisor tidak menjawab. Segera hubungi nomor darurat site."*, lalu `<Hangup/>`. Buat eskalasi kedua `ALERT_CALL` ke supervisor (retry 1x).
5. Permit → `ESCALATED`. Check → `HAZARD`.

Opsional untuk demo: supervisor mendengar *whisper* sebelum tersambung (`<Number url="…/twilio/whisper?escId=…">` yang memutar ringkasan "Fire watcher {nama} melaporkan bahaya di {lokasi}"). **[VERIFIKASI-13]** Atribut `url` di `<Number>` untuk whisper.

### 7.5 Eskalasi tidak ada respons / noncompliant (ALERT_CALL)

1. Calls API ke `supervisor_phone`, `Url=${BASE}/twilio/escalation/voice?escId=…`, `StatusCallback=…/twilio/status/escalation?escId=…`, `Timeout=25`.
2. TwiML (cukup `<Say>`/`<Gather>`, tanpa ConversationRelay supaya lebih murah dan sederhana):
   ```xml
   <Response>
     <Gather input="dtmf" numDigits="1" timeout="8" action="${BASE}/twilio/escalation/gather?escId=…">
       <Say language="id-ID" voice="Google.id-ID-Standard-A">
         Peringatan FireWatch. Fire watcher Budi tidak merespons pengecekan ke-2 di Area Pump House B.
         Pengecekan terakhir yang aman jam 14.15. Tekan 1 untuk konfirmasi Anda akan mengecek langsung.
       </Say>
     </Gather>
     <Say language="id-ID" voice="Google.id-ID-Standard-A">Tidak ada konfirmasi. Kami akan menelepon ulang.</Say>
   </Response>
   ```
   **[VERIFIKASI-14]** Format nama voice Google untuk `<Say>` (`Google.id-ID-…`). Docs TTS mencantumkan `id-ID-Standard-A..D`, `id-ID-Wavenet-A..D`, dan `id-ID-Chirp3-HD-*`.
3. `/twilio/escalation/gather`: `Digits=1` → `ACKED`, event `ESCALATION_ACKED`, `<Say>Terima kasih, tercatat.</Say>`.
4. Tidak ada ack atau tidak diangkat → retry 1x setelah 60 detik → tetap gagal → `NO_ACK`. Dashboard menampilkan banner merah. (N-02: telepon kontak cadangan.)

Isi pesan `NONCOMPLIANT`: "...melaporkan tidak berada di lokasi / APAR tidak tersedia...".

### 7.6 Reconnect WebSocket

`applicationReconnect="true"` **[TERKONFIRMASI DOCS]**. Setup ulang datang dengan `connectionType="reconnect"`. Karena DO CallSession bersifat per `checkId`, state masih ada di memori/storage DO. Lanjutkan dari state terakhir, catat event `WS_RECONNECT`, dan ulangi pertanyaan aktif. Simpan state ke `ctx.storage` setiap transisi supaya tahan kalau DO di-evict.

## 8. Integrasi Twilio

### 8.1 TwiML ConversationRelay untuk check

```xml
<Response>
  <Connect action="${BASE}/twilio/connect-action?checkId=${checkId}">
    <ConversationRelay
      url="wss://${HOST}/twilio/ws?checkId=${checkId}&amp;t=${wsToken}"
      language="id-ID"
      welcomeGreeting="Halo ${watcherName}, ini asisten otomatis FireWatch untuk izin kerja panas di ${location}. Pengecekan ke-${seq}. Apakah ada asap, bara, api, atau bau gosong di area? Jawab langsung, atau tekan 1 kalau aman, 2 kalau ada masalah."
      welcomeGreetingInterruptible="any"
      interruptible="any"
      reportInputDuringAgentSpeech="any"
      dtmfDetection="true"
      speechTimeout="auto"
      applicationReconnect="true"
      hints="asap,bara,api,gosong,APAR,aman,percikan,las,gerinda,panas,kebakaran">
      <Parameter name="checkId" value="${checkId}"/>
    </ConversationRelay>
  </Connect>
</Response>
```

Catatan:
- `language="id-ID"` saja sudah memakai default Twilio untuk bahasa itu: TTS ElevenLabs voice `1k39YpzqXZn52BgyLyGO`, STT Deepgram `nova-3-general` **[TERKONFIRMASI DOCS, tabel default voice settings]**. Alternatif TTS: `ttsProvider="Google"` dengan voice `id-ID-Chirp3-HD-*` atau `id-ID-Wavenet-*`. Pilih lewat tes dengar di T-09.
- Kombinasi provider/voice yang tidak valid membuat sesi gagal dengan error 64101 yang dilaporkan ke `action` URL **[TERKONFIRMASI DOCS]**. Handler `connect-action` harus mencatat `ErrorCode` dan menandai check `FAILED` lalu retry.
- Semua nilai dinamis di-escape XML (`&`, `<`, `>`, `"`, `'`). Nama dan lokasi berasal dari input admin. Builder TwiML wajib memakai fungsi `xmlEscape()` untuk setiap atribut.
- Nomor HP tidak dimasukkan ke TwiML atau `Parameter`.
- `speechTimeout` menerima `auto` atau 600–5000 ms **[TERKONFIRMASI DOCS]**. Mulai dengan `auto`, lalu tuning (mis. 1200) kalau jeda terasa lambat.
- **[VERIFIKASI-15]** Biaya ConversationRelay per menit dan apakah sudah tercakup credit promo. **[VERIFIKASI-16]** Kewajiban menerima *AI/ML Features Addendum* di Twilio Console sebelum ConversationRelay bisa dipakai.

### 8.2 Pesan WebSocket yang ditangani **[TERKONFIRMASI DOCS]**

Masuk dari Twilio:

| `type` | Field yang dipakai | Aksi |
|---|---|---|
| `setup` | `callSid`, `customParameters.checkId`, `connectionType` | Inisialisasi/restore state, cocokkan `checkId` dengan URL |
| `prompt` | `voicePrompt`, `last`, `lang` | Proses hanya kalau `last=true`. Catat turn, jalankan klasifikasi. |
| `dtmf` | `digit` | Map sesuai §7.3 |
| `interrupt` | `utteranceUntilInterrupt`, `durationUntilInterruptMs` | Catat |
| `error` | `description` | Event `ERROR`. Kalau berulang → `end` dengan reason `ERROR`. |
| `info` | | Abaikan (kecuali debugging) |

Keluar ke Twilio:

| `type` | Pemakaian |
|---|---|
| `text` | `{type:"text", token, last:true, interruptible}`. Kalimat agent pendek dan dikirim utuh dalam satu token karena berasal dari template. Template keselamatan dikirim dengan `interruptible:false`. |
| `end` | `handoffData` string JSON `{reason, checkId, escId?}` dengan `reason ∈ SAFE, HAZARD, NONCOMPLIANT, NO_RESPONSE, ERROR` |

Aturan: jangan pernah mengirim pesan yang tidak valid. Sepuluh pesan tidak dikenali berturut-turut menutup koneksi (1007) **[TERKONFIRMASI DOCS]**. Semua pesan keluar dibangun lewat fungsi bertipe.

### 8.3 Calls API

```
POST https://api.twilio.com/2010-04-01/Accounts/{AccountSid}/Calls.json
Authorization: Basic base64(API_KEY_SID:API_KEY_SECRET)
Content-Type: application/x-www-form-urlencoded

To, From, Url, Method=POST, StatusCallback, StatusCallbackMethod=POST,
StatusCallbackEvent (diulang per event), Timeout=25
```
Kalau Twilio membalas 4xx → check `FAILED` + event `ERROR` (tanpa retry untuk 400/401/403/404, karena itu error konfigurasi). Kalau 5xx/timeout → retry 1x setelah 5 detik.

**[VERIFIKASI-06]** Indonesia harus diaktifkan di *Voice Geographic Permissions*. **[VERIFIKASI-07]** Tarif per menit ke ponsel Indonesia dari nomor US.

### 8.4 Validasi `X-Twilio-Signature`

Algoritma webhook Twilio: `base64(HMAC-SHA1(AUTH_TOKEN, url + Σ(key+value untuk param POST, urut berdasarkan key)))`, dibandingkan secara constant-time.
- `url` = `PUBLIC_BASE_URL` + path + query persis seperti yang dikirim ke Twilio. Jangan membangun ulang dari `request.url` kalau ada kemungkinan host/scheme berbeda.
- Untuk handshake WebSocket: Twilio menyertakan `X-Twilio-Signature` di request handshake dan memakai mekanisme yang sama **[TERKONFIRMASI DOCS]**. Request ini tidak punya body. **[VERIFIKASI-17]** Apakah URL yang ditandatangani memakai skema `wss://` atau `https://`. Implementasi: coba keduanya, terima kalau salah satu cocok, dan catat bentuk mana yang cocok saat tes pertama, lalu kunci ke bentuk itu.
- Unit test memakai contoh vektor dari dokumentasi *Twilio webhook security*.

## 9. Klasifikasi (`domain/classify.ts` + `integrations/gemini.ts`)

### 9.1 Aturan darurat (jalan duluan, tanpa jaringan)

```
EMERGENCY = /\b(kebakaran|terbakar|tolong|darurat|api (nya )?(besar|membesar|menyala|nyala)|meledak)\b/i
HAZARD_HINT = /\b(asap|bara|api|gosong|panas banget|percikan|berasap|ngebul)\b/i
NEGATION sebelum kata kunci dalam ≤ 2 kata: (nggak|ngga|gak|ga|enggak|tidak|tak|ndak|belum|bukan)
```
- `EMERGENCY` tanpa negasi → `HAZARD` final. LLM tidak dipanggil, langsung handoff.
- `HAZARD_HINT` tanpa negasi → kandidat `HAZARD`, digabung dengan hasil LLM.

### 9.2 LLM

Request ke `models/${GEMINI_MODEL}:generateContent` dengan `responseMimeType: "application/json"` dan `responseSchema`:

```json
{
  "type": "object",
  "properties": {
    "label":   { "type": "string", "enum": ["SAFE","HAZARD","UNCLEAR","QUESTION","YES","NO"] },
    "evidence":{ "type": "string" },
    "reply":   { "type": "string" }
  },
  "required": ["label","evidence"]
}
```

System prompt (ringkas, detailnya di kode):
- Peran: pengklasifikasi jawaban fire watcher. Konteks: `step` (pertanyaan yang sedang ditanyakan) dan teks ucapan.
- Label yang valid per step: Q_CONDITION → SAFE/HAZARD/UNCLEAR/QUESTION. Q_PRESENCE dan Q_FINAL_SWEEP → YES/NO/UNCLEAR/QUESTION.
- Kalau ragu antara SAFE dan HAZARD → HAZARD. Kalau ucapan tidak menjawab pertanyaan → UNCLEAR.
- `reply` hanya diisi untuk QUESTION, ≤ 25 kata, tanpa instruksi keselamatan.
- Data yang dikirim: teks ucapan, step, sisa menit, nama supervisor. **Tidak** termasuk nomor HP, nama watcher, atau lokasi.

Timeout 2500 ms (AbortController). Error, timeout, atau JSON tidak valid → `LLM_FALLBACK` → state `DTMF_ONLY`.

### 9.3 Penggabungan

| Aturan | LLM | Hasil |
|---|---|---|
| EMERGENCY | (tidak dipanggil) | HAZARD |
| HAZARD_HINT | HAZARD | HAZARD |
| HAZARD_HINT | SAFE | **UNCLEAR** → ulangi dengan pertanyaan konfirmasi: "Maksudnya ada asap atau tidak? Tekan 1 kalau aman, 2 kalau ada." |
| HAZARD_HINT | UNCLEAR/QUESTION | UNCLEAR |
| tidak ada | apa pun | hasil LLM |
| apa pun | error/timeout | DTMF_ONLY |

Contoh: "nggak ada asap" → aturan: negasi, tidak cocok → LLM: SAFE → SAFE. "Ada asap dikit dari balik dinding" → aturan: HAZARD_HINT → LLM: HAZARD → HAZARD.

## 10. Endpoint

Semua respons JSON memakai `{ ok: boolean, data?, error? }`. Error tidak membocorkan stack trace.

### 10.1 Admin (header `Authorization: Bearer ${ADMIN_TOKEN}` atau cookie `fw_admin` yang di-set setelah login token)

| Method | Path | Body / query | Keterangan |
|---|---|---|---|
| POST | `/api/permits` | `{location, workType, watcherName, watcherPhone, supervisorName, supervisorPhone, workEndAt, watchMinutes, intervalMinutes, consent:true}` | Validasi Zod. Nomor wajib E.164 (`^\+[1-9]\d{7,14}$`). Membuat permit + memulai PermitScheduler. |
| GET | `/api/permits` | `?status=` | Daftar permit, nomor tersamar |
| GET | `/api/permits/:id` | | Permit + checks + turns + escalations |
| POST | `/api/permits/:id/cancel` | | Hapus alarm, status CANCELLED |
| POST | `/api/permits/:id/check-now` | | Hanya saat `DEMO_MODE=true` |
| GET | `/api/permits/:id/events` | | Audit log mentah |

### 10.2 UI (HTML, auth sama)

| Path | Isi |
|---|---|
| `GET /login` / `POST /login` | Input admin token → cookie `HttpOnly; Secure; SameSite=Strict` |
| `GET /` | Daftar permit aktif: kartu dengan warna status, check terakhir, check berikutnya. Auto-refresh 10 detik (meta refresh atau fetch polling). |
| `GET /permits/new` | Form buat permit (mobile-first) |
| `GET /permits/:id` | Timeline check + transkrip + eskalasi |
| `GET /permits/:id/report` | Versi cetak (CSS `@media print`) |

### 10.3 Twilio (validasi signature wajib, tanpa auth admin)

| Method | Path | Fungsi |
|---|---|---|
| POST | `/twilio/voice/check?checkId=` | TwiML ConversationRelay (§8.1) |
| GET | `/twilio/ws?checkId=&t=` | Upgrade WebSocket → DO CallSession |
| POST | `/twilio/connect-action?checkId=` | Baca `HandoffData`/`ErrorCode` → `<Dial>` atau `<Hangup/>` |
| POST | `/twilio/dial-action?escId=` | Hasil bridge ke supervisor |
| POST | `/twilio/whisper?escId=` | (opsional) ringkasan untuk supervisor sebelum tersambung |
| POST | `/twilio/status/check?checkId=` | Status callback call watcher |
| POST | `/twilio/escalation/voice?escId=` | TwiML `<Gather>` alert |
| POST | `/twilio/escalation/gather?escId=` | Hasil tekan tombol |
| POST | `/twilio/status/escalation?escId=` | Status callback call supervisor |

### 10.4 Lainnya
`GET /health` → `{ok:true, version}` tanpa auth.

## 11. Keamanan

| Area | Kontrol |
|---|---|
| Webhook Twilio | Validasi `X-Twilio-Signature` di semua `/twilio/*`. Gagal → 403 + event `ERROR` (tanpa isi body). |
| WebSocket | Signature handshake + token `t = base64url(HMAC-SHA256(WS_TOKEN_SECRET, checkId + "." + exp))` dengan `exp` 10 menit. Tolak kalau `checkId` di setup tidak cocok dengan URL. Tolak kalau check tidak berstatus CALLING/IN_PROGRESS. |
| Admin | Token ≥ 32 karakter, perbandingan constant-time, cookie HttpOnly/Secure/SameSite=Strict. Rate limit login: 5 kali gagal/10 menit per IP (simpan di DO atau pakai Cloudflare rate limiting rule). |
| Input | Zod di semua body. Panjang `location`/nama ≤ 80 karakter. TwiML lewat `xmlEscape()`. HTML lewat escaping bawaan Hono JSX. Query D1 selalu `prepare().bind()`, tidak pernah string concat. |
| Penyalahgunaan sebagai mesin telepon | Hanya admin yang bisa membuat permit. Batas 5 permit aktif dan 60 call/hari (counter di D1). Nomor tujuan hanya `+62` dan nomor terverifikasi di daftar allowlist env `ALLOWED_PREFIXES` (default `+62`). |
| Data pribadi | Nomor HP disamarkan di UI & log (`+62812****789`). Nama/nomor tidak dikirim ke LLM. `consent_at` wajib. Agent memperkenalkan diri sebagai asisten otomatis di kalimat pertama. **[VERIFIKASI-10]** Kebijakan data Gemini free tier. |
| Secret | Hanya di `wrangler secret`. `.dev.vars` di `.gitignore`. Logger menolak field bernama `*token*`, `*secret*`, `*phone*`. |
| Audit | `events` append-only. Tidak ada endpoint edit/hapus. |
| Header | `Content-Security-Policy: default-src 'self'`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` untuk halaman UI. |

## 12. Rencana tes

### 12.1 Unit (Vitest, tanpa jaringan)
- `schedule.ts`: jadwal produksi & demo, batas validasi, jadwal tidak bergeser, final ditunda kalau ada eskalasi terbuka.
- `dialog.ts`: setiap transisi pada §7.2/§7.3, termasuk diam 2x, UNCLEAR 2x, DTMF 9 dari setiap state, batas 8 giliran, reconnect di tengah state.
- `classify.ts`: aturan darurat + negasi + tabel penggabungan §9.3.
- `twilio.ts`: validasi signature dengan vektor resmi, `xmlEscape`, TwiML builder menghasilkan XML valid (parse balik).
- Status transitions idempoten: callback `completed` dua kali tidak mengubah hasil.

### 12.2 Integrasi (`@cloudflare/vitest-pool-workers`, D1 lokal, Twilio & Gemini di-mock dengan `fetchMock`)
- POST permit → alarm terjadwal → alarm dijalankan → Calls API dipanggil dengan parameter benar.
- Status callback `no-answer` 2x → eskalasi ALERT_CALL dibuat.
- Request `/twilio/*` tanpa signature → 403.
- Admin endpoint tanpa token → 401.

### 12.3 Eval klasifikasi (`test/eval/utterances.id.json`)
Minimal 60 contoh dengan label yang diharapkan per step, mencakup:
- Aman dengan negasi: "nggak ada asap", "aman, gak ada apa-apa", "belum ada bara".
- Aman gaya santai: "aman bang", "clear", "oke aman jaya".
- Bahaya: "ada asap dikit", "kayak bau gosong", "ada bara di lantai", "kebakaran!", "apinya nyala lagi".
- Ambigu: "hah?", "bentar", "lagi di toilet", "saya rasa sih aman tapi ada bau".
- Pertanyaan: "berapa lama lagi?", "supervisornya siapa?".
- Hasil STT yang rusak (simulasi): "a man", "ngga a da asap".

Runner memanggil Gemini sungguhan (manual, bukan di CI). Lulus kalau: **0 kasus HAZARD → SAFE** dan akurasi ≥ 90%. Hasil disimpan di `test/eval/results-YYYYMMDD.json` untuk ditunjukkan di README.

### 12.4 Simulator ConversationRelay (`test/sim/relay-simulator.ts`)
Skrip Node yang membuka WebSocket ke staging (dengan token tes, signature dilewati hanya saat `env=staging` + header rahasia `X-Sim-Key`), mengirim `setup` → `prompt`/`dtmf` sesuai skenario, dan memverifikasi pesan `text`/`end` yang diterima. Ini memungkinkan tes percakapan tanpa biaya telepon. Skenario: aman-suara, aman-DTMF, bahaya-suara, darurat-9, diam, unclear-2x, LLM-timeout (paksa via header).

Mode bypass ini **mati** di production (dicek di kode berdasarkan `ENVIRONMENT`).

### 12.5 Matriks tes call nyata (staging, HP sungguhan)

| # | Skenario | Hasil yang diharapkan |
|---|---|---|
| C-01 | Angkat, jawab "aman nggak ada asap", "iya masih di sini" | Check SAFE, durasi ≤ 45 detik |
| C-02 | Angkat, tekan 1, tekan 1 | SAFE via DTMF |
| C-03 | Tekan 1 di tengah sapaan | Tercatat, lanjut ke Q_PRESENCE |
| C-04 | Bilang "ada asap dari balik dinding" | Template handoff, supervisor berdering ≤ 10 detik |
| C-05 | Tekan 9 kapan saja | Langsung handoff |
| C-06 | Angkat lalu diam | 2x reprompt → NO_RESPONSE → retry 60 detik |
| C-07 | Tolak panggilan 2x | ALERT_CALL ke supervisor, tekan 1 → ACKED |
| C-08 | Supervisor tidak angkat saat bridge | Pesan fallback ke watcher, ALERT_CALL dibuat |
| C-09 | Area bising (putar suara mesin/gerinda dari HP lain) | Minimal jatuh ke DTMF_ONLY, tidak pernah salah SAFE |
| C-10 | Check final dijawab aman | Permit CLOSED, laporan lengkap |
| C-11 | Jawab "nggak di lokasi" di Q_PRESENCE | NONCOMPLIANT + ALERT_CALL |

Catat CallSid, hasil, dan latensi di `docs/TEST_LOG.md`.

### 12.6 Budget tes
Estimasi kasar: 11 skenario × 3 putaran × ±1,5 menit (watcher + supervisor) ≈ 50 menit call, ditambah rekaman demo ±20 menit. Hitung ulang setelah tarif di **[VERIFIKASI-07]** dan **[VERIFIKASI-15]** diketahui.

## 13. Task breakdown (urutan pengerjaan)

Setiap task punya kriteria selesai yang bisa dicek agent. Jangan mulai task berikutnya sebelum kriteria terpenuhi dan di-commit. Commit message: `T-xx: <ringkas>`.

| ID | Task | Bergantung pada | Kriteria selesai |
|---|---|---|---|
| **T-00** | Verifikasi rules & akun: isi semua item §14 yang bisa dicek sekarang (rules Devpost, trial vs upgrade, geo permission Indonesia, tarif, AI addendum, Gemini model & limit, DO di free plan) | – | `docs/VERIFICATION.md` berisi status tiap item + sumber. Tidak ada blocker eligibility. |
| **T-01** | Scaffold repo: pnpm, TypeScript strict, Hono, wrangler.jsonc (env `staging` & `production`, binding D1 + 2 DO), Vitest, lint | T-00 | `pnpm test` dan `pnpm typecheck` hijau. `GET /health` jalan di staging. |
| **T-02** | Setup akun & secret: nomor Twilio, API key, verifikasi nomor tes, secret di staging | T-01 | `wrangler secret list --env staging` menampilkan semua secret §4. |
| **T-03** | Migrasi D1 `0001_init.sql` + `db/repo.ts` + `db/events.ts` | T-01 | Migrasi jalan di lokal & staging. Unit test repo untuk insert/get permit & append event. |
| **T-04** | `domain/schedule.ts` + unit test | T-01 | Semua kasus §12.1 schedule lulus. |
| **T-05** | API permit (`/api/permits*`) + auth admin + Zod | T-03 | Tes integrasi: create/list/get/cancel, 401 tanpa token, 400 untuk nomor bukan E.164. |
| **T-06** | `integrations/twilio.ts`: `createCall`, `validateSignature`, `xmlEscape`, TwiML builders + unit test | T-01 | Tes vektor signature lulus. TwiML hasil builder lolos parse XML. |
| **T-07** | PermitScheduler DO: alarm → check → Calls API. Endpoint `/twilio/voice/check` sementara membalas `<Say>` statis. Status callback. | T-04, T-05, T-06 | **Panggilan nyata pertama**: buat permit demo → HP berdering → mendengar `<Say>`. Status check tercatat CALLING → selesai. Hasil trial-message dicatat (VERIFIKASI-04). |
| **T-08** | CallSession DO + `/twilio/ws` upgrade + TwiML ConversationRelay. Echo bot: ulangi ucapan watcher. | T-07 | Telepon nyata: agent menyapa dalam Bahasa Indonesia, mengulang ucapan. Turns tercatat. Bentuk URL signature WS tercatat (VERIFIKASI-17). |
| **T-09** | `domain/dialog.ts` (state machine) + `domain/scripts.ts` + unit test lengkap. Pilih voice TTS lewat tes dengar. | T-08 | Semua tes dialog lulus. Telepon nyata C-01 & C-02 lulus (klasifikasi sementara pakai aturan sederhana). |
| **T-10** | DTMF + timer diam + DTMF_ONLY | T-09 | C-02, C-03, C-05, C-06 lulus. |
| **T-11** | `domain/classify.ts` + `integrations/gemini.ts` + penggabungan + fallback | T-09 | Unit test §12.1 classify lulus. Eval set v1 (≥ 30 contoh) jalan: 0 false SAFE. |
| **T-12** | Eskalasi LIVE_BRIDGE: connect-action, dial-action, (opsional) whisper | T-11 | C-04, C-08 lulus. Waktu ke dering supervisor ≤ 10 detik (dari log). |
| **T-13** | Eskalasi ALERT_CALL: retry, Gather, ack, NO_ACK | T-07 | C-07, C-11 lulus. |
| **T-14** | Dashboard: login, daftar permit, form buat permit, detail timeline | T-05 | Bisa dipakai dari Chrome Android 360px tanpa scroll horizontal. Status berubah warna dalam ≤ 10 detik setelah check selesai. |
| **T-15** | Laporan cetak + check final + penutupan permit | T-12, T-13, T-14 | C-10 lulus. Laporan bisa di-"Save as PDF" dari Chrome Android. Skenario Definition of Done PRD §8.1 lulus end-to-end. **Tag `mvp-done`.** |
| **T-16** | Simulator ConversationRelay + tes integrasi lengkap | T-12 | Semua skenario §12.4 lulus otomatis di staging. |
| **T-17** | Eval set lengkap (≥ 60) + tuning prompt/hints/speechTimeout | T-11 | 0 false SAFE, akurasi ≥ 90%, hasil disimpan. Latensi p50 ≤ 1,5 detik. |
| **T-18** | Hardening keamanan (§11): rate limit, batas call harian, allowlist prefix, header, masking log. Matriks C-01..C-11 lengkap di production. N-01 kalau waktu cukup. | T-15 | Checklist §11 semuanya tercentang di `docs/SECURITY_CHECKLIST.md`. `TEST_LOG.md` lengkap. |
| **T-19** | Submission: README (masalah, arsitektur, cara jalan, hasil eval), `DEMO_SCRIPT.md`, rekam video, isi halaman Devpost | T-18 | Semua syarat submission di VERIFICATION.md terpenuhi. Submit ≤ 24 Jan 2027. |

Jalur kritis: T-00 → T-01 → T-03/T-04/T-06 → T-07 → T-08 → T-09 → T-11 → T-12 → T-15. T-13 dan T-14 bisa paralel setelah T-07/T-05.

## 14. Daftar verifikasi

| ID | Yang dicek | Sumber | Dampak kalau salah |
|---|---|---|---|
| VERIFIKASI-01 | Durasi fire watch setelah hot work (OSHA 1910.252, NFPA 51B edisi terbaru) + rujukan Permenaker | Teks standar/regulasi | Klaim di pitch salah. Default `watch_minutes`. |
| VERIFIKASI-02 | Rules Devpost: eligibility Indonesia, syarat proyek baru/dibangun selama periode, produk Twilio wajib, larangan tertentu | twilio.devpost.com/rules | Diskualifikasi |
| VERIFIKASI-03 | Kriteria penilaian, kategori hadiah, syarat video (durasi, platform), repo publik, akses juri ke demo | twilio.devpost.com | Fokus effort salah |
| VERIFIKASI-04 | Batasan akun trial (hanya nomor terverifikasi, pesan trial + tekan tombol) dan apakah credit promo bisa dipakai setelah upgrade | Twilio Console / docs trial | Demo terganggu |
| VERIFIKASI-05 | Cara klaim dan cakupan credit $25 | Halaman hackathon | Budget |
| VERIFIKASI-06 | Voice Geographic Permissions untuk Indonesia | Twilio Console | Call ke +62 diblokir |
| VERIFIKASI-07 | Tarif per menit call keluar ke ponsel Indonesia | twilio.com/voice/pricing | Budget |
| VERIFIKASI-08 | Durable Objects + D1 di Workers Free plan, batas request & durasi | Cloudflare docs | Arsitektur harus diganti |
| VERIFIKASI-09 | Nama model Gemini yang tersedia di free tier + rate limit | ai.google.dev | Klasifikasi gagal |
| VERIFIKASI-10 | Kebijakan penggunaan data Gemini free tier | Gemini API terms | Privasi |
| VERIFIKASI-11 | Interaksi `interruptible` × `reportInputDuringAgentSpeech` untuk DTMF saat agent bicara | Docs ConversationRelay (bagian "Interaction between...") + tes C-03 | DTMF hilang |
| VERIFIKASI-12 | Registrasi sender SMS ke Indonesia | Twilio docs SMS guidelines Indonesia | Hanya untuk N-05 |
| VERIFIKASI-13 | `<Number url=…>` untuk whisper ke supervisor | Docs TwiML `<Number>` | Fitur opsional |
| VERIFIKASI-14 | Format nama voice Google `id-ID` di `<Say>` | Docs TTS | Pesan alert gagal diputar |
| VERIFIKASI-15 | Biaya ConversationRelay per menit | Twilio pricing | Budget |
| VERIFIKASI-16 | Keharusan menerima AI/ML Features Addendum di Console | Docs onboarding ConversationRelay | Sesi gagal 64110/64101 |
| VERIFIKASI-17 | Bentuk URL (`wss://` vs `https://`) yang dipakai dalam signature handshake WebSocket | Tes nyata + docs webhook security | Semua koneksi WS ditolak |

## 15. Referensi
- [TwiML `<ConversationRelay>`](https://www.twilio.com/docs/voice/twiml/connect/conversationrelay): atribut, `<Parameter>`, `action` callback, `HandoffData`
- [ConversationRelay WebSocket messages](https://www.twilio.com/docs/voice/conversationrelay/websocket-messages): `setup`, `prompt`, `dtmf`, `interrupt`, `text`, `end`, error codes, reconnect
- [ConversationRelay voice configuration](https://www.twilio.com/docs/voice/conversationrelay/voice-configuration): default `id-ID`
- [ConversationRelay onboarding](https://www.twilio.com/docs/voice/conversationrelay/onboarding): signature di handshake WebSocket
- [Twilio TTS voices](https://www.twilio.com/docs/voice/twiml/say/text-speech)
- [Hackathon rules](https://twilio.devpost.com/rules)
