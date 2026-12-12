# 🍓 PANDUAN LENGKAP OWNER — Kabeyya Bot WhatsApp

Dokumen ini adalah buku panduan resmi dan menyeluruh khusus untuk **Owner / Admin Toko** yang menjelaskan seluruh arsitektur, perintah bot (Grup & DM/CP), alur verifikasi & transaksi, kebijakan keamanan pembayaran, hingga seluruh menu **Website Admin Panel**.

---

## 1. Arsitektur Ekosistem: Grup-First vs Chat Pribadi (CP/DM)

Bot ini dirancang agar **Grup Resmi Toko tetap ramai, interaktif, dan membangun trust**, sementara **data sensitif & pembayaran tetap 100% privat di Chat Pribadi (CP/DM)**:

| Aktivitas | Lokasi | Penjelasan |
| --- | --- | --- |
| Cek stok, katalog, promo Flash Sale, produk terlaris, cari produk, hitung harga grosir, cek S&K, daftar tunggu restock, mulai order | **Wajib di Grup Utama** | Cukup 1 Grup Utama agar grup tetap hidup & interaktif. Jika member biasa mencoba cek stok / order langsung di DM saat Grup Utama aktif, bot sopan mengarahkan ke Grup Utama. |
| Pendataan & Verifikasi Matematika 1× (member baru) | **CP / DM Bot** | Member baru wajib chat teks apa saja ke CP bot lalu menjawab 1 soal hitung dasar (sekali seumur hidup). |
| Ringkasan Checkout, Voucher, QRIS 12 menit, Bayar Saldo, Input Email/Kredensial, Pengiriman Akun/TMail | **CP / DM Bot (Privat)** | Data akun, password, saldo, voucher, dan QRIS **tidak pernah bocor ke grup**. |
| Notifikasi `@Tag` QRIS Terkirim, Transaksi Berhasil, Pengumuman Restock, & Testimoni Rating | **Grup Utama (Otomatis)** | Saat QRIS terkirim ke CP, order lunas, restock, atau rating bintang dikirim, bot otomatis tampilkan di Grup Utama (tanpa membocorkan data akun/saldo). |
| Detail Transaksi Berhasil & Backup SQLite Terjadwal | **DM Semua Owner (`OWNER_PHONES`)** | Tidak perlu grup log terpisah — detail lengkap tiap transaksi sukses dan file `.sqlite` backup berkala dikirim langsung ke DM pribadi semua Owner. |
| Dompet, Cek Saldo, Top Up Saldo, Riwayat Transaksi, Lihat Ulang Akun, Klaim Garansi, Rating | **CP / DM Bot** | Akses cepat pribadi melalui menu CP (`1–4`) atau perintah teks. |
| Kontrol penuh & Testing Toko (`👑 PANEL OWNER`) | **CP / DM Owner** | Owner tetap bebas mengetes seluruh alur katalog/order di DM tanpa terblokir aturan grup maupun maintenance. |

---

## 2. Setup Awal & Konfigurasi (`.env` & Pterodactyl)

### 2.1 Variabel Lingkungan Penting di `.env`

