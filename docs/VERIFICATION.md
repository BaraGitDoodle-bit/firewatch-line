# Verifikasi (T-00)

Sumber: ringkasan verifikasi Bara, 17 Des 2026 (12 terkonfirmasi, 4 sebagian, 1 belum bisa, tidak ada yang membatalkan desain), ditambah dokumentasi Twilio yang dicek agent di sesi yang sama. Item yang detailnya belum dilaporkan per nomor ditandai **perlu diisi**. Jangan anggap item itu terkonfirmasi.

| ID | Topik | Status | Catatan / dampak ke kode |
|---|---|---|---|
| 01 | Durasi fire watch (OSHA/NFPA/Permenaker) | perlu diisi | Default form produksi 60 menit. Jangan kutip angka di pitch sebelum terisi. |
| 02 | Rules: eligibility | **Terkonfirmasi** | Indonesia eligible. |
| 03 | Penilaian, hadiah, video, repo | **Terkonfirmasi** | Track 1 $7.500/$3.000. Repo publik + lisensi (MIT). Video YouTube publik < 3 menit dengan live call. Akses juri sampai 16 Feb 2027. |
| 04 | Akun trial | **Terkonfirmasi** | ConversationRelay tidak tersedia di trial → upgrade akun adalah prasyarat. |
| 05 | Credit promo $25 | **Terkonfirmasi (dengan risiko)** | Promo berakhir 25 Jan 2027, juri akses sampai 16 Feb → perlu saldo pasca-promo (PRD R-14). |
| 06 | Geo permission Indonesia | perlu diisi | Wajib aktif sebelum call ke +62. Kalau mati, Calls API membalas 4xx → kode: check FAILED, tanpa retry, alert CALL_FAILED. |
| 07 | Tarif ke ponsel Indonesia | perlu diisi | Batas `MAX_CALLS_PER_DAY` default 60. |
| 08 | DO + D1 di Workers Free | **Terkonfirmasi** | SQLite-backed DO + D1 Free cukup. **Hibernation API wajib** → `CallSession` memakai `ctx.acceptWebSocket`, state di storage, timer via alarm. |
| 09 | Model & limit Gemini free tier | **Sebagian** | Kuota kemungkinan ±20 RPD. LLM default mati (`LLM_MODE=off`), kuota harian `LLM_DAILY_LIMIT=15`. |
| 10 | Kebijakan data Gemini free | **Terkonfirmasi (membatasi)** | Data dipakai untuk improve produk + human reviewer → Gemini hanya untuk demo data sintetis (`DEMO_MODE=true`), tanpa nama/nomor/lokasi. |
| 11 | DTMF saat agent bicara | perlu diuji | Belum bisa tanpa call nyata (matriks C-03). |
| 12 | SMS ke Indonesia | **Terkonfirmasi (menunda)** | Registrasi sender 3–4 minggu → SMS keluar dari scope. |
| 13 | `<Number url>` whisper | perlu diisi | Fitur opsional tidak diimplementasikan. |
| 14 | Nama voice Google `<Say>` | perlu diuji | Kode memakai `Google.id-ID-Standard-A` (`SAY_VOICE`). Kalau salah, ganti satu konstanta. |
| 15 | Biaya ConversationRelay | **Terkonfirmasi** | $0.07/menit. |
| 16 | AI/ML Features Addendum | perlu diisi | Kalau belum diterima, sesi gagal; connect-action mencatat ErrorCode dan check FAILED + retry. |
| 17 | Bentuk URL signature WebSocket | **Belum bisa** (butuh call nyata) | Kode menerima `wss://` dan `https://`, lalu mencatat bentuk yang cocok di event `WS_HANDSHAKE.signedForm`. |
| 18 | TTS selesai sebelum `end` diproses (baru) | perlu diuji | Kalimat penutup diputar via `<Say>` di connect-action sebagai pengaman. |
