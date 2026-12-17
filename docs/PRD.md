# PRD — FireWatch Line

Versi: 0.1 (draft hackathon) · Tanggal: 17 Des 2026 · Pemilik: Bara (Nur Toha Mubarak)
Target: Twilio Voice AI Hackathon (Devpost)

Penanda: **[VERIFIKASI-xx]** = harus dicek ke rules Devpost atau dokumentasi resmi sebelum diandalkan. Daftar lengkapnya ada di `SPEC.md` bagian 14.

---

## 1. Ringkasan

FireWatch Line adalah voice agent yang menelepon fire watcher secara berkala selama masa pengawasan setelah pekerjaan panas (hot work: las, gerinda, cutting). Agent menanyakan kondisi area lewat suara (Bahasa Indonesia) dengan fallback tombol telepon (DTMF). Jawaban dicatat sebagai audit trail. Kalau ada tanda bahaya, agent langsung menyambungkan watcher ke supervisor. Kalau watcher tidak menjawab, agent menelepon supervisor.

Satu kalimat pitch: *"Fire watch yang bisa dibuktikan: setiap pengecekan tercatat, setiap check-in yang terlewat langsung dieskalasi."*

## 2. Masalah

### 2.1 Konteks lapangan
- Pekerjaan panas menghasilkan percikan dan bara yang bisa memicu kebakaran beberapa menit sampai jam setelah pekerjaan selesai. Karena itu standar umum mewajibkan fire watch berlanjut minimal sekian menit setelah hot work selesai. **[VERIFIKASI-01]** Angka pastinya (umumnya disebut 30 menit di OSHA 1910.252 dan NFPA 51B edisi lama, 60 menit di NFPA 51B edisi terbaru) dan rujukan regulasi Indonesia (Permenaker terkait K3 pengelasan/penanggulangan kebakaran) harus dicek sebelum dikutip di pitch.
- Di lapangan, bukti fire watch biasanya cuma tanda tangan di lembar permit di akhir shift. Tidak ada bukti per interval bahwa pengawasan benar-benar dilakukan.
- Komunikasi via HT tidak tercatat dan bergantung pada supervisor yang sedang sibuk.

### 2.2 Masalah inti
1. **Tidak ada bukti per interval.** Saat insiden, tidak bisa dibuktikan kapan terakhir area dicek dan oleh siapa.
2. **Check-in yang terlewat tidak terdeteksi.** Kalau fire watcher meninggalkan pos, tertidur, atau HP-nya mati, tidak ada yang tahu sampai terlambat.
3. **Eskalasi lambat.** Watcher yang menemukan asap harus mencari kontak supervisor sendiri dalam kondisi panik.

### 2.3 Kenapa lewat telepon, bukan aplikasi
- Tangan pekerja kotor dan bersarung tangan, layar HP susah dipakai.
- Sinyal data di area plant atau basement sering jelek. Panggilan suara biasa lebih andal daripada internet.
- Tidak perlu install aplikasi. HP jadul pun bisa.
- Suara lebih cepat daripada mengisi form.

## 3. Pengguna

| Persona | Peran | Kebutuhan utama | Interaksi dengan sistem |
|---|---|---|---|
| **Fire watcher** (pengguna utama) | Mengawasi area hot work, membawa APAR | Check-in cepat (< 45 detik), bisa jawab dengan suara atau tombol, langsung tersambung ke bantuan saat bahaya | Menerima telepon |
| **Supervisor / pengawas K3** | Penerbit/penanggung jawab permit | Tahu kalau ada masalah tanpa harus terus memantau, bukti pengawasan untuk audit | Menerima telepon eskalasi, membuat permit, melihat dashboard |
| **HSE officer / auditor** (sekunder) | Investigasi dan audit | Riwayat lengkap per permit: jam, jawaban, transkrip, eskalasi | Membaca laporan permit |
| **Juri hackathon** (stakeholder demo) | Menilai | Masalah jelas, demo telepon live berjalan, penggunaan Twilio yang tepat | Menonton video dan mungkin mencoba |

## 4. User story

