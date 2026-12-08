# Schema Contoh Database

File-file ini adalah **contoh struktur** data yang dipakai bot di runtime.
File asli disimpan di `Database/*.json` saat bot jalan (TIDAK di-commit).

Sumber kebenaran sekarang adalah `Database/app.sqlite`. File JSON hanya
dipakai sebagai migrasi awal saat database SQLite baru dibuat (lihat
`migrateLegacyJsonOnce()` di `lib/db.js`).

Kalau Anda migrasi dari instance lama:
1. Salin `Produk.json`, `User.json`, `Trx.json`, `Voucher.json`,
   `MutasiUsed.json` dari instance lama ke `Database/`.
2. Jalankan bot satu kali — migrasi otomatis akan menyalin ke SQLite.
3. Setelah `legacy_json_migrated` ter-set di tabel `settings`, file JSON
   bisa dihapus.
