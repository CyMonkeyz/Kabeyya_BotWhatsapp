# Deployment Produksi Kabeyya Bot WhatsApp

Profil minimum yang disarankan adalah **1–2 vCPU, RAM 1–2 GB**, satu proses Node.js, dan satu database SQLite lokal bersama folder sesi WhatsApp Baileys (`Database/wa_auth/`). **Jangan** menjalankan lebih dari satu instance bot pada folder `wa_auth` dan database SQLite yang sama.

## Sebelum Menjalankan

1. Gunakan Node.js versi yang memenuhi `package.json` (**Node.js 22 LTS** disarankan).
2. Salin `.env.example` menjadi `.env`, isi seluruh kredensial, dan buat `ADMIN_SESSION_SECRET` acak minimal 32 karakter (`node scripts/generate-secret.js`).
3. Letakkan aplikasi, `Database/`, dan `Database/wa_auth/` pada disk lokal persisten, bukan network filesystem.
4. Sisakan sedikitnya 256 MB ruang disk bebas (`MIN_FREE_DISK_MB`).
5. Jalankan `npm install`, lalu verifikasi dengan `npm run preflight`.

## Login WhatsApp Pertama Kali (Baileys)

- **Scan QR di Console / Terminal (Default):**
  Kosongkan `WA_PAIRING_PHONE` di `.env`. Saat bot berjalan, QR Code akan tampil langsung di console. Buka WhatsApp HP → **Perangkat Tertaut** → **Tautkan Perangkat** → scan QR.
- **Pairing Code 8 Digit (Cocok jika console sempit):**
  Isi `WA_PAIRING_PHONE=628xxxxxxxxxx` (nomor HP yang akan dijadikan bot) di `.env`, lalu start server. Kode 8 digit akan tampil di console untuk dimasukkan pada menu **Tautkan dengan nomor telepon**.
- Setelah terhubung, sesi tersimpan otomatis di `Database/wa_auth/`. Pada restart berikutnya bot langsung terhubung tanpa scan ulang.
- Jika WhatsApp ter-logout dari HP (kode `401`), hentikan bot, hapus folder `Database/wa_auth/`, lalu jalankan ulang untuk menautkan perangkat kembali.

## Deployment melalui Pterodactyl

Prasyarat:
- Egg Node.js / Generic dengan image **Node.js 22** (memiliki toolchain native untuk `better-sqlite3`).
- Alokasi port admin (default `3000`, sesuaikan `ADMIN_PORT` dengan port Pterodactyl).
- Upload seluruh repo kecuali `node_modules/`, lalu buat `.env` dari `.env.example`.

| Setting | Nilai |
|---|---|
| Startup command | `npm run start:prod` |
| Docker image | Node.js 22 LTS |
| Port utama | Sesuai alokasi Pterodactyl (`ADMIN_PORT`) |
| Jumlah proses | Satu |
| Memory limit | 700 MB – 2 GB |

Bot WhatsApp (Baileys), Admin Web Panel (Express), scheduler verifikasi pembayaran SHOMERCH, cron backup SQLite, dan database berjalan dalam **satu proses**.

## Supervisor & Reverse Proxy (VPS)

- Jalankan `npm run start:prod` sebagai satu proses via **PM2** atau **systemd** (jangan gunakan cluster mode).
- Jika memakai reverse proxy HTTPS (Nginx/Caddy) untuk Admin Panel & Webhook SHOMERCH:
  - Set `ADMIN_TRUST_PROXY=true`
  - Set `ADMIN_COOKIE_SECURE=true`
  - Isi `ADMIN_WEB_URL=https://domain-admin-anda.com`
  - Isi `SHOMERCH_WEBHOOK_SECRET` dan daftarkan `https://domain-admin-anda.com/api/webhooks/shomerch` di Dashboard SHOMERCH.
- Tanpa domain HTTPS publik, kosongkan `SHOMERCH_WEBHOOK_SECRET` — bot otomatis menggunakan **Smart Polling** (0 request saat idle, default 5 detik saat ada tagihan QRIS aktif).

## Verifikasi Pasca-Start

1. Console menampilkan `[startup] better-sqlite3 native binding siap.`
2. Console menampilkan `[WhatsApp] Terhubung sebagai ...`
3. `GET /api/health` mengembalikan `ready: true` dan `whatsapp.connected: true`.
4. Halaman login Admin Web Panel dapat dibuka.
5. Kirim pesan `menu` ke nomor bot dari chat pribadi → bot membalas banner & Menu Utama.
6. *(Opsional)* Masukkan bot ke Grup Log / Testimoni lalu kirim `/getid` dari nomor Owner untuk menyalin JID grup (`...@g.us`).

## Backup & Pemulihan SQLite

- Backup otomatis mengikuti `BACKUP_INTERVAL_HOURS` (default tiap 6 jam) ke `Database/Backups/` beserta checksum `.sha256`.
- Backup manual tersedia lewat perintah WA `/backup` (owner) atau menu **Database & Pengaturan** di Admin Web Panel.
- Untuk memulihkan: hentikan bot, verifikasi checksum `.sha256`, salin file backup ke path `DB_PATH`, lalu start kembali.

## Troubleshooting

| Masalah | Tindakan |
|---|---|
| QR Code tidak muncul / terpotong di Pterodactyl | Isi `WA_PAIRING_PHONE=628...` di `.env` agar menggunakan Pairing Code 8 digit. |
| Status 401 / Logged Out | Hentikan server, hapus `Database/wa_auth/`, lalu start ulang dan tautkan kembali. |
| `Could not locate the bindings file` (`better-sqlite3`) | Hapus folder `node_modules/` saja (jangan hapus `Database/` atau `.env`), pastikan image Node.js 22, lalu start ulang agar `ensure-native.js` melakukan rebuild. |
| Panel 502 / cookie login gagal | Periksa `ADMIN_PORT`, `ADMIN_WEB_URL`, `ADMIN_TRUST_PROXY`, dan `ADMIN_COOKIE_SECURE`. |
| Bot tidak membalas di grup | Memang hanya chat pribadi yang dilayani untuk belanja; di grup hanya perintah `/getid` dari Owner yang diproses. |
