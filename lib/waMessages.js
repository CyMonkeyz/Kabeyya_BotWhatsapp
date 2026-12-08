'use strict';

const DIVIDER = '━━━━━━━━━━━━━━━━━━━━';
const WHATSAPP_SAFE_CHUNK = 3400;

function divider() {
  return DIVIDER;
}

function formatNumber(n = 0) {
  return new Intl.NumberFormat('id-ID').format(Number(n || 0));
}

function formatRupiah(n = 0) {
  return `Rp ${formatNumber(Math.round(Number(n || 0)))}`;
}

function formatMoney(value, formatter) {
  return typeof formatter === 'function' ? formatter(value) : formatRupiah(value);
}

function plainList(lines) {
  return (Array.isArray(lines) ? lines : [])
    .map((line) => String(line || '').trim())
    .filter(Boolean);
}

function formatCustomerStockLine(line = '') {
  const trimmed = String(line || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\/\S+$/i.test(trimmed)) return trimmed;
  const replaced = trimmed.replace(/(?<!https?):(?![/]{2})/gi, ' | ');
  return replaced.replace(/\s*\|\s*/g, ' | ').trim();
}

function extractFirstHttpUrl(text = '') {
  const match = String(text || '').match(/https?:\/\/[^\s<>"'`)\]]+/i);
  if (!match) return '';
  try {
    const parsed = new URL(match[0]);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.toString();
  } catch {}
  return '';
}

function splitStockBlocks(stockLines, maxLength = WHATSAPP_SAFE_CHUNK, { customerFormat = false } = {}) {
  const chunks = [];
  let current = '';
  for (const rawLine of plainList(stockLines)) {
    const formatted = customerFormat ? formatCustomerStockLine(rawLine) : rawLine;
    const next = current ? `${current}\n${formatted}` : formatted;
    if (next.length > maxLength && current) {
      chunks.push(current);
      current = formatted;
    } else {
      current = next;
    }
  }
  if (current) chunks.push(current);
  return chunks.length ? chunks : ['-'];
}

function maskBuyerName(name = '') {
  const clean = String(name || '').replace(/^@/, '').trim();
  if (!clean) return 'Pe***';
  if (clean.length <= 2) return `${clean[0]}***`;
  return `${clean.slice(0, 2)}${'*'.repeat(Math.min(5, Math.max(2, clean.length - 2)))}`;
}

function formatHomeCaption({
  botName = 'KABEYYA B2B',
  userId,
  displayName,
  totalSpend = 0,
  saldo = 0,
  totalSold = 0,
  totalUsers = 0,
  activeFlashSales = 0,
  customIntro = '',
  formatrupiah = formatRupiah,
}) {
  const title = String(botName || 'KABEYYA B2B').toUpperCase();
  const lines = [
    `🍓 *${title} — AUTO ORDER*`,
    `_Apps Premium & Produk Digital · Pengiriman Otomatis 24 Jam_`,
  ];
  if (customIntro) {
    lines.push('');
    lines.push(`> ${customIntro}`);
  }
  lines.push('');
  lines.push(`💎 *Akun Kamu*`);
  lines.push(`├─ No. WA: \`${userId}\``);
  lines.push(`├─ Nama: *${displayName || 'Pelanggan'}*`);
  lines.push(`├─ Total Belanja: *${formatMoney(totalSpend, formatrupiah)}*`);
  lines.push(`└─ Saldo Dompet: *${formatMoney(saldo, formatrupiah)}*`);
  lines.push('');
  lines.push(`📊 *Statistik Toko*`);
  lines.push(`├─ Total Terjual: *${formatNumber(totalSold)}* pcs`);
  lines.push(`└─ Total Member: *${formatNumber(totalUsers)}* pengguna`);
  if (Number(activeFlashSales || 0) > 0) {
    lines.push('');
    lines.push(`🔥 *Flash Sale Lagi Jalan!* Ada *${Number(activeFlashSales)}* promo spesial — balas *3* sebelum kehabisan!`);
  }
  lines.push('');
  lines.push(DIVIDER);
  lines.push(`📋 *MENU UTAMA* _(Balas dengan angka)_`);
  lines.push(`*1.* 🛍️ Belanja Produk (Kategori)`);
  lines.push(`*2.* 📦 Stok Ready Saat Ini`);
  lines.push(`*3.* 🔥 Flash Sale`);
  lines.push(`*4.* ⭐ Produk Populer`);
  lines.push(`*5.* 💎 Dompet & Top Up Saldo`);
  lines.push(`*6.* 🧾 Riwayat Transaksi`);
  lines.push(`*7.* 💡 Cara Order & FAQ`);
  lines.push(`*8.* 💬 Hubungi Admin / CS`);
  lines.push('');
  lines.push(`⚡ _Tip: Kamu juga bisa ketik langsung:_ \`cari <nama>\` _atau_ \`beli <kode>\``);
  return lines.join('\n');
}

function formatCategoryCaption({ categories = [], page = 0, totalPages = 1, perPage = 10, hintText = '', emptyText = '' }) {
  const start = page * perPage;
  const slice = categories.slice(start, start + perPage);
  const lines = slice.length
    ? slice.map((cat, i) => {
      const stockBadge = Number(cat.stockCount || 0) > 0
        ? `_(${formatNumber(cat.stockCount)} stok)_`
        : '_(kosong)_';
      return `*${i + 1}.* *${String(cat.category || '').toUpperCase()}* ${stockBadge}`;
    })
    : [emptyText || 'Belum ada kategori produk aktif.'];

  const nav = [];
  if (page > 0) nav.push('`p` = Sebelumnya');
  if (page + 1 < totalPages) nav.push('`n` = Berikutnya');
  nav.push('`0` = Menu Utama');

  return [
    `👑 *KATEGORI PRODUK*`,
    '',
    lines.join('\n'),
    '',
    `⭐ Halaman *${page + 1}/${totalPages}*`,
    `⚡ _${hintText || 'Balas angka kategori (1–' + Math.max(1, slice.length) + ') untuk melihat produknya.'}_`,
    `🧭 ${nav.join(' · ')}`,
  ].join('\n');
}

function formatProductListCaption({ category = 'Lainnya', page = 0, totalPages = 1, slice = [], formatrupiah = formatRupiah }) {
  const body = slice.length
    ? slice.map((p, i) => {
      const stockNum = Number.isFinite(p.stok) ? p.stok : 0;
      const stockLabel = stockNum > 0 ? `*${formatNumber(stockNum)} pcs*` : '*Habis*';
      return [
        `*${i + 1}.* *${p.nama}* (\`${p.kode}\`)`,
        `   🔥 Harga: *${formatMoney(p.harga, formatrupiah)}* | Stok: ${stockLabel}`,
      ].join('\n');
    }).join('\n\n')
    : '_Belum ada produk di kategori ini._';

  const nav = [];
  if (page > 0) nav.push('`p` = Sebelumnya');
  if (page + 1 < totalPages) nav.push('`n` = Berikutnya');
  nav.push('`k` = Kategori');
  nav.push('`0` = Menu Utama');

  return [
    `📦 *KATEGORI: ${String(category).toUpperCase()}*`,
    '',
    body,
    '',
    `⭐ Halaman *${page + 1}/${totalPages}*`,
    `⚡ _Balas angka produk untuk melihat detail & order._`,
    `🧭 ${nav.join(' · ')}`,
  ].join('\n');
}

function formatPopularCaption({ items = [], page = 1, totalPages = 1, formatrupiah = formatRupiah }) {
  const body = items.length
    ? items.map((p, i) => {
      const stockBadge = Number(p.stok || 0) > 0 ? `${formatNumber(p.stok)} ready` : 'habis';
      return [
        `*${i + 1}.* *${p.nama}* (\`${p.kode}\`)`,
        `   🔥 Harga: *${formatMoney(p.harga, formatrupiah)}* | Terjual: *${formatNumber(p.terjual)} pcs* _(${stockBadge})_`,
      ].join('\n');
    }).join('\n\n')
    : '_Belum ada produk populer untuk ditampilkan._';

  const nav = [];
  if (page > 1) nav.push('`p` = Sebelumnya');
  if (page < totalPages) nav.push('`n` = Berikutnya');
  nav.push('`0` = Menu Utama');

  return [
    `⭐ *PRODUK POPULER & TERLARIS*`,
    '',
    body,
    '',
    `⭐ Halaman *${page}/${totalPages}*`,
    `⚡ _Balas angka produk untuk langsung lihat detail & order._`,
    `🧭 ${nav.join(' · ')}`,
  ].join('\n');
}

function formatReadyStockCaption({ items = [], page = 0, totalPages = 1, perPage = 10, formatrupiah = formatRupiah }) {
  const start = page * perPage;
  const slice = items.slice(start, start + perPage);
  const body = slice.length
    ? slice.map((p, i) => [
      `*${i + 1}.* *${p.nama}* (\`${p.kode}\`)`,
      `   ├─ Stok: *${formatNumber(p.stok)} pcs*`,
      `   └─ Harga: *${formatMoney(p.harga, formatrupiah)}*`,
    ].join('\n')).join('\n\n')
    : '_Saat ini stok produk lagi kosong semua. Tunggu restock ya!_';

  const nav = [];
  if (page > 0) nav.push('`p` = Sebelumnya');
  if (page + 1 < totalPages) nav.push('`n` = Berikutnya');
  nav.push('`0` = Menu Utama');

  return [
    `📦 *STOK READY SAAT INI*`,
    '',
    body,
    '',
    `⭐ Halaman *${page + 1}/${totalPages}*`,
    `⚡ _Balas angka produk untuk lihat detail & beli._`,
    `🧭 ${nav.join(' · ')}`,
  ].join('\n');
}

function formatSearchCaption({ query = '', items = [], formatrupiah = formatRupiah }) {
  const body = items.length
    ? items.map((p, i) => {
      const stockLabel = Number(p.stok || 0) > 0 ? `*${formatNumber(p.stok)} pcs*` : '*Habis*';
      return [
        `*${i + 1}.* *${p.nama}* (\`${p.kode}\`)`,
        `   🔥 Harga: *${formatMoney(p.harga, formatrupiah)}* | Stok: ${stockLabel}`,
      ].join('\n');
    }).join('\n\n')
    : `_Produk dengan kata kunci "${query}" tidak ditemukan._`;

  return [
    `🔍 *HASIL PENCARIAN: "${query}"*`,
    '',
    body,
    '',
    items.length
      ? `⚡ _Balas angka produk (1–${items.length}) untuk lihat detail & beli, atau \`0\` untuk Menu Utama._`
      : `⚡ _Coba kata kunci lain atau ketik \`menu\` untuk melihat semua kategori._`,
  ].join('\n');
}

function formatFlashSaleCaption({ items = [], page = 0, totalPages = 1, caption = '', emptyText = '', formatrupiah = formatRupiah }) {
  const body = items.length
    ? items.map((item, i) => {
      const normalPrice = Number(item.harga || 0);
      const salePrice = Number(item.sale_price || 0);
      const savePct = normalPrice > salePrice && normalPrice > 0
        ? Math.round(((normalPrice - salePrice) / normalPrice) * 100)
        : 0;
      const available = Math.min(Number(item.quota_remaining || 0), Number(item.stock || 0));
      return [
        `*${i + 1}.* *${item.nama}*`,
        `   ├─ Promo: *${formatMoney(salePrice, formatrupiah)}* ${savePct > 0 ? `_(hemat ${savePct}% dari ${formatMoney(normalPrice, formatrupiah)})_` : ''}`,
        `   └─ Kuota Tersisa: *${formatNumber(available)} pcs*`,
      ].join('\n');
    }).join('\n\n')
    : `_${emptyText || 'Belum ada flash sale yang aktif sekarang. Pantau terus ya!'}_`;

  const nav = [];
  if (page > 0) nav.push('`p` = Sebelumnya');
  if (page + 1 < totalPages) nav.push('`n` = Berikutnya');
  nav.push('`0` = Menu Utama');

  return [
    `🔥 *FLASH SALE SEDANG BERLANGSUNG*`,
    caption ? `_${caption}_` : '',
    '',
    body,
    '',
    items.length ? `⭐ Halaman *${page + 1}/${totalPages}*` : '',
    items.length ? `⚡ _Balas angka promo untuk langsung order sebelum kuota habis!_` : '',
    `🧭 ${nav.join(' · ')}`,
  ].filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== '')).join('\n');
}