Format: *Sebagai [persona], saya ingin [aksi], supaya [manfaat].* Kriteria penerimaan (AC) dipakai sebagai dasar tes.

### Fire watcher
- **US-01** Sebagai fire watcher, saya ingin ditelepon otomatis tiap interval, supaya saya tidak perlu mengingat jadwal lapor.
  - AC: Panggilan keluar dalam ±60 detik dari jadwal. Agent menyebut nama saya, lokasi, dan nomor pengecekan.
- **US-02** Sebagai fire watcher, saya ingin menjawab dengan bahasa sehari-hari ("aman bang", "nggak ada asap"), supaya check-in cepat.
  - AC: Jawaban negatif-aman seperti "nggak ada asap" diklasifikasikan sebagai AMAN, bukan BAHAYA.
- **US-03** Sebagai fire watcher di area bising, saya ingin bisa menekan tombol (1 aman, 2 ada masalah, 9 darurat), supaya check-in tetap jalan walau suara saya tidak tertangkap.
  - AC: DTMF diterima kapan pun selama panggilan, termasuk saat agent sedang berbicara.
- **US-04** Sebagai fire watcher yang melihat asap atau bara, saya ingin langsung disambungkan ke supervisor, supaya bantuan datang tanpa saya mencari nomor.
  - AC: Dari ucapan bahaya atau tombol 9 sampai supervisor mulai ditelepon: ≤ 10 detik.
- **US-05** Sebagai fire watcher, saya ingin bisa bertanya "berapa lama lagi?", supaya saya tahu sisa waktu pengawasan.
  - AC: Agent menjawab sisa menit dengan benar dari data permit.

### Supervisor
- **US-06** Sebagai supervisor, saya ingin membuat permit fire watch dalam < 1 menit dari HP, supaya sistem ini praktis di lapangan.
  - AC: Form mobile dengan 7 field. Setelah disimpan, jadwal check langsung terbentuk.
- **US-07** Sebagai supervisor, saya ingin ditelepon kalau watcher tidak menjawab 2 kali berturut-turut, supaya saya bisa mengecek langsung.
  - AC: Panggilan eskalasi menyebut nama watcher, lokasi, dan jam check terakhir yang berhasil. Saya bisa konfirmasi dengan tekan 1.
- **US-08** Sebagai supervisor, saya ingin melihat status semua permit aktif dalam satu layar, supaya saya tahu mana yang bermasalah.
  - AC: Dashboard menampilkan status warna (aman / menunggu / eskalasi), check terakhir, dan check berikutnya.

### HSE officer / auditor
- **US-09** Sebagai auditor, saya ingin laporan per permit berisi timeline lengkap, supaya bukti fire watch bisa dilampirkan ke dokumen permit.
  - AC: Laporan menampilkan semua check (jadwal, jam aktual, hasil, metode jawab, transkrip) dan eskalasi (target, jam, konfirmasi). Halaman bisa dicetak/disimpan PDF dari browser.
- **US-10** Sebagai auditor, saya ingin catatan tidak bisa diubah diam-diam, supaya laporan bisa dipercaya.
  - AC: Tabel event bersifat append-only. Tidak ada endpoint untuk edit atau hapus event.

## 5. Fitur

### 5.1 Fitur inti (MVP, wajib ada saat submit)