| Variabel | Contoh / Default | Fungsi |
| --- | --- | --- |
| `OWNER_PHONES` | `6281234567890` | Nomor WA Owner (format `628...`, bisa lebih dari 1 dipisah koma). Mendapat Panel Owner, laporan detail tiap transaksi berhasil, alert payment, dan backup SQLite otomatis via DM. |
| `WA_GROUP_MODE` | `allowlist` | Mode operasi grup: `allowlist` (hanya Grup Utama yang diaktifkan — disarankan), `all` (semua grup), `off` (DM saja). |
| `WA_GROUP_INVITE_URL` | `https://chat.whatsapp.com/...` | Link undangan Grup Utama Resmi. Ditampilkan otomatis kepada non-member atau saat mengarahkan belanja ke grup. |
| `WA_REQUIRE_GROUP_MEMBER` | `true` | Jika `true`, hanya member aktif Grup Utama yang bisa mengakses bot di DM/CP. |
| `WA_REQUIRE_VERIFICATION` | `true` | Jika `true`, member baru wajib chat ke CP & jawab 1 soal matematika simpel sekali seumur hidup. |
| `WA_HUMAN_PACE` | `true` | **Anti-Ban & Anti-Peninjauan**: memberi jeda alami `0,9–1,5 detik` antar pengiriman pesan & efek mengetik halus agar perilaku bot mirip admin manusia (sangat disarankan tetap `true`). |
| `BACKUP_INTERVAL_HOURS` | `6` | Interval backup SQLite otomatis dalam jam (`1–24`). Tersimpan lokal di `Database/Backups/` (retensi 14 hari). |
| `WA_AUTO_SEND_BACKUP` | `true` | Jika `true`, setiap backup SQLite terjadwal otomatis dikirim sebagai dokumen `.sqlite` ke **DM pribadi semua nomor `OWNER_PHONES`** (tidak pernah ke grup; jika > 50 MB dikirim pengingat unduh via Admin Panel). |
| `SHOMERCH_API_KEY` | `shm_live_...` | API Key gateway QRIS SHOMERCH. |
| `SHOMERCH_WEBHOOK_SECRET` | `whsec_...` | Secret HMAC-SHA256 untuk verifikasi pembayaran real-time. Jika kosong, bot otomatis fallback ke polling berkala. |
| `SHOMERCH_QR_EXPIRES_IN` | `720` | Batas waktu QRIS dalam detik (`720` detik = **12 menit**). |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | `admin` / *(kuat min. 8 karakter)* | Login pertama Website Admin Panel (dapat diganti kapan saja di Pengaturan Web). |
| `ADMIN_SESSION_SECRET` | *(32+ karakter acak hex)* | Kunci enkripsi cookie sesi Admin Web. |
| `CREDENTIAL_ENCRYPTION_KEY` | *(32+ karakter acak hex)* | Kunci enkripsi AES-256-GCM untuk data kredensial transaksi di SQLite. |
| `ADMIN_WEB_URL` | `https://panel.domainmu.com` | URL publik Admin Web (wajib `https://` agar webhook SHOMERCH & cookie secure berjalan optimal). |
| `WA_PAIRING_PHONE` | *(opsional)* `628...` | Isi nomor WA bot jika ingin pairing via **8-digit Pairing Code** alih-alih scan QR. |

### 2.2 Langkah Pairing WhatsApp Pertama Kali
1. Pastikan file `.env` sudah terisi lengkap dan jalankan `npm start`.
2. **Via QR Code**: Scan QR di terminal, atau buka gambar `Database/wa_qr.png` jika QR terminal sulit terbaca.
3. **Via 8-Digit Pairing Code**: Isi `WA_PAIRING_PHONE=628...` di `.env`, jalankan `npm start`, lalu masukkan 8 karakter kode di **WhatsApp HP → Perangkat Tertaut → Tautkan dengan nomor telepon**.
4. Jika sesi WA rusak / gagal tersambung ulang, jalankan `npm run wa:reset` (menghapus folder `Database/wa_auth` dengan aman tanpa menyentuh database SQLite) lalu pairing ulang.

### 2.3 Aktivasi 1 Grup Utama Toko
1. Masukkan nomor bot ke **Grup Utama Toko** (cukup 1 grup saja — tidak perlu grup log maupun grup testimoni terpisah).
2. Owner ketik `/enablegroup` langsung di Grup Utama tersebut (atau ketik `/getid` lalu tambahkan JID `...@g.us` di Website Admin Panel → **Database & Pengaturan → Pengaturan Bot → Grup Belanja Resmi Aktif**).
3. Isi link invite grup di `WA_GROUP_INVITE_URL` (via `.env` atau Admin Panel Web).

---

## 3. Daftar Lengkap Perintah Owner