function formatProductDetailCaption({
  item,
  bulkTiers = [],
  hasAlert = false,
  isFlashSale = false,
  footerHint = '',
  formatrupiah = formatRupiah,
}) {
  const stok = isFlashSale
    ? Math.min(Number(item.quota_remaining || 0), Number(item.stock || 0))
    : Number(item.stok || 0);
  const price = isFlashSale ? Number(item.sale_price || 0) : Number(item.harga || 0);

  const lines = [
    `${isFlashSale ? '🔥' : '🛍️'} *${item.nama}*`,
    `├─ Kode: \`${item.kode}\``,
    `├─ Kategori: *${item.category || 'Lainnya'}*`,
    isFlashSale
      ? `├─ Harga Promo: *${formatMoney(price, formatrupiah)}* _(Normal: ~${formatMoney(item.harga, formatrupiah)}~)_`
      : `├─ Harga: *${formatMoney(price, formatrupiah)}*`,
    `├─ Stok Tersedia: *${stok > 0 ? `${formatNumber(stok)} pcs` : 'HABIS'}*`,
    `└─ Terjual: *${formatNumber(item.terjual || 0)} pcs*`,
  ];

  if (!isFlashSale && Array.isArray(bulkTiers) && bulkTiers.length) {
    lines.push('');
    lines.push(`🏷️ *Harga Grosir (Otomatis):*`);
    for (const tier of bulkTiers) {
      const tierPrice = Number(tier.price_per_unit ?? tier.unit_price ?? 0);
      lines.push(`• Min. *${tier.min_qty} pcs* → *${formatMoney(tierPrice, formatrupiah)}*/pcs`);
    }
  }

  if (item.deskripsi) {
    lines.push('');
    lines.push(`📝 *Deskripsi:*`);
    lines.push(String(item.deskripsi).trim());
  }

  if (item.snk) {
    lines.push('');
    lines.push(`🛡️ *S&K Garansi:*`);
    lines.push(String(item.snk).trim());
  }

  lines.push('');
  lines.push(DIVIDER);
  if (stok > 0) {
    lines.push(`⚡ *Cara Beli:* Balas angka jumlah yang ingin dibeli (contoh: \`1\` atau \`3\`).`);
    if (footerHint) lines.push(`_${footerHint}_`);
    lines.push(`🧭 Ketik \`0\` untuk kembali ke Menu Utama.`);
  } else {
    lines.push(`😔 *Stok produk ini sedang habis.*`);
    lines.push(
      hasAlert
        ? `🔔 Kamu sudah terdaftar di pengingat restock. Ketik \`ingatkan\` untuk berhenti berlangganan.`
        : `🔔 Balas *1* atau ketik \`ingatkan\` agar bot otomatis chat kamu begitu stok diisi lagi!`
    );
    lines.push(`🧭 Ketik \`0\` untuk kembali ke Menu Utama.`);
  }

  return lines.join('\n');
}