| ID | Fitur | User story |
|---|---|---|
| F-01 | Buat permit fire watch (lokasi, jenis pekerjaan, watcher, supervisor, jam selesai kerja, durasi pengawasan, interval) | US-06 |
| F-02 | Penjadwal check otomatis per permit, termasuk check final di akhir masa pengawasan | US-01 |
| F-03 | Panggilan keluar ke watcher dengan voice agent Bahasa Indonesia (Twilio ConversationRelay) | US-01, US-02 |
| F-04 | Alur tanya-jawab terstruktur: kondisi area → kehadiran di lokasi & kesiapan APAR → penutup | US-02 |
| F-05 | Fallback DTMF (1/2/9/0) di setiap pertanyaan | US-03 |
| F-06 | Klasifikasi jawaban (AMAN / BAHAYA / TIDAK JELAS / PERTANYAAN) dengan LLM + aturan darurat berbasis kata kunci, dengan prinsip "ragu = eskalasi" | US-02, US-04 |
| F-07 | Eskalasi bahaya: panggilan watcher langsung disambungkan ke supervisor (`<Dial>`) | US-04 |
| F-08 | Eskalasi tidak ada respons: retry 1x, lalu panggilan ke supervisor dengan konfirmasi tombol 1 | US-07 |
| F-09 | Audit log append-only: setiap call, giliran bicara, DTMF, dan eskalasi tercatat | US-10 |
| F-10 | Dashboard mobile: daftar permit aktif + detail permit/timeline | US-08 |
| F-11 | Laporan permit yang bisa dicetak | US-09 |
| F-12 | Mode demo: interval dan durasi dalam hitungan menit, tombol "check sekarang" | Demo/juri |

### 5.2 Nice-to-have (setelah MVP stabil, urut prioritas)

| ID | Fitur | Alasan ditunda |
|---|---|---|
| N-01 | Jawab pertanyaan bebas watcher (sisa waktu, nomor darurat site) | Nilai demo tinggi tapi tidak kritis. Bisa masuk MVP kalau waktu cukup (lihat US-05). |
| N-02 | Kontak cadangan kalau supervisor tidak konfirmasi | Butuh field tambahan dan alur kedua |
| N-03 | Ringkasan laporan otomatis oleh LLM | Kosmetik |
| N-04 | Mode inbound "lapor temuan" (watcher yang menelepon) | Ide 2 dari brainstorming. Memperluas scope. |
| N-05 | Notifikasi SMS/WhatsApp ringkasan ke supervisor | Pengiriman SMS ke nomor Indonesia butuh registrasi sender **[VERIFIKASI-12]** |
| N-06 | Banyak site / multi-tenant / login per user | Tidak dibutuhkan untuk demo |
| N-07 | Dukungan bahasa daerah / auto language detect (`multi`) | Akurasi belum teruji |
| N-08 | Deteksi akhir bicara agent via event `tokens-played` untuk timer diam yang lebih presisi | Optimasi |

### 5.3 Di luar scope (eksplisit)
- Pengganti sistem permit-to-work resmi perusahaan. FireWatch Line adalah lapisan pengawasan tambahan.
- Pemberian instruksi pemadaman yang detail. Agent hanya menyampaikan pesan generik "ikuti prosedur darurat site" dan menyambungkan ke manusia.
- Integrasi ke alarm kebakaran / sistem fisik.

## 6. Metrik sukses

### 6.1 Metrik produk (diukur dari tes internal)

| Metrik | Target MVP | Cara ukur |
|---|---|---|
| Ketepatan jadwal | ≥ 95% panggilan keluar ≤ 60 detik dari jadwal | `checks.started_at - checks.scheduled_at` |
| Waktu eskalasi bahaya | ≤ 10 detik dari ucapan/tombol sampai supervisor ditelepon | Timestamp event `HAZARD_DETECTED` → `ESCALATION_DIAL_STARTED` |
| Waktu eskalasi tidak ada respons | ≤ 4 menit dari jadwal check pertama yang gagal sampai supervisor ditelepon | Event log |
| False SAFE | **0** ucapan bahaya yang diklasifikasikan AMAN pada eval set | Eval set klasifikasi (SPEC §11.3) |
| Akurasi klasifikasi keseluruhan | ≥ 90% pada eval set | Eval set |
| Latensi respons agent | p50 ≤ 1,5 detik dari `prompt last=true` sampai token pertama dikirim | Log server |
| Durasi check rutin | median ≤ 45 detik | Twilio CallDuration |
| Keberhasilan call end-to-end | ≥ 9 dari 10 call uji selesai dengan status tercatat benar | Matriks tes manual |

### 6.2 Metrik hackathon
- Demo live satu siklus penuh (permit → check aman → check bahaya → handoff ke supervisor → laporan) berjalan tanpa edit video.
- Video demo selesai ≥ 3 hari sebelum deadline. **[VERIFIKASI-03]** Durasi maksimal dan format video wajib.
- Biaya total Twilio selama development ≤ $25 credit. **[VERIFIKASI-05]**