### 3.1 Menu Cepat DM Owner (`👑 PANEL OWNER`)
Saat Owner mengirim `menu` atau `halo` di chat pribadi bot, bot menampilkan **Panel Owner** lengkap beserta ringkasan live (status maintenance, pending QRIS, total stok ready, omzet hari ini, dan antrean review manual):

- **`1–8`**: Akses lengkap seluruh fitur toko (Kategori, Stok Ready, Flash Sale, Populer, Dompet, Riwayat, Cara Order, CS) untuk keperluan simulasi & testing.
- **`9`**: Cek status sistem (`/status`)
- **`10`**: Rekap omzet bulan ini (`/rekap`)
- **`11`**: Kirim file backup SQLite ke DM (`/backup`)
- **`12`**: Aktifkan / Nonaktifkan Mode Maintenance (`/maintenance on|off`)
- **`13`**: Tampilkan link & daftar perintah Admin (`/admin`)
- **`14`**: Lihat antrean tinjauan pembayaran manual (`/review`)

### 3.2 Perintah Slash Owner di DM / CP
| Perintah | Fungsi |
| --- | --- |
| `/admin` | Menampilkan tautan Website Admin Panel dan ringkasan semua perintah Owner. |
| `/status` | Menampilkan status koneksi WA, kesehatan SQLite, Maintenance, SHOMERCH (Webhook/Polling), Mode Grup, jumlah produk/stok, member total & terverifikasi, pending QRIS, antrean review manual, serta omzet hari ini & bulan ini. |
| `/rekap` atau `/rekap YYYY-MM` | Menampilkan total transaksi, total omzet, omzet QRIS, dan omzet Saldo untuk bulan berjalan atau bulan tertentu (mis. `/rekap 2026-12`). |
| `/backup` | Membuat snapshot backup SQLite konsisten (`VACUUM INTO` / online backup) dan langsung mengirim file `.sqlite` sebagai dokumen ke DM Owner. |
| `/maintenance on` / `/maintenance off` | Mengaktifkan atau mematikan mode pemeliharaan toko. Pembeli tidak bisa bertransaksi, sementara Owner tetap bebas mengetes bot. |
| `/review` | Menampilkan daftar pembayaran **terlambat (late payment)** atau **gagal fulfill stok** yang butuh tinjauan manual (maks. 20 terbuka). |
| `/resolve <TRXID>` | Menandai satu antrean review manual sudah selesai ditangani Admin. |
| `/getid` | Menampilkan WA ID dan Chat JID. |

> **🛡️ Anti-Accidental Owner Leak Guard**: Jika Owner tidak sengaja mengetik perintah sensitif (`/status`, `/rekap`, `/backup`, `/maintenance`, `/review`, `/resolve`, `/admin`) di dalam grup publik, bot **otomatis mengalihkan jawabannya ke DM pribadi Owner** sehingga omzet, database, atau data sensitif tidak pernah bocor ke grup!

### 3.3 Perintah Owner Khusus di Grup
| Perintah | Fungsi |
| --- | --- |
| `/getid` | Menampilkan JID Grup (`...@g.us`), pengirim, dan status aktif/nonaktif grup tersebut. |
| `/enablegroup` | Mengaktifkan grup sebagai **Grup Utama Resmi** sekaligus menyegarkan daftar member grup ke cache memori. |
| `/disablegroup` | Menonaktifkan bot belanja di grup tersebut. |
| `/groupstatus` | Mengecek mode grup global, status grup ini, jumlah peserta terdata, status Wajib Member, status Wajib Verifikasi, dan JID grup. |
| `/syncgrup` | Memaksa sinkronisasi ulang daftar peserta Grup Utama (PN + LID) ke cache & SQLite. |
| `/pushstok` | Mengirim papan stok ready terbaru ke grup (mendukung swipe-reply `1` atau `1 beli` dari member). |

> **Catatan**: Fitur mass broadcast (`/bc` / `/broadcast`) sengaja **dinonaktifkan permanen** agar nomor WhatsApp toko aman dari blokir spam.

---