function formatCheckoutSummary({
  item,
  quantity = 1,
  unitPrice = 0,
  subtotal = 0,
  discount = 0,
  voucherCode = '',
  total = 0,
  saldo = 0,
  isFlashSale = false,
  isBulkTier = false,
  footerText = '',
  formatrupiah = formatRupiah,
}) {
  const canPaySaldo = Number(saldo || 0) >= Number(total || 0);
  const lines = [
    `🧾 *RINGKASAN CHECKOUT*`,
    '',
    `├─ Produk: *${item.nama}* (\`${item.kode}\`)`,
    `├─ Jumlah: *${formatNumber(quantity)} pcs*`,
    `├─ Harga Satuan: *${formatMoney(unitPrice, formatrupiah)}*${isFlashSale ? ' _(Flash Sale)_' : isBulkTier ? ' _(Harga Grosir)_' : ''}`,
    `├─ Subtotal: *${formatMoney(subtotal, formatrupiah)}*`,
    discount > 0 ? `├─ Voucher (\`${voucherCode}\`): *-${formatMoney(discount, formatrupiah)}*` : '',
    `├─ *TOTAL BAYAR: ${formatMoney(total, formatrupiah)}*`,
    `└─ Saldo Kamu: *${formatMoney(saldo, formatrupiah)}* ${canPaySaldo ? '✅' : '_(kurang)_'}`,
    '',
    footerText ? `_${footerText}_` : '',
    DIVIDER,
    `💳 *PILIH AKSI* _(Balas dengan angka atau perintah)_`,
    `*1.* 📲 Bayar via *QRIS Otomatis*`,
    `*2.* 💎 Bayar via *Saldo Dompet*${canPaySaldo ? '' : ' _(saldo kurang)_'}`,
    !isFlashSale ? `*3.* 🎟️ ${voucherCode ? 'Ganti / Hapus Voucher' : 'Pakai Kode Voucher'} _(atau ketik: \`voucher KODE\`)_` : '',
    `*4.* 🔢 Ubah Jumlah _(atau ketik: \`qty 2\`)_`,
    `*0.* ❌ Batal & Kembali ke Menu`,
  ].filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== ''));

  return lines.join('\n');
}

