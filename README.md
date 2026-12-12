# Kabeyya Auto Order — WhatsApp Edition (Baileys)

Bot auto-order produk digital untuk **WhatsApp** menggunakan `@whiskeysockets/baileys` + **Admin Web Panel** (React + Express) + **SQLite (`better-sqlite3`)** + **Payment Gateway QRIS SHOMERCH**.

## Fitur Utama

- **Belanja Interaktif via WhatsApp**: Menu bernomor & perintah cepat (`menu`, `produk`, `stok`, `flashsale`, `populer`, `cari <kata>`, `beli <kode> [qty]`, `saldo`, `topup`, `riwayat`, `help`, `batal`).
- **Pembayaran Otomatis 24 Jam**:
  - **QRIS Otomatis (SHOMERCH)** dengan gambar QRIS berbingkai (`lib/qrisFrame.js`), Smart Polling (0 req/mnt saat idle), serta dukungan Webhook HTTPS opsional.
  - **Dompet & Saldo** untuk checkout instan tanpa kode unik, lengkap dengan fitur Top Up QRIS.
- **Harga Grosir, Voucher & Flash Sale**: Diskon bertingkat otomatis (`bulk_tiers`), kode voucher dengan limit & filter produk, serta kuota & reservasi stok khusus Flash Sale.
- **Pengiriman Akun & Credential**: Format otomatis `Email | Password`, info akses TMail/OTP, S&K garansi, pengumpulan email/password terenkripsi untuk kategori khusus, pengingat restock (*waitlist*), rating & testimoni otomatis.
- **Admin Web Panel Lengkap**: Ringkasan KPI, Bulk Restock (drag & drop `.txt`/`.csv` + notifikasi WA waitlist otomatis), Produk & Stok, Kategori, Promo (Voucher & Flash Sale), User & Saldo, Transaksi + Export CSV, Backup & Download SQLite.
- **Aman untuk Nomor WhatsApp**: Fitur Broadcast dan Force Join dinonaktifkan sepenuhnya untuk meminimalkan risiko blokir akun WhatsApp.

## Quick Start

1. **Install dependencies (Node.js 22 LTS disarankan):**
   ```bash
   npm install
   ```
2. **Buat file `.env` dari contoh:**
   ```bash
   cp .env.example .env
   node scripts/generate-secret.js
   ```
   Isi minimal: `OWNER_PHONES`, `SHOMERCH_API_KEY`, `ADMIN_SESSION_SECRET`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, dan `ADMIN_WEB_URL`.
3. **Jalankan verifikasi preflight:**
   ```bash
   npm run preflight
   ```
4. **Jalankan bot & admin panel:**
   ```bash
   npm run start:prod
   ```
5. **Login WhatsApp (pertama kali):**
   - **Cara 1 (Scan QR di Console):** Biarkan `WA_PAIRING_PHONE` kosong → QR Code muncul di terminal/console Pterodactyl → buka WhatsApp HP → *Perangkat Tertaut* → *Tautkan Perangkat*.
   - **Cara 2 (Pairing Code 8 Digit):** Isi `WA_PAIRING_PHONE=628xxxxxxxxxx` di `.env` → kode 8 digit muncul di console → masukkan di WhatsApp HP → *Tautkan dengan nomor telepon*.

## Perintah Owner di WhatsApp

- `/admin` — Tampilkan URL Admin Web Panel & daftar perintah owner.
- `/status` — Ringkasan status WhatsApp, SHOMERCH, stok, dan omzet.
- `/rekap [YYYY-MM]` — Rekap transaksi & omzet bulanan.
- `/backup` — Buat backup SQLite konsisten dan kirim file `.sqlite` langsung ke chat WA owner.
- `/maintenance on|off` — Aktifkan / nonaktifkan mode pemeliharaan toko.
- `/getid` — Cek JID chat/grup (jalankan di dalam Grup Utama WA, lalu ketik `/enablegroup` untuk mengaktifkan bot di grup tersebut).

Lihat [OWNER_GUIDE.md](./OWNER_GUIDE.md) untuk panduan lengkap Owner & Admin Panel, atau [DEPLOYMENT.md](./DEPLOYMENT.md) untuk deployment di Pterodactyl dan VPS.