## 4. Daftar Lengkap Perintah Pembeli

### 4.1 Di Grup Resmi (Wajib di Grup)
Di grup, bot menerapkan **Explicit Trigger Guard** sehingga obrolan biasa member tidak pernah diganggu. Bot hanya merespons pesan berawalan `.` / `!` / `/`, mention `@bot`, atau *swipe-reply* ke pesan daftar bot:

| Perintah / Aksi | Fungsi |
| --- | --- |
| `.menu` | Menampilkan panduan cepat menu grup. |
| `.stok` | Menampilkan Papan Stok Ready dikelompokkan per kategori (dengan badge harga grosir). |
| `.produk` | Menampilkan daftar kategori produk aktif. |
| `.flashsale` | Menampilkan promo Flash Sale aktif beserta sisa kuota & countdown. |
| `.populer` | Menampilkan produk terlaris. |
| `.cari <kata>` | Mencari produk berdasarkan nama, kode, atau kategori. |
| `.detail <kode>` | Melihat deskripsi, stok, harga, dan tier grosir suatu produk. |
| `.harga <kode> [qty]` | Kalkulator harga instan termasuk diskon grosir (mis. `.harga NFLX1B 5`). |
| `.snk <kode>` | Melihat syarat & ketentuan garansi suatu produk. |
| `.ingatkan <kode>` | Daftar / matikan pengingat restock (bot akan kabari di Grup & CP saat stok diisi). |
| `.beli <kode> [qty]` | Memulai order di grup → bot mengirim detail/checkout secara privat ke CP pembeli dan mengonfirmasi di grup. |
| **Swipe-Reply angka** (`1`) pada pesan daftar bot | Melihat detail produk / isi kategori pada nomor urut tersebut tanpa mengganggu user lain (multi-user safe). |
| **Swipe-Reply `1 beli`** atau **`1 beli 2`** pada papan stok / kartu restock | Langsung membuka ringkasan checkout produk nomor 1 di CP pembeli! |
| `.saldo` / `.topup [nominal]` / `.riwayat` / `.garansi` | Otomatis dialihkan ke CP pribadi pembeli (privasi penuh). |
| `.caraorder` / `.cs` | Panduan belanja dan kontak CS/Admin. |

### 4.2 Di Chat Pribadi / CP (Privat Pembeli)
Saat Grup Resmi aktif, menu utama CP pembeli tampil ringkas dan rapi:
- **`1`** — 💎 Dompet & Top Up Saldo (`saldo`, `topup 25k`, preset `1–5`)
- **`2`** — 🧾 Riwayat Transaksi & Data Akun (`riwayat` → pilih transaksi → `1` Lihat Akun & TMail, `3` Format Klaim Garansi)
- **`3`** — 💡 Cara Order & FAQ (`caraorder`)
- **`4`** — 💬 Hubungi Admin / CS (`cs`)
- **Melanjutkan Checkout dari Grup**:
  - Di detail produk: balas angka jumlah (mis. `2`) atau cepat `1 qris` / `1 saldo`.
  - Di ringkasan checkout: `1` (QRIS), `2` (Saldo), `3` (Voucher), `4` (Ubah Qty), `b` (Kembali), `0` (Batal).
  - Saat konfirmasi Saldo / Top Up: balas `YA` (berlaku 3 menit) atau `BATAL`.
  - Saat tagihan QRIS aktif: ketik `cek` / `udah bayar` untuk cek manual, atau `batal` → `yakin batal` untuk pembatalan aman 2 langkah.
- **Rating & Testimoni**: setelah transaksi selesai, ketik `rate 5` (angka `1–5`) untuk memberi ulasan terverifikasi (nama pembeli otomatis disamarkan saat dipublikasikan).

---

## 5. Alur Onboarding & Verifikasi Member Baru