function formatQrisInvoiceCaption({
  title = 'TAGIHAN QRIS OTOMATIS',
  trxid,
  itemName,
  quantity = 1,
  subtotal = 0,
  discount = 0,
  fee = 0,
  totalAmount = 0,
  expiresMinutes = 12,
  deadlineText = '',
  hintText = '',
  formatrupiah = formatRupiah,
}) {
  const lines = [
    `📲 *${title}*`,
    '',
    `├─ ID Transaksi: \`${trxid}\``,
    `├─ Item: *${itemName}*${quantity > 1 ? ` ×${quantity}` : ''}`,
    subtotal > 0 ? `├─ Nominal: *${formatMoney(subtotal, formatrupiah)}*` : '',
    discount > 0 ? `├─ Voucher: *-${formatMoney(discount, formatrupiah)}*` : '',
    fee > 0 ? `├─ Kode Unik: *+${formatMoney(fee, formatrupiah)}*` : '',
    `├─ *TOTAL TRANSFER PAS: ${formatMoney(totalAmount, formatrupiah)}*`,
    `└─ Batas Waktu: *${expiresMinutes} menit*${deadlineText ? ` (s.d. ${deadlineText})` : ''}`,
    '',
    `> ${hintText || 'Scan QRIS di atas dan transfer *persis sesuai Total Transfer Pas*. Pembayaran diverifikasi otomatis ±5–15 detik.'}`,
    '',
    `⚡ Ketik \`cek\` untuk cek status manual · Ketik \`batal\` untuk membatalkan _(jangan batal jika sudah transfer!)_.`,
  ].filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== ''));

  return lines.join('\n');
}

