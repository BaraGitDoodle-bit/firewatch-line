# Demo script (video < 3 menit, live call)

Persiapan: deploy production dengan `DEMO_MODE=true`. Siapkan dua HP: watcher dan supervisor, keduanya milik sendiri atau orang yang sudah setuju. Simpan nomor Twilio sebagai kontak "FireWatch". Layar HP ketiga atau screen-record menampilkan dashboard.

| Waktu | Layar | Narasi (ringkas) |
|---|---|---|
| 0:00–0:20 | Lokasi hot work / ilustrasi | Masalah: bukti fire watch cuma tanda tangan di akhir shift. Check-in terlewat tidak ketahuan. |
| 0:20–0:40 | Dashboard → Permit baru | Supervisor membuat permit dari HP: lokasi, watcher, supervisor, 6 menit, interval 2. |
| 0:40–1:10 | HP watcher berdering | Check #1: "aman, nggak ada asap" → "iya masih di sini". Dashboard berubah hijau. |
| 1:10–1:40 | HP watcher tidak diangkat | Check #2 diulang, lalu HP supervisor berdering: "Budi tidak merespons… tekan 1". Supervisor tekan 1. |
| 1:40–2:15 | HP watcher | Check #3: "ada asap dari balik dinding" → agent langsung menyambungkan ke supervisor. Tunjukkan jeda < 10 detik. |
| 2:15–2:35 | HP watcher | Check final: tekan 1, 1, 1 → permit selesai. |
| 2:35–2:55 | Laporan | Timeline lengkap, transkrip, eskalasi, audit log append-only. "Cetak / Simpan PDF". |

Cadangan kalau saldo Twilio habis saat penjurian: `pnpm smoke` menjalankan semua skenario lewat simulator tanpa biaya (lihat README).