## 7. Risiko dan mitigasi

| # | Risiko | Dampak | Kemungkinan | Mitigasi |
|---|---|---|---|---|
| R-01 | STT Bahasa Indonesia meleset di area bising | Klasifikasi salah, watcher frustrasi | Tinggi | DTMF di setiap pertanyaan. `hints` berisi kosakata K3 (asap, bara, APAR, gosong). Dua kali TIDAK JELAS → minta tombol. |
| R-02 | LLM mengklasifikasikan bahaya sebagai aman (false SAFE) | Kritis: kebakaran terlewat | Sedang | LLM tidak boleh menjadi satu-satunya penentu. Aturan kata kunci darurat dijalankan paralel. Kalau aturan dan LLM berbeda, ambil yang lebih parah. LLM error/timeout → minta tombol. Eval set dengan target 0 false SAFE. |
| R-03 | Akun trial Twilio membatasi panggilan (hanya ke nomor terverifikasi, ada pesan trial di awal) | Demo terganggu | Tinggi | Verifikasi nomor watcher & supervisor demo. Upgrade akun kalau credit promo mengizinkan. **[VERIFIKASI-04]** |
| R-04 | Panggilan ke nomor Indonesia diblokir atau mahal | Tidak bisa demo ke HP Indonesia | Sedang | Aktifkan Indonesia di Voice Geographic Permissions. Cek tarif per menit. Hitung budget call. **[VERIFIKASI-06]** **[VERIFIKASI-07]** |
| R-05 | Nomor penelepon (+1 US) dianggap spam oleh HP watcher | Panggilan tidak diangkat | Sedang | Simpan nomor Twilio sebagai kontak "FireWatch". Agent memperkenalkan diri di kalimat pertama. |
| R-06 | Voicemail/operator "nomor tidak aktif" mengangkat panggilan | Check dianggap berhasil padahal tidak | Sedang | Check hanya AMAN kalau ada jawaban eksplisit (suara atau tombol). Diam/tidak relevan = TIDAK ADA RESPONS. Tidak bergantung pada Answering Machine Detection. |
| R-07 | WebSocket putus di tengah panggilan | Call gagal, status tidak tercatat | Rendah | `applicationReconnect="true"`, state sesi disimpan di Durable Object, status callback menandai FAILED lalu retry. |
| R-08 | Free tier Gemini: kuota ±20 RPD, data dipakai improve produk + human review | Klasifikasi gagal / privasi | Tinggi (terverifikasi) | LLM default mati. Klasifikasi utama berbasis aturan. Gemini hanya untuk demo data sintetis, hanya saat aturan UNCLEAR, dengan kuota harian. Timeout 2,5 detik → fallback DTMF. |
| R-08b | Pengiriman SMS ke Indonesia butuh registrasi sender 3–4 minggu | Fitur N-05 tidak siap | Pasti (terverifikasi) | SMS dikeluarkan dari scope hackathon. Notifikasi supervisor lewat panggilan suara saja. |
| R-09 | Data pribadi (nama, nomor HP, transkrip) bocor atau dipakai untuk training oleh provider free tier | Pelanggaran privasi (UU PDP 27/2022) | Sedang | Nomor HP dan nama tidak dikirim ke LLM. Dashboard dilindungi token. Nomor ditampilkan tersamar. Persetujuan watcher dicatat saat permit dibuat. Demo hanya memakai nomor milik sendiri/teman yang sudah setuju. **[VERIFIKASI-10]** |
| R-10 | Development dari HP: `wrangler dev` (workerd) kemungkinan tidak jalan di Termux Android | Tidak bisa tes lokal dari HP | Tinggi | Development & tes dijalankan di sandbox cloud (Kiro Web, Linux). Deploy ke environment `staging` di Cloudflare untuk tes call nyata. |
| R-11 | Aturan lomba melarang sesuatu (mis. kode yang dibuat sebelum periode, penggunaan produk tertentu) | Diskualifikasi | Rendah | Repo baru dibuat setelah 1 Des 2026, commit history publik. Cek rules sebelum task 1. **[VERIFIKASI-02]** |
| R-12 | Agent dianggap memberi instruksi keselamatan yang salah | Risiko liabilitas | Rendah | Kalimat keselamatan berupa template tetap (bukan buatan LLM), generik, dan selalu menyerahkan ke manusia. |
| R-13 | Scope melebar, waktu habis | Tidak submit | Sedang | MVP dikunci di §8. Nice-to-have hanya dikerjakan setelah tag `mvp-done`. |
| R-14 | Promo credit berakhir 25 Jan, juri mengakses sampai 16 Feb 2027 | Demo live mati saat penjurian | Tinggi | Top-up saldo kecil setelah promo habis. `MAX_CALLS_PER_DAY` rendah. Halaman Devpost menyertakan video live call + instruksi menjalankan simulator gratis (`scripts/smoke-local.sh`) sebagai jalur cadangan. |