1. **Cek Keanggotaan Grup Resmi** (jika `WA_REQUIRE_GROUP_MEMBER=true`):
   - Bot mengecek keanggotaan melalui cache peserta grup (`groupParticipantsCache`, otomatis diperbarui real-time setiap ada member masuk/keluar via `group-participants.update` + penyegaran berkala 5 menit sehingga sangat ringan di server Pterodactyl).
   - Jika belum bergabung di Grup Resmi, bot membalas sopan dengan tautan invite grup (`WA_GROUP_INVITE_URL`).
2. **Pendataan & Verifikasi Matematika 1×** (jika `WA_REQUIRE_VERIFICATION=true`):
   - Member yang baru bergabung cukup mengirim **teks apa saja** (mis. `halo`) ke CP bot → data user otomatis tersimpan di SQLite.
   - Bot mengirim 1 soal matematika sederhana (penjumlahan, pengurangan, atau perkalian kecil seperti `7 + 4`, `15 - 6`, `3 × 4`, berlaku 5 menit).
   - **Anti-Brute-Force**: maksimal 3 kali salah per soal; gagal 2 siklus berturut-turut memicu jeda keamanan 5 menit (tersimpan di SQLite sehingga tetap aman walau server restart).
   - Begitu benar, akun langsung berstatus **Terverifikasi ✅** secara permanen dan bebas menggunakan bot di Grup & CP.
   - *Catatan migrasi*: Member lama yang sebelumnya sudah pernah bertransaksi atau memiliki saldo otomatis ditandai terverifikasi.

---

## 6. Kebijakan Pembayaran Strict & Anti-Abuse

1. **QRIS Berlaku 12 Menit** (`720` detik) dengan kode unik / nominal pas dan bingkai *Strawberry QRIS Frame* yang mudah dipindai.
2. **Reservasi Stok & Voucher Atomik**: Saat QRIS dibuat, stok & voucher langsung dikunci di SQLite sehingga tidak mungkin terjadi oversell atau *double-spend* voucher.
3. **Auto-Revoke Gambar QRIS (*Delete for Everyone*)**: Begitu tagihan **dibatalkan**, **kedaluwarsa**, **gagal**, atau **sudah lunas**, bot otomatis menarik/menghapus pesan gambar QRIS dari chat pembeli agar tidak ter-scan ulang secara tidak sengaja.
4. **Pembatalan 2 Langkah Strict**:
   - Langkah 1 (`batal`): Peringatan tegas agar pembeli yang sudah transfer tidak salah membatalkan.
   - Langkah 2 (`yakin batal`): Bot wajib mengecek status live ke SHOMERCH dan membatalkan secara strict (`ignoreAlreadyFinal: false`). Jika dana ternyata sudah masuk tepat di detik yang sama, pembatalan ditolak dan produk langsung dikirim!
5. **Anti-Spam QRIS**: Pembatasan frekuensi pembuatan QRIS, jeda 20 detik setelah batal, dan batas maksimal pembatalan per jam.
6. **Kebijakan ZERO Auto-Refund (Manual Review Queue)**:
   - Jika pembeli menyimpan screenshot QRIS lama lalu tetap mentransfer setelah tagihan dibatalkan/kedaluwarsa (**Late Payment**), atau terjadi kegagalan fulfill stok yang sangat langka setelah dana masuk:
     - Bot **TIDAK mengirim produk** dan **TIDAK melakukan auto-refund**.
     - Transaksi dicatat aman ke tabel `manual_payment_reviews` sekaligus mengklaim `mutasi_used` (anti proses ganda).
     - Owner langsung menerima **alert darurat di DM** dan notifikasi merah di **Dashboard Admin Panel**.
     - Owner meninjau bukti & nominal melalui `/review` atau Website Admin Panel → **Payment & Review**, lalu menutup antrean dengan `/resolve <TRXID>` atau tombol **Tandai Selesai** setelah ditangani manual.

---

## 7. Panduan Lengkap Website Admin Panel

Akses Website Admin Panel melalui `ADMIN_WEB_URL` (atau `http://IP_SERVER:PORT` sesuai log startup) lalu login dengan username & password admin. *(Login QR sengaja tidak disediakan demi keamanan; pairing WhatsApp dilakukan dari terminal/server.)*