function formatWalletCaption({ displayName, userId, saldo = 0, totalSpend = 0, monthlyItems = 0, hintText = '', formatrupiah = formatRupiah }) {
  return [
    `💎 *DOMPET & TOP UP SALDO*`,
    '',
    `├─ Nama: *${displayName || 'Pelanggan'}* (\`${userId}\`)`,
    `├─ Saldo Kamu: *${formatMoney(saldo, formatrupiah)}*`,
    `├─ Total Belanja: *${formatMoney(totalSpend, formatrupiah)}*`,
    `└─ Produk Bulan Ini: *${formatNumber(monthlyItems)} pcs*`,
    '',
    DIVIDER,
    `💳 *PILIH NOMINAL TOP UP (QRIS 24 JAM)*`,
    `*1.* Rp 10.000`,
    `*2.* Rp 25.000`,
    `*3.* Rp 50.000`,
    `*4.* Rp 100.000`,
    `*5.* Rp 250.000`,
    '',
    `✨ _${hintText || 'Balas nomor 1–5, atau langsung ketik nominal yang diinginkan (contoh: 15000). Min. Rp1.000.'}_`,
    `🧭 Ketik \`0\` untuk kembali ke Menu Utama.`,
  ].join('\n');
}

function formatHistoryCaption({ items = [], page = 1, totalPages = 1, hintText = '', formatrupiah = formatRupiah, formatWIB }) {
  const body = items.length
    ? items.map((item, i) => [
      `*${i + 1}.* *${item.nama}*`,
      `   ├─ TRX: \`${item.trxid || '-'}\``,
      `   ├─ Qty: *${Number(item.jumlah || 1)}* · Total: *${formatMoney(item.harga, formatrupiah)}*`,
      `   └─ ${formatWIB ? formatWIB(item.tanggal) : item.tanggal}`,
    ].join('\n')).join('\n\n')
    : '_Kamu belum punya riwayat transaksi nih. Yuk mulai belanja!_';

  const nav = [];
  if (page > 1) nav.push('`p` = Sebelumnya');
  if (page < totalPages) nav.push('`n` = Berikutnya');
  nav.push('`0` = Menu Utama');

  return [
    `🧾 *RIWAYAT TRANSAKSI*`,
    '',
    body,
    '',
    `⭐ Halaman *${page}/${totalPages}* _(maks. 20 transaksi terakhir)_`,
    items.length ? `⚡ _${hintText || 'Balas angka transaksi untuk lihat detail & data akun.'}_` : '',
    `🧭 ${nav.join(' · ')}`,
  ].filter(Boolean).join('\n');
}

