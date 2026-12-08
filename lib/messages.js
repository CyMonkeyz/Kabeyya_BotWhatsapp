'use strict';

const DEFAULT_BOT_SETTINGS = Object.freeze({
  PRODUCT_CATEGORY_CAPTION: 'Balas angka kategori untuk melihat daftar produk yang ready.',
  BOT_START_TEMPLATE: '',
  BOT_PRODUCT_EMPTY_TEXT: 'Belum ada produk aktif di kategori ini. Cek kategori lain yuk!',
  BOT_PRODUCT_DETAIL_FOOTER: 'Balas angka jumlah (contoh: 1) untuk langsung checkout, atau 0 untuk kembali.',
  BOT_ORDER_SUMMARY_FOOTER: 'Cek lagi detail pesananmu sebelum bayar ya.',
  BOT_PAYMENT_QRIS_TEXT: 'Scan QRIS dan transfer sesuai nominal pas sebelum batas waktu habis ya.',
  BOT_PAYMENT_SALDO_TEXT: 'Pakai saldo dompet biar langsung beres tanpa kode unik.',
  BOT_VOUCHER_PROMPT_TEXT: 'Ketik kode voucher kamu, atau ketik batal untuk kembali.',
  BOT_SALDO_CONFIRM_TEXT: 'Balas *YA* untuk bayar pakai saldo, atau *BATAL* untuk membatalkan.',
  BOT_HISTORY_TEMPLATE: 'Balas nomor transaksi untuk melihat struk, data akun, atau order ulang.',
  BOT_ACCOUNT_TEMPLATE: 'Balas nomor pilihan nominal atau ketik nominal top up langsung (min. Rp1.000).',
  BOT_QRIS_EXPIRED_TEXT: 'Waktu QRIS sudah habis. Buat pesanan baru kalau mau lanjut ya.',
  BOT_TOPUP_TEXT: 'Ketik nominal top up yang kamu mau (angka saja tanpa titik/koma, min. 1000).',
  BOT_VOUCHER_INVALID_TEXT: 'Kode vouchernya belum bisa dipakai. Cek lagi kodenya atau lanjut tanpa voucher ya.',
  BOT_DELIVERY_HEADER: 'Pesanan Berhasil',
  BOT_DELIVERY_TERMS: 'Simpan data akunnya baik-baik ya. Kalau ada kendala, ketik *garansi* untuk format laporan ke Admin.',
  BOT_ERROR_GENERAL: 'Maaf, lagi ada kendala sebentar. Tenang, data transaksimu tetap aman kok — ketik *menu* untuk kembali ke Menu Utama.',
  BOT_FLASHSALE_CAPTION: 'Promo terbatas sedang berjalan! Balas nomor produk sebelum kuota habis.',
  BOT_FLASHSALE_EMPTY_TEXT: 'Belum ada flash sale yang aktif sekarang. Pantau terus ya!',
  BOT_FLASHSALE_EXPIRED_TEXT: 'Yah, flash sale ini sudah berakhir atau kuotanya habis.',
  MAINTENANCE_MODE: 'false',
  MAINTENANCE_MESSAGE: 'Toko lagi istirahat sebentar buat restock & beres-beres sistem. Tunggu sebentar ya!',
  WA_LOG_GROUP: '',
  WA_TESTIMONI_GROUP: '',
  OWNER_CONTACT_URL: '',
});

const BOT_COPY = Object.freeze({
  ownerOnly: '🔐 *Khusus Owner*\nMaaf, perintah ini hanya bisa dipakai oleh owner toko.',
  unknown: '💡 *Perintah tidak dikenali*\nKetik *menu* untuk membuka Menu Utama, atau *cari <nama produk>* untuk mencari produk.',
  cancelled: '✅ *Oke, dibatalkan*\nKamu sudah kembali ke Menu Utama. Ketik *menu* untuk melihat daftar menu.',
  missingFlow: '⚠️ *Sesi sudah lewat*\nSilakan ketik *menu* untuk memilih produk lagi ya.',
  temporaryError: '⚠️ *Lagi ada gangguan sebentar*\nTenang, data transaksimu aman. Coba lagi atau ketik *menu* ya.',
});

function orderGuide(botName = 'KABEYYA B2B') {
  const title = String(botName || 'KABEYYA B2B').toUpperCase();
  return [
    `💡 *CARA ORDER DI ${title}*`,
    `_Gampang banget — ikuti 5 langkah berikut ya:_`,
    '',
    `*1️⃣ Pilih Produk*`,
    `Ketik *menu* lalu pilih *1* (Kategori), *2* (Stok Ready), *3* (Flash Sale), *4* (Populer), atau langsung ketik *cari <nama>* / *beli <kode>*.`,
    '',
    `*2️⃣ Masukkan Jumlah*`,
    `Setelah detail produk muncul, balas angka jumlah yang ingin dibeli (contoh: \`1\` atau \`3\`). Beli banyak otomatis dapat *Harga Grosir* bila tersedia!`,
    '',
    `*3️⃣ Voucher & Metode Bayar*`,
    `Di halaman checkout, kamu bisa pasang voucher (*voucher KODE*), lalu pilih bayar pakai *1 (QRIS)* atau *2 (Saldo Dompet)*.`,
    '',
    `*4️⃣ Scan & Bayar Nominal Pas*`,
    `Untuk QRIS, scan gambar QRIS yang dikirim bot dan transfer *persis sesuai Total Bayar* sebelum batas waktu habis.`,
    '',
    `*5️⃣ Akun Otomatis Terkirim*`,
    `Begitu pembayaran masuk (±5–15 detik), data akun otomatis langsung dikirim ke chat ini.`,
    '',
    `📱 *Catatan Pembayaran QRIS:*`,
    `• Nominal bisa memiliki *kode unik (Rp1–99)* agar verifikasi berjalan otomatis.`,
    `• Ketik *cek* untuk mengecek status pembayaran manual.`,
    `• *Jangan ketik batal* bila kamu sudah terlanjur transfer!`,
    '',
    `❓ *Perintah Cepat:*`,
    `• \`menu\` — Menu Utama`,
    `• \`produk\` — Daftar Kategori`,
    `• \`stok\` — Stok Ready Saat Ini`,
    `• \`flashsale\` — Promo Flash Sale`,
    `• \`cari <kata>\` — Cari Produk`,
    `• \`beli <kode> [qty]\` — Checkout Cepat`,
    `• \`saldo\` / \`topup\` — Dompet & Isi Saldo`,
    `• \`riwayat\` — Riwayat Transaksi`,
    `• \`batal\` — Batalkan Sesi Aktif`,
  ].join('\n');
}

module.exports = { DEFAULT_BOT_SETTINGS, BOT_COPY, orderGuide };