### 7.1 Ringkasan (`Dashboard`)
- **KPI Cards**: Omzet Total (bulan & hari ini), Total Transaksi, Stok Tersedia, User & Saldo Beredar (termasuk jumlah **user terverifikasi**), dan Status Payment Gateway SHOMERCH.
- **Banner Peringatan Review Manual**: Muncul otomatis jika ada pembayaran terlambat / gagal kirim yang menunggu tindakan Admin (klik **Tinjau Sekarang** untuk langsung masuk ke tab Payment & Review).
- **Stok Menipis & Habis**: Daftar produk aktif dengan stok ≤ 3 pcs beserta jumlah user waitlist dan tombol pintas **Restock**.
- **Grafik Omzet 6 Bulan & Metode Pembayaran** + **6 Transaksi Terbaru**.

### 7.2 Bulk Restock (Notifikasi Grup + CP Waitlist)
- Filter produk cepat: **Menipis**, **Habis**, **Waitlist**, atau **Semua**.
- Tempel daftar stok (`email:password` 1 baris per item) atau tarik (*drag & drop*) file `.txt` / `.csv` (maks. 5.000 baris per upload).
- **Preview Validasi**: Mendeteksi otomatis baris kosong, duplikat lokal, dan akun yang sudah ada di database sebelum disimpan.
- **Checkbox Notifikasi Restock**:
  - ✅ *"Beri tahu restock ke Grup WA Resmi & CP user waitlist"* (aktif secara default).
  - Saat dicentang & stok bertambah:
    1. Bot mengirim **1 Kartu Restock ke setiap Grup Belanja Resmi aktif** (member bisa langsung *swipe-reply* `1 beli` pada kartu tersebut!).
    2. Bot mengirim **pesan personal ke CP masing-masing user waitlist** yang sudah terverifikasi & masih menjadi member grup, lengkap dengan *anti-ban throttled queue* (jeda acak **3,5–6 detik**, variasi salam alami, maks. **40 DM/batch**, berjalan di latar belakang bila antrean > 2 user sehingga server ringan & aman dari blokir WA).
  - Jika tidak dicentang, stok tersimpan diam-diam tanpa mengirim notifikasi ke WA.

### 7.3 Produk & Stok
- Tambah, edit, aktif/nonaktifkan, atau hapus produk (produk yang sedang memiliki reservasi QRIS aktif otomatis dilindungi agar tidak terhapus).
- Pengaturan **Harga Grosir (Bulk Tiers)** (1–50 pcs), **S&K Produk**, dan **Akses TMail / OTP** per produk.
- Kelola stok satuan, cari stok, edit/hapus item stok (item yang sedang di-booking QRIS terkunci otomatis), dan **Export `.txt`**.

### 7.4 Kategori
- Tambah, edit, urutkan (*reorder*), atau hapus kategori.
- Atur kebutuhan input kredensial pembeli per kategori (`none`, `email`, atau `email_password`). Data kredensial pembeli disimpan terenkripsi **AES-256-GCM**.

### 7.5 Promo (Voucher & Flash Sale)
- **Voucher**: Buat kode diskon dengan potongan nominal, batas kuota (`limit`), dan cakupan produk (`all` atau kode tertentu). Anti double-spend antar QRIS & Saldo.
- **Flash Sale**: Buat sesi promo terjadwal dengan harga promo, kuota alokasi stok khusus, dan countdown otomatis di bot.

### 7.6 User & Saldo
- Filter pencarian berdasarkan nomor WA / nama, urutan (Terbaru, Saldo Terbesar, Belanja Terbanyak), serta filter **Status Verifikasi** (`Semua` / `Terverifikasi` / `Belum`).
- **Tombol Verifikasi / Reset 1-Klik**: Verifikasi manual user tertentu atau reset status verifikasinya agar mengulang verifikasi matematika.
- **Atur Saldo**: Tambah, kurangi, atau set nominal saldo user dengan **wajib alasan audit** (tercatat di Audit Log).
- **Ikon Riwayat**: Langsung memfilter halaman Transaksi untuk user tersebut.