function formatHistoryDetailCaption({ detail, showStock = false, formatrupiah = formatRupiah, formatWIB }) {
  const lines = [
    `🧾 *DETAIL TRANSAKSI*`,
    '',
    `├─ ID Transaksi: \`${detail.trxid}\``,
    `├─ Produk: *${detail.nama}*`,
    `├─ Jumlah: *${Number(detail.jumlah || 1)} pcs*`,
    `├─ Total: *${formatMoney(detail.harga, formatrupiah)}*`,
    `├─ Metode: *${String(detail.payment || '-').toUpperCase()}*`,
    `└─ Waktu: *${formatWIB ? formatWIB(detail.tanggal) : detail.tanggal}*`,
  ];

  if (showStock && Array.isArray(detail.stockLines) && detail.stockLines.length) {
    const formattedLines = detail.stockLines.map((line) => formatCustomerStockLine(line)).join('\n');
    lines.push('');
    lines.push(DIVIDER);
    lines.push(`🔑 *DATA AKUN KAMU*`);
    lines.push(`_Format: Email | Password (dipisah tanda |)_`);
    lines.push('```');
    lines.push(formattedLines);
    lines.push('```');

    const tmailAccess = detail.product?.has_tmail ? String(detail.product?.tmail_access || '').trim() : '';
    if (tmailAccess) {
      lines.push('');
      lines.push(`📬 *AKSES TMAIL / INBOX OTP*`);
      lines.push(`> ${tmailAccess}`);
    }
  }

  lines.push('');
  lines.push(DIVIDER);
  const actions = [];
  if (!showStock && Array.isArray(detail.stockLines) && detail.stockLines.length) {
    actions.push('`akun` = Lihat Data Akun');
  }
  if (detail.kode && detail.kode !== 'TOPUP') {
    actions.push('`garansi` = Format Klaim Garansi');
    if (detail.canReorder) actions.push('`beli` = Beli Lagi');
    if (!detail.rating) actions.push('`rate 5` = Beri Rating (1–5)');
  }
  actions.push('`riwayat` = Daftar Riwayat');
  actions.push('`0` = Menu Utama');
  lines.push(`🧭 ${actions.join(' · ')}`);

  return lines.join('\n');
}