## 8. Scope MVP untuk hackathon

### 8.1 Definisi selesai (Definition of Done)
MVP dianggap selesai kalau skenario demo berikut berjalan di environment produksi (Cloudflare) dengan nomor HP sungguhan:

1. Supervisor membuat permit dari dashboard di HP (mode demo: durasi 6 menit, interval 2 menit).
2. Check #1: watcher menjawab "aman, nggak ada asap" → tercatat AMAN.
3. Check #2: watcher diam / tidak mengangkat → retry → supervisor ditelepon, tekan 1 → tercatat ESKALASI TERKONFIRMASI.
4. Check #3: watcher bilang "ada asap dari balik dinding" → agent menyambungkan ke supervisor dalam ≤ 10 detik.
5. Check final dijawab dengan tombol 1 → permit CLOSED.
6. Laporan permit menampilkan seluruh timeline di atas.

### 8.2 Batasan MVP
- Satu tenant, satu admin token. Tanpa sistem login.
- Satu nomor Twilio sebagai penelepon.
- Bahasa: hanya `id-ID`.
- Maksimal 5 permit aktif bersamaan (cukup untuk demo).

### 8.3 Timeline (deadline: 25 Jan 2027 17.00 PT = 26 Jan 2027 ±08.00 WIB)

| Minggu | Tanggal | Target |
|---|---|---|
| 0 | 17–21 Des | Verifikasi rules & setup akun (Twilio, Cloudflare, Gemini). Task T-00 s/d T-02. |
| 1 | 22–28 Des | Fondasi: skema data, API permit, penjadwal, call keluar pertama. T-03 s/d T-07. |
| 2 | 29 Des–4 Jan | Inti percakapan: WebSocket, state machine, DTMF, klasifikasi. T-08 s/d T-11. |
| 3 | 5–11 Jan | Eskalasi + dashboard + laporan. T-12 s/d T-15. **Tag `mvp-done`.** |
| 4 | 12–18 Jan | Hardening: eval set, matriks tes call, keamanan, nice-to-have N-01. T-16 s/d T-18. |
| 5 | 19–22 Jan | Video demo, README, submission draft. T-19. |
| Buffer | 23–25 Jan | Perbaikan darurat saja. Submit paling lambat 24 Jan. |

## 9. Asumsi
- Bara punya minimal dua nomor HP untuk demo (watcher + supervisor), atau satu teman yang bersedia.
- Akses Cloudflare (akun + API token) sudah ada dari deploy portfolio.
- Gemini API key free tier tersedia.
- Twilio credit $25 cukup untuk ±100 menit call development + demo. **[VERIFIKASI-05]** **[VERIFIKASI-07]**

## 10. Pertanyaan terbuka
1. Apakah juri akan mencoba menelepon sendiri? Kalau ya, perlu mode "coba sendiri" yang aman (nomor juri harus terverifikasi di akun trial). **[VERIFIKASI-03]**
2. Interval default untuk produksi: 15 menit? Sesuaikan dengan praktik di site Bara.
3. Apakah boleh merekam video demo di lokasi kerja? Perlu izin perusahaan, atau rekam di area netral.