### 7.7 Transaksi
- Filter lengkap berdasarkan kata kunci (TRX ID, produk, nama, WA), metode bayar (`QRIS`, `Saldo`, `Top Up`), bulan (`YYYY-MM`), atau per user.
- **Export CSV** yang sudah diproteksi dari CSV formula injection.

### 7.8 Database & Pengaturan (3 Tab)
1. **Tab `Database & Log`**:
   - Status kesehatan SQLite (`PRAGMA quick_check` + monitoring ruang disk kosong), ukuran file DB, ringkasan jumlah baris seluruh tabel, daftar tagihan QRIS pending aktif, **30 Log Aktivitas Admin terakhir**, tombol **Backup Server**, dan **Download `.sqlite`**.
2. **Tab `Payment & Review`**:
   - Status API Key SHOMERCH, status Merchant/Plan, Webhook Secret, sisa rate limit, tombol **Tes Koneksi SHOMERCH**, dan **Webhook URL** siap salin.
   - **Antrean Tinjauan Pembayaran Manual**: Menampilkan seluruh late payment / gagal fulfill (filter `Menunggu` / `Semua`) dengan tombol 1-klik **Tandai Selesai**.
3. **Tab `Pengaturan Bot`**:
   - Upload **Banner Utama Bot** (`PNG/JPG/WEBP` maks. 2 MB).
   - Pengaturan Identitas & Grup Utama WA: `BOT_NAME`, `WA_GROUP_INVITE_URL`, `WA_GROUP_MODE`, `CUSTOMER_SERVICE`, `OWNER_CONTACT_URL`, `CHANNEL_STORE`, `ADMIN_WEB_URL`.
   - Pengaturan Keamanan Akses, Backup Owner, & Maintenance: toggle `WA_REQUIRE_GROUP_MEMBER`, `WA_REQUIRE_VERIFICATION`, `WA_AUTO_SEND_BACKUP` (kirim backup SQLite terjadwal ke DM semua Owner), `MAINTENANCE_MODE`, dan teks `MAINTENANCE_MESSAGE`.
   - Kustomisasi template teks bot (langsung aktif tanpa restart server).
   - **Manajemen Grup Belanja Resmi Aktif**: Lihat, tambah (`...@g.us`), atau hapus Grup Utama aktif langsung dari web.
   - **Ubah Password Admin**: Ganti password login Admin Panel dengan aman (min. 8 karakter).

---

## 8. Troubleshooting & Perawatan Ringan (Pterodactyl / VPS)

| Masalah | Solusi Cepat |
| --- | --- |
| Bot tidak merespons di grup | Pastikan Grup Utama sudah diaktifkan via `/enablegroup` (cek dengan `/groupstatus`), `WA_GROUP_MODE` bukan `off`, dan pesan memakai awalan `.` / `!` / `/` atau *swipe-reply* pesan bot. |
| Member grup ditolak sebagai "bukan member" | Minta Owner ketik `/enablegroup` atau `/syncgrup` sekali lagi (memaksa refresh daftar peserta grup) atau tunggu maks. 5 menit untuk sinkronisasi otomatis. Pastikan bot masih berada di dalam grup tersebut. |
| User kesulitan verifikasi matematika | Owner bisa bantu 1-klik **Verifikasi** di Website Admin Panel → **User & Saldo**. |
| WhatsApp terputus terus / error pairing `401 loggedOut` | Hentikan server, jalankan `npm run wa:reset`, lalu `npm start` dan scan QR / masukkan Pairing Code baru. Database transaksi & stok tetap aman. |
| Ada alert `LATE_PAY` atau `MANUAL_REVIEW` | Cek mutasi asli di dashboard SHOMERCH. Setelah selesai ditangani manual (kirim produk manual / tambah saldo manual dengan alasan audit), tutup antrean lewat `/resolve <TRXID>` atau tab **Payment & Review**. |
| Backup & Pemulihan Database | Backup otomatis berjalan tiap `BACKUP_INTERVAL_HOURS` jam ke folder `Database/Backups/` (retensi 14 hari) **dan otomatis dikirim ke DM pribadi semua `OWNER_PHONES`** (selama `WA_AUTO_SEND_BACKUP=true` & ukuran ≤ 50 MB). Anda juga bisa unduh kapan saja lewat `/backup` di DM Owner atau tombol **Download `.sqlite`** di Admin Panel. |
| Cek kesehatan sebelum deploy / update | Jalankan `npm run preflight` di terminal untuk memeriksa syntax, native modules, seluruh unit/integration tests, dan batas ukuran bundle Admin Panel. |