function formatOrderSummary({
  title = 'Pesanan Berhasil',
  trxid,
  productName,
  quantity,
  unitPrice,
  subtotal,
  discount = 0,
  fee = 0,
  total,
  payment,
  dateText,
  formatrupiah = formatRupiah,
}) {
  const lines = [
    `✅ *${title}*`,
    '',
    trxid ? `├─ ID Transaksi: \`${trxid}\`` : '',
    `├─ Produk: *${productName}*`,
    `├─ Jumlah: *${Number(quantity || 0)} pcs*`,
    `├─ Harga Satuan: *${formatMoney(unitPrice, formatrupiah)}*`,
    `├─ Subtotal: *${formatMoney(subtotal, formatrupiah)}*`,
    discount > 0 ? `├─ Voucher: *-${formatMoney(discount, formatrupiah)}*` : '',
    fee > 0 ? `├─ Kode Unik: *+${formatMoney(fee, formatrupiah)}*` : '',
    `├─ Total Bayar: *${formatMoney(total ?? subtotal, formatrupiah)}*`,
    payment ? `├─ Pembayaran: *${payment}*` : '',
    dateText ? `└─ Waktu: *${dateText}*` : '',
  ].filter(Boolean);
  return lines.join('\n');
}

function formatProductDelivery({
  productName,
  stockLines,
  terms,
  orderSummary,
  botName,
  hasTmail = false,
  tmailAccess = '',
}) {
  const stockBlocks = splitStockBlocks(stockLines, WHATSAPP_SAFE_CHUNK, { customerFormat: true });
  const cleanTmail = hasTmail ? String(tmailAccess || '').trim() : '';

  return stockBlocks.map((block, index) => {
    const isFirst = index === 0;
    const isLast = index === stockBlocks.length - 1;
    const header = isFirst
      ? [
        orderSummary,
        '',
        DIVIDER,
        `🔑 *DATA AKUN KAMU*`,
        `_Produk: ${productName}_`,
        `_Format: Email | Password (dipisah tanda |)_`,
      ].filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== '')).join('\n')
      : [
        `📦 *DATA AKUN LANJUTAN (${index + 1}/${stockBlocks.length})*`,
        `_Format: Email | Password_`,
      ].join('\n');

    const footerParts = [];
    if (isLast) {
      if (cleanTmail) {
        footerParts.push(`📬 *AKSES TMAIL / INBOX OTP*\n> ${cleanTmail}`);
      }
      if (terms) {
        footerParts.push(`🛡️ *S&K Garansi*\n_${terms}_`);
      }
      footerParts.push(`✨ Makasih banyak sudah belanja di *${botName || 'KabeyyaB2B'}*! 🍓`);
      footerParts.push(`🧭 Ketik \`rate 5\` untuk kirim rating · \`garansi\` jika ada kendala · \`menu\` untuk Menu Utama`);
    }

    const footer = footerParts.length ? `\n\n${footerParts.join('\n\n')}` : '';
    return `${header}\n\`\`\`\n${block}\n\`\`\`${footer}`;
  });
}

