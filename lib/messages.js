'use strict';

const DEFAULT_BOT_SETTINGS = Object.freeze({
  PRODUCT_CATEGORY_CAPTION: 'Balas angka kategori untuk melihat daftar produk.',
  BOT_START_TEMPLATE: '',
  BOT_PRODUCT_EMPTY_TEXT: 'Belum ada produk aktif di kategori ini. Cek kategori lain ya!',
  BOT_PRODUCT_DETAIL_FOOTER: '',
  BOT_ORDER_SUMMARY_FOOTER: 'Cek ulang detail pesananmu sebelum bayar.',
  BOT_PAYMENT_QRIS_TEXT: 'Scan QRIS & transfer persis sesuai Total Pas sebelum waktu habis.',
  BOT_PAYMENT_SALDO_TEXT: 'Pakai saldo dompet biar langsung beres tanpa kode unik.',
  BOT_VOUCHER_PROMPT_TEXT: 'Ketik kode voucher kamu, atau ketik `batal` untuk kembali.',
  BOT_SALDO_CONFIRM_TEXT: 'Balas *YA* untuk bayar, atau *BATAL* untuk membatalkan.',
  BOT_HISTORY_TEMPLATE: 'Balas angka transaksi untuk detail & data akun.',
  BOT_ACCOUNT_TEMPLATE: 'Balas 1–5 atau ketik nominal langsung (contoh: 15k). Min. Rp1.000.',
  BOT_QRIS_EXPIRED_TEXT: 'Waktu QRIS sudah habis. Buat pesanan baru jika ingin lanjut.',
  BOT_TOPUP_TEXT: 'Ketik nominal top up (contoh: 15000 atau 15k). Min. Rp1.000.',
  BOT_VOUCHER_INVALID_TEXT: 'Kode voucher tidak berlaku atau kuotanya habis.',
  BOT_DELIVERY_HEADER: 'Pesanan Berhasil',
  BOT_DELIVERY_TERMS: 'Simpan data akun dengan baik. Jika ada kendala, ketik `garansi`.',
  BOT_ERROR_GENERAL: 'Maaf, ada gangguan sebentar. Data transaksimu aman — ketik `menu` untuk kembali.',
  BOT_FLASHSALE_CAPTION: 'Promo terbatas! Order sebelum kuota habis.',
  BOT_FLASHSALE_EMPTY_TEXT: 'Belum ada flash sale aktif saat ini.',
  BOT_FLASHSALE_EXPIRED_TEXT: 'Flash sale ini sudah berakhir atau kuotanya habis.',
  MAINTENANCE_MODE: 'false',
  MAINTENANCE_MESSAGE: 'Toko sedang pemeliharaan singkat untuk restock & pengecekan sistem. Tunggu sebentar ya!',
  WA_LOG_GROUP: '',
  WA_TESTIMONI_GROUP: '',
  WA_GROUP_INVITE_URL: '',
  WA_GROUP_MODE: 'allowlist',
  WA_REQUIRE_GROUP_MEMBER: 'true',
  WA_REQUIRE_VERIFICATION: 'true',
  OWNER_CONTACT_URL: '',
});

const BOT_COPY = Object.freeze({
  ownerOnly: '🔐 *Khusus Owner*\nPerintah ini hanya dapat digunakan oleh Owner toko.',
  unknown: '💡 *Perintah tidak dikenali*\nKetik `menu` untuk Menu Utama, atau langsung ketik nama/kode produk untuk mencari.',
  cancelled: '✅ *Dibatalkan*\nKamu kembali ke Menu Utama. Ketik `menu` untuk melihat daftar.',
  missingFlow: '⚠️ *Sesi sudah berakhir*\nKetik `menu` untuk memilih produk kembali.',
  temporaryError: '⚠️ *Gangguan sementara*\nTenang, data transaksimu aman. Coba lagi atau ketik `menu`.',
});

function orderGuide(botName = 'KABEYYA B2B') {
  const title = String(botName || 'KABEYYA B2B').toUpperCase();
  return [
    `💡 *CARA ORDER — ${title}*`,
    `_Cepat, otomatis, & aman 24 jam:_`,
    '',
    `*1.* Pilih produk lewat \`menu\`,`,
    `   atau langsung ketik nama/kode.`,
    `*2.* Di detail produk, balas qty`,
    `   (mis. \`1\`), atau cepat \`1 qris\`.`,
    `*3.* Pilih bayar *QRIS* atau *Saldo*.`,
    `*4.* Transfer persis *Total Pas*.`,
    `*5.* Akun otomatis terkirim ±10 dtk!`,
    '',
    `📱 *Info Penting QRIS:*`,
    `• Ada kode unik agar verifikasi`,
    `  berjalan otomatis.`,
    `• Sudah bayar? Ketik \`cek\` atau`,
    `  \`udah bayar\`.`,
    `• Jangan ketik \`batal\` jika sudah`,
    `  terlanjur transfer!`,
    '',
    `⚡ *Perintah Cepat:*`,
    `• \`menu\` — Menu Utama`,
    `• \`stok\` — Stok Ready`,
    `• \`flashsale\` — Promo Aktif`,
    `• \`beli <kode> [qty]\` — Order Cepat`,
    `• \`harga <kode> <qty>\` — Cek Grosir`,
    `• \`topup <nominal>\` — Isi Saldo`,
    `• \`riwayat\` — Riwayat & Akun`,
  ].join('\n');
}

module.exports = { DEFAULT_BOT_SETTINGS, BOT_COPY, orderGuide };