---

## 9. Perlindungan Anti-Peninjauan & Anti-Banned WhatsApp

Bot ini sudah dilengkapi beberapa lapis pelindung otomatis agar nomor WhatsApp toko lebih aman dari **Peninjauan Akun (Review)** maupun **Pemblokiran**:

### 9.1 Proteksi Otomatis di Sistem
1. **Humanized Outgoing Pacer (`WA_HUMAN_PACE=true`)**: Semua pengiriman pesan & penarikan pesan (*delete*) diantrekan serial dengan jeda alami `0,9–1,5 detik` serta sinyal `mengetik...` (*composing → paused*) singkat. Tidak ada lagi pengiriman serentak `0 ms` lintas chat (DM + Grup + Owner) yang sering dideteksi sistem anti-spam WhatsApp.
2. **Anti-Link-Spam untuk Non-Member**: Jika nomor asing (bukan anggota grup) terus mengirim chat ke DM bot, link undangan grup hanya dikirim **maksimal 1× per 10 menit** — sisanya diabaikan diam-diam.
3. **Waitlist DM Anti-Ban Pacing**: Notifikasi restock ke CP user waitlist berjalan lambat dan alami (**3,5–6 detik** per user, variasi salam alami, maksimal **40 DM/batch**), sementara seluruh member grup cukup menerima **1 Kartu Restock** di Grup Utama.
4. **Ketahanan Sesi & Anti-Logout**: Penyimpanan `creds.json` diserialisasi dengan cadangan otomatis `creds.json.bak` (auto-recover bila listrik/panel mati mendadak), jeda warmup grup 5 detik setelah konek, backoff 10 menit bila grup merespons `403 forbidden`, serta tidak ada fitur broadcast massal.

### 9.2 Kebiasaan Wajib Owner Agar Nomor Awet
1. **Gunakan Nomor Matang / Hangatkan Nomor Baru (Warm-Up 3–7 Hari)**: Jangan langsung menautkan nomor kartu SIM baru ke bot lalu dipakai transaksi ramai. Pakai dulu secara manual di HP untuk chat dua arah dengan beberapa kontak/keluarga dan bergabung ke grup selama beberapa hari.
2. **Nomor Bot Jadikan Admin di Grup Utama + Minta Member Simpan Kontak Bot**: Akun yang sering menerima chat dua arah dari orang yang menyimpan nomornya memiliki skor reputasi (*trust score*) jauh lebih tinggi di WhatsApp.
3. **Pastikan HP Utama Tetap Aktif & Online Berkala**: Buka WhatsApp di HP utama minimal beberapa hari sekali dan **jangan** menekan *Keluar* di menu Perangkat Tertaut.
4. **Jangan Menjalankan 2 Bot dengan 1 Nomor Bersamaan**: Hindari menjalankan `npm start` di laptop lokal sambil server Pterodactyl juga aktif memakai nomor yang sama (memicu error `440` dan peninjauan akun).
5. **Hindari Unlink & Relink Berulang dalam Sehari**: Jika akun baru saja selesai dipulihkan dari peninjauan, diamkan 12–24 jam dan pakai chat manual ringan sebelum kembali ditautkan ke server bot.