function formatWaitlistRestockAlert({ productName, productCode, stockCount, price, formatrupiah = formatRupiah }) {
  return [
    `🔔 *STOK READY KEMBALI!*`,
    '',
    `📦 *${productName}* (\`${productCode}\`)`,
    `├─ Stok tersedia: *${formatNumber(stockCount)} pcs*`,
    `└─ Harga: *${formatMoney(price, formatrupiah)}*`,
    '',
    `_Produk yang kamu tunggu sudah restock! Ketik \`beli ${productCode}\` sekarang sebelum kehabisan._`,
  ].join('\n');
}

function formatWarrantyReport({ detail, contactText = '', formatWIB }) {
  return [
    `🛡️ *LAPORAN KENDALA / KLAIM GARANSI*`,
    '',
    `Salin format di bawah lalu kirim ke admin supaya cepat dibantu ya:`,
    '',
    `> Halo Admin, saya butuh bantuan / klaim garansi:`,
    `> • ID Transaksi: ${detail.trxid}`,
    `> • Produk: ${detail.nama}`,
    `> • Qty: ${Number(detail.jumlah || 1)} pcs`,
    `> • Waktu Beli: ${formatWIB ? formatWIB(detail.tanggal) : detail.tanggal}`,
    `> • Kendala: (jelaskan kendala kamu di sini)`,
    contactText ? `\n💬 *Kontak Admin:*\n${contactText}` : '',
  ].filter(Boolean).join('\n');
}

function formatTestimoniPost({ buyerName, productName, quantity = 1, rating = 5, botName = '' }) {
  const stars = '⭐'.repeat(Math.min(5, Math.max(1, Number(rating) || 5)));
  return [
    `✨ *TESTIMONI TERVERIFIKASI* ✨`,
    '',
    `├─ Pembeli: *${maskBuyerName(buyerName)}*`,
    `├─ Produk: *${productName}* (${Number(quantity || 1)} pcs)`,
    `└─ Rating: ${stars} *(${rating}/5)*`,
    '',
    `_Terima kasih sudah belanja di *${botName || 'KabeyyaB2B'}*!_`,
  ].join('\n');
}

function formatMaintenanceNotice({ message = '', contactText = '' }) {
  return [
    `🛡️ *TOKO SEDANG PEMELIHARAAN*`,
    '',
    message || 'Toko lagi istirahat sebentar buat restock & beres-beres sistem. Tunggu sebentar ya!',
    contactText ? `\n💬 *Info / Bantuan:*\n${contactText}` : '',
  ].filter(Boolean).join('\n');
}

function formatError(title, detail, action = 'Ketik *menu* untuk kembali ke Menu Utama atau ulangi sebentar lagi ya.') {
  return [
    `⚠️ *${title}*`,
    '',
    detail,
    '',
    `_${action}_`,
  ].join('\n');
}

module.exports = {
  DIVIDER,
  divider,
  formatNumber,
  formatRupiah,
  formatCustomerStockLine,
  extractFirstHttpUrl,
  splitStockBlocks,
  maskBuyerName,
  formatHomeCaption,
  formatCategoryCaption,
  formatProductListCaption,
  formatPopularCaption,
  formatReadyStockCaption,
  formatSearchCaption,
  formatFlashSaleCaption,
  formatProductDetailCaption,
  formatCheckoutSummary,
  formatQrisInvoiceCaption,
  formatWalletCaption,
  formatHistoryCaption,
  formatHistoryDetailCaption,
  formatOrderSummary,
  formatProductDelivery,
  formatWaitlistRestockAlert,
  formatWarrantyReport,
  formatTestimoniPost,
  formatMaintenanceNotice,
  formatError,
};
