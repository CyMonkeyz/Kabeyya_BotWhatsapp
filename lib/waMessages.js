'use strict';

const DIVIDER = '──────────────────';
const WHATSAPP_SAFE_CHUNK = 3400;

function divider() {
  return DIVIDER;
}

function formatNumber(n = 0) {
  return new Intl.NumberFormat('id-ID').format(Number(n || 0));
}

function formatRupiah(n = 0) {
  return `Rp${formatNumber(Math.round(Number(n || 0)))}`;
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

function formatCountdown(endAt, nowMs = Date.now()) {
  if (!endAt) return '';
  const endMs = new Date(endAt).getTime();
  if (!Number.isFinite(endMs) || endMs <= nowMs) return '';
  const diffMin = Math.max(1, Math.floor((endMs - nowMs) / 60_000));
  const days = Math.floor(diffMin / (24 * 60));
  const hours = Math.floor((diffMin % (24 * 60)) / 60);
  const mins = diffMin % 60;
  if (days > 0) return `${days}h ${hours}j`;
  if (hours > 0) return `${hours}j ${mins}m`;
  return `${mins}m`;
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
    `_Produk Digital · Otomatis 24 Jam_`,
  ];
  if (customIntro) {
    lines.push('', `> ${customIntro}`);
  }
  lines.push(
    '',
    `💎 *Akun Kamu*`,
    `├─ Nama: *${displayName || 'Pelanggan'}*`,
    `├─ WA: \`${userId}\``,
    `├─ Saldo: *${formatMoney(saldo, formatrupiah)}*`,
    `└─ Belanja: *${formatMoney(totalSpend, formatrupiah)}*`,
    '',
    `📊 *Statistik Toko*`,
    `├─ Terjual: *${formatNumber(totalSold)} pcs*`,
    `└─ Member: *${formatNumber(totalUsers)} orang*`
  );
  if (Number(activeFlashSales || 0) > 0) {
    lines.push(
      '',
      `🔥 *Flash Sale Aktif (${Number(activeFlashSales)} promo)*`,
      `Balas *3* sebelum kuota habis!`
    );
  }
  lines.push(
    '',
    DIVIDER,
    `📋 *MENU UTAMA* _(Balas angka)_`,
    `*1.* 🛍️ Belanja Kategori`,
    `*2.* 📦 Stok Ready`,
    `*3.* 🔥 Flash Sale`,
    `*4.* ⭐ Produk Populer`,
    `*5.* 💎 Dompet & Top Up`,
    `*6.* 🧾 Riwayat Transaksi`,
    `*7.* 💡 Cara Order & FAQ`,
    `*8.* 💬 Hubungi Admin / CS`,
    '',
    `⚡ _Langsung ketik nama atau kode_`,
    `_produk untuk cari cepat!_`
  );
  return lines.join('\n');
}

function formatOwnerHomeCaption({
  botName = 'KABEYYA B2B',
  maintenance = false,
  pendingQris = 0,
  stockCount = 0,
  todayTransactions = 0,
  todayOmzet = 0,
  openReviews = 0,
  activeFlashSales = 0,
  formatrupiah = formatRupiah,
}) {
  const title = String(botName || 'KABEYYA B2B').toUpperCase();
  const lines = [
    `👑 *${title} — PANEL OWNER*`,
    `_Akses Owner Terverifikasi_`,
    '',
    `📊 *Ringkasan Hari Ini*`,
    `├─ Status: *${maintenance ? 'MAINTENANCE' : 'BUKA'}* · Pending: *${Number(pendingQris || 0)}*`,
    `├─ Stok Ready: *${formatNumber(stockCount)} pcs*`,
    `└─ Omzet: *${formatMoney(todayOmzet, formatrupiah)}* (${Number(todayTransactions || 0)} trx)`,
  ];
  if (Number(openReviews || 0) > 0) {
    lines.push(`🚨 *${Number(openReviews)} pembayaran butuh* \`/review\`!`);
  }
  if (Number(activeFlashSales || 0) > 0) {
    lines.push(`🔥 *Flash Sale aktif:* ${Number(activeFlashSales)} promo`);
  }
  lines.push(
    '',
    DIVIDER,
    `🛍️ *Tes Menu Pembeli:* ketik *1*–*8*`,
    `_(1 Kategori · 2 Ready · 3 Flash · 4 Populer)_`,
    `_(5 Saldo · 6 Riwayat · 7 FAQ · 8 CS)_`,
    '',
    `🛠️ *AKSI CEPAT OWNER*`,
    `*9.* 📊 Status Sistem (\`/status\`)`,
    `*10.* 📈 Rekap Bulanan (\`/rekap\`)`,
    `*11.* 🗄️ Backup SQLite (\`/backup\`)`,
    `*12.* 🛡️ Maintenance (${maintenance ? 'Matikan' : 'Aktifkan'})`,
    `*13.* 🌐 Link Panel Admin (\`/admin\`)`,
    `*14.* 🧾 Tinjauan Manual (\`/review\`)`
  );
  return lines.join('\n');
}

function formatGroupMenuCaption({
  botName = 'KABEYYA B2B',
  isOwner = false,
  activeFlashSales = 0,
}) {
  const title = String(botName || 'KABEYYA B2B').toUpperCase();
  const lines = [
    `${isOwner ? '👑' : '🍓'} *${title} — MENU GRUP*`,
    `_Katalog Cepat · Order Aman via DM_`,
    '',
    `• \`.stok\` — Papan stok ready`,
    `• \`.produk\` — Daftar kategori`,
    `• \`.flashsale\` — Promo aktif${Number(activeFlashSales || 0) > 0 ? ` (*${Number(activeFlashSales)}*)` : ''}`,
    `• \`.populer\` — Produk terlaris`,
    `• \`.cari <kata>\` — Cari produk`,
    `• \`.harga <kode> <qty>\` — Cek grosir`,
    `• \`.snk <kode>\` — Cek S&K garansi`,
    `• \`.beli <kode> [qty]\` — Order via DM`,
    `• \`.caraorder\` · \`.cs\` — Bantuan`,
    '',
    `💡 _Swipe-reply daftar dari bot,_`,
    `_balas angka atau_ \`1 beli\``,
  ];
  if (isOwner) {
    lines.push(
      '',
      DIVIDER,
      `👑 *Kontrol Grup (Owner):*`,
      `\`/enablegroup\` · \`/disablegroup\``,
      `\`/groupstatus\` · \`/pushstok\` · \`/getid\``
    );
  }
  return lines.join('\n');
}

function orderItemsByCategory(items = []) {
  const grouped = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const cat = String(item.category || 'Lainnya').toUpperCase();
    if (!grouped.has(cat)) grouped.set(cat, []);
    grouped.get(cat).push(item);
  }
  const ordered = [];
  for (const [cat, list] of grouped.entries()) {
    for (const item of list) ordered.push({ ...item, _displayCategory: cat });
  }
  return { grouped, ordered };
}

function formatGroupStockBoard({
  botName = 'KABEYYA B2B',
  items = [],
  bulkMap = new Map(),
  formatrupiah = formatRupiah,
  updatedText = '',
}) {
  const title = String(botName || 'KABEYYA B2B').toUpperCase();
  if (!items.length) {
    return [
      `📦 *PAPAN STOK — ${title}*`,
      '',
      `_Semua stok sedang kosong._`,
      `_Pantau terus untuk restock ya!_`,
    ].join('\n');
  }

  const { grouped } = orderItemsByCategory(items);
  let idx = 0;
  const blocks = [];
  for (const [cat, list] of grouped.entries()) {
    const rows = list.map((p) => {
      idx += 1;
      const hasBulk = bulkMap instanceof Map ? Boolean(bulkMap.get(p.id)?.length) : false;
      const bulkTag = hasBulk ? ' 🏷️' : '';
      return `*${idx}.* *${p.nama}* (\`${p.kode}\`)${bulkTag}\n   ${formatMoney(p.harga, formatrupiah)} · Stok *${formatNumber(p.stok)}*`;
    });
    blocks.push(`📂 *${cat}*\n${rows.join('\n')}`);
  }

  return [
    `📦 *PAPAN STOK — ${title}*`,
    updatedText ? `_Update: ${updatedText}_` : `_Stok Real-Time · 🏷️ = Ada Grosir_`,
    '',
    blocks.join('\n\n'),
    '',
    DIVIDER,
    `💡 _Swipe-reply pesan ini:_`,
    `• Ketik \`1\` untuk detail`,
    `• Ketik \`1 beli\` untuk order (DM)`,
    `• Cek grosir: \`.harga <kode> <qty>\``,
  ].join('\n');
}

function formatPriceCalculatorCaption({
  item,
  quantity = 1,
  normalPrice = 0,
  unitPrice = 0,
  total = 0,
  isBulkTier = false,
  stock = 0,
  isGroup = false,
  formatrupiah = formatRupiah,
}) {
  const normalTotal = Number(normalPrice || 0) * Number(quantity || 1);
  const savings = Math.max(0, normalTotal - Number(total || 0));
  const savePct = normalTotal > 0 && savings > 0 ? Math.round((savings / normalTotal) * 100) : 0;
  const enoughStock = Number(stock || 0) >= Number(quantity || 1);

  const lines = [
    `🏷️ *KALKULATOR HARGA${isBulkTier ? ' GROSIR' : ''}*`,
    '',
    `├─ Produk: *${item.nama}*`,
    `├─ Kode: \`${item.kode}\``,
    `├─ Jumlah: *${formatNumber(quantity)} pcs*`,
    `├─ Stok: *${formatNumber(stock)} pcs* ${enoughStock ? '✅' : '⚠️'}`,
  ];

  if (isBulkTier && savings > 0) {
    lines.push(
      `├─ Normal: ~${formatMoney(normalPrice, formatrupiah)}~/pcs`,
      `├─ Grosir: *${formatMoney(unitPrice, formatrupiah)}*/pcs`,
      `├─ *Total: ${formatMoney(total, formatrupiah)}*`,
      `└─ Hemat: *${formatMoney(savings, formatrupiah)}* (${savePct}%)`
    );
  } else {
    lines.push(
      `├─ Harga: *${formatMoney(unitPrice, formatrupiah)}*/pcs`,
      `└─ *Total: ${formatMoney(total, formatrupiah)}*`
    );
  }

  lines.push('');
  if (enoughStock) {
    const cmd = isGroup ? `.beli ${item.kode} ${quantity}` : `beli ${item.kode} ${quantity}`;
    lines.push(`⚡ Ketik \`${cmd}\` untuk checkout.`);
  } else {
    lines.push(`⚠️ _Stok tersedia hanya ${formatNumber(stock)} pcs._`);
  }
  return lines.join('\n');
}

function formatGroupSnkCaption({ item }) {
  const snk = String(item?.snk || '').trim() || 'Belum ada catatan S&K khusus untuk produk ini.';
  return [
    `🛡️ *S&K GARANSI PRODUK*`,
    '',
    `├─ Produk: *${item.nama}*`,
    `└─ Kode: \`${item.kode}\``,
    '',
    snk,
    '',
    `⚡ Order via DM: \`.beli ${item.kode}\``,
  ].join('\n');
}

function formatGroupRedirectNotice({
  displayName = 'Kak',
  actionLabel = 'checkout',
  dmFailed = false,
  dmLink = '',
}) {
  if (dmFailed) {
    const lines = [
      `🔒 *${displayName}*, lanjut ${actionLabel} lewat chat pribadi ya agar QRIS & data akunmu aman.`,
    ];
    if (dmLink) {
      lines.push(`👉 Tap di sini: ${dmLink}`);
    } else {
      lines.push(`👉 Chat langsung nomor bot ini untuk melanjutkan.`);
    }
    return lines.join('\n');
  }
  return `✅ *${displayName}*, ${actionLabel} sudah dikirim ke chat pribadimu (DM) agar transaksi & data akun aman.`;
}

function formatManualReviewList(reviews = [], { formatrupiah = formatRupiah, formatWIB } = {}) {
  if (!reviews.length) {
    return [
      `🧾 *TINJAUAN PEMBAYARAN MANUAL*`,
      '',
      `✅ Tidak ada antrean tinjauan terbuka.`,
    ].join('\n');
  }

  const reasonLabel = (r) => {
    if (r === 'late_payment_canceled') return 'Bayar setelah batal';
    if (r === 'late_payment_expired') return 'Bayar setelah expired';
    if (r === 'paid_fulfill_failed') return 'Lunas tapi gagal fulfill';
    return r || 'Perlu cek manual';
  };

  const body = reviews.map((rev, i) => [
    `*${i + 1}.* \`${rev.trxid}\``,
    `   ├─ WA: \`${rev.whatsapp_id}\``,
    `   ├─ Nominal: *${formatMoney(rev.amount, formatrupiah)}*`,
    `   ├─ Alasan: ${reasonLabel(rev.reason)}`,
    `   └─ Waktu: ${formatWIB ? formatWIB(rev.created_at) : rev.created_at}`,
  ].join('\n')).join('\n\n');

  return [
    `🚨 *ANTREAN TINJAUAN MANUAL (${reviews.length})*`,
    `_Tidak ada auto-refund — cek & putuskan manual._`,
    '',
    body,
    '',
    DIVIDER,
    `Setelah selesai ditangani, ketik:`,
    `\`/resolve <TRXID>\``,
  ].join('\n');
}

function formatCategoryCaption({ categories = [], page = 0, totalPages = 1, perPage = 10, hintText = '', emptyText = '', isGroup = false }) {
  const start = page * perPage;
  const slice = categories.slice(start, start + perPage);
  const lines = slice.length
    ? slice.map((cat, i) => {
      const badge = Number(cat.stockCount || 0) > 0
        ? `(${formatNumber(cat.stockCount)} stok)`
        : '(kosong)';
      return `*${i + 1}.* *${String(cat.category || '').toUpperCase()}* _${badge}_`;
    })
    : [emptyText || 'Belum ada kategori produk aktif.'];

  const nav = [];
  if (!isGroup && page > 0) nav.push('`p` Prev');
  if (!isGroup && page + 1 < totalPages) nav.push('`n` Next');
  if (!isGroup) nav.push('`0` Menu');

  const out = [
    `👑 *KATEGORI PRODUK*`,
    '',
    lines.join('\n'),
    '',
    `⭐ Halaman *${page + 1}/${totalPages}*`,
    isGroup
      ? `💡 _Swipe-reply pesan ini + angka kategori._`
      : `⚡ _${hintText || `Balas angka 1–${Math.max(1, slice.length)} untuk buka produk.`}_`,
  ];
  if (nav.length) out.push(`🧭 ${nav.join(' · ')}`);
  return out.join('\n');
}

function formatProductListCaption({ category = 'Lainnya', page = 0, totalPages = 1, slice = [], formatrupiah = formatRupiah, isGroup = false }) {
  const body = slice.length
    ? slice.map((p, i) => {
      const stockNum = Number.isFinite(p.stok) ? p.stok : 0;
      const stockLabel = stockNum > 0 ? `*${formatNumber(stockNum)}*` : '*Habis*';
      return [
        `*${i + 1}.* *${p.nama}* (\`${p.kode}\`)`,
        `   ${formatMoney(p.harga, formatrupiah)} · Stok ${stockLabel}`,
      ].join('\n');
    }).join('\n\n')
    : '_Belum ada produk di kategori ini._';

  const nav = [];
  if (!isGroup && page > 0) nav.push('`p` Prev');
  if (!isGroup && page + 1 < totalPages) nav.push('`n` Next');
  if (!isGroup) {
    nav.push('`b` Kategori');
    nav.push('`0` Menu');
  }

  const out = [
    `📦 *${String(category).toUpperCase()}*`,
    '',
    body,
    '',
    `⭐ Halaman *${page + 1}/${totalPages}*`,
    isGroup
      ? `💡 _Swipe-reply angka untuk detail, atau_ \`1 beli\``
      : `⚡ _Balas angka produk untuk lihat detail._`,
  ];
  if (nav.length) out.push(`🧭 ${nav.join(' · ')}`);
  return out.join('\n');
}

function formatPopularCaption({ items = [], page = 1, totalPages = 1, formatrupiah = formatRupiah, isGroup = false }) {
  const body = items.length
    ? items.map((p, i) => {
      const stockText = Number(p.stok || 0) > 0 ? `Stok *${formatNumber(p.stok)}*` : '*Habis*';
      return [
        `*${i + 1}.* *${p.nama}* (\`${p.kode}\`)`,
        `   ${formatMoney(p.harga, formatrupiah)} · ${stockText} · Terjual *${formatNumber(p.terjual)}*`,
      ].join('\n');
    }).join('\n\n')
    : '_Belum ada produk populer saat ini._';

  const nav = [];
  if (!isGroup && page > 1) nav.push('`p` Prev');
  if (!isGroup && page < totalPages) nav.push('`n` Next');
  if (!isGroup) nav.push('`0` Menu');

  const out = [
    `⭐ *PRODUK POPULER*`,
    '',
    body,
    '',
    `⭐ Halaman *${page}/${totalPages}*`,
    isGroup
      ? `💡 _Swipe-reply angka untuk detail, atau_ \`1 beli\``
      : `⚡ _Balas angka produk untuk lihat detail._`,
  ];
  if (nav.length) out.push(`🧭 ${nav.join(' · ')}`);
  return out.join('\n');
}

function formatReadyStockCaption({ items = [], page = 0, totalPages = 1, perPage = 10, formatrupiah = formatRupiah }) {
  const start = page * perPage;
  const slice = items.slice(start, start + perPage);
  const body = slice.length
    ? slice.map((p, i) => [
      `*${i + 1}.* *${p.nama}* (\`${p.kode}\`)`,
      `   ${formatMoney(p.harga, formatrupiah)} · Stok *${formatNumber(p.stok)} pcs*`,
    ].join('\n')).join('\n\n')
    : '_Stok semua produk lagi kosong. Tunggu restock ya!_';

  const nav = [];
  if (page > 0) nav.push('`p` Prev');
  if (page + 1 < totalPages) nav.push('`n` Next');
  nav.push('`0` Menu');

  return [
    `📦 *STOK READY SAAT INI*`,
    '',
    body,
    '',
    `⭐ Halaman *${page + 1}/${totalPages}*`,
    `⚡ _Balas angka produk untuk lihat detail._`,
    `🧭 ${nav.join(' · ')}`,
  ].join('\n');
}

function formatSearchCaption({ query = '', items = [], formatrupiah = formatRupiah, isGroup = false }) {
  const body = items.length
    ? items.map((p, i) => {
      const stockLabel = Number(p.stok || 0) > 0 ? `*${formatNumber(p.stok)}*` : '*Habis*';
      return [
        `*${i + 1}.* *${p.nama}* (\`${p.kode}\`)`,
        `   ${formatMoney(p.harga, formatrupiah)} · Stok ${stockLabel}`,
      ].join('\n');
    }).join('\n\n')
    : `_Produk "${query}" tidak ditemukan._`;

  return [
    `🔍 *HASIL CARI: "${query}"*`,
    '',
    body,
    '',
    items.length
      ? (isGroup
        ? `💡 _Swipe-reply angka untuk detail, atau_ \`1 beli\``
        : `⚡ _Balas angka 1–${items.length} untuk detail · \`0\` Menu_`)
      : `⚡ _Coba kata kunci lain atau ketik \`menu\`._`,
  ].join('\n');
}

function formatFlashSaleCaption({ items = [], page = 0, totalPages = 1, caption = '', emptyText = '', formatrupiah = formatRupiah, isGroup = false, nowMs = Date.now() }) {
  const body = items.length
    ? items.map((item, i) => {
      const normalPrice = Number(item.harga || 0);
      const salePrice = Number(item.sale_price || 0);
      const savePct = normalPrice > salePrice && normalPrice > 0
        ? Math.round(((normalPrice - salePrice) / normalPrice) * 100)
        : 0;
      const available = Math.min(Number(item.quota_remaining || 0), Number(item.stock || 0));
      const left = formatCountdown(item.end_at, nowMs);
      return [
        `*${i + 1}.* *${item.nama}* (\`${item.kode}\`)`,
        `   ├─ Promo: *${formatMoney(salePrice, formatrupiah)}*${savePct > 0 ? ` _(-${savePct}%)_` : ''}`,
        `   └─ Kuota: *${formatNumber(available)}*${left ? ` · Sisa *${left}*` : ''}`,
      ].join('\n');
    }).join('\n\n')
    : `_${emptyText || 'Belum ada flash sale aktif sekarang.'}_`;

  const nav = [];
  if (!isGroup && page > 0) nav.push('`p` Prev');
  if (!isGroup && page + 1 < totalPages) nav.push('`n` Next');
  if (!isGroup) nav.push('`0` Menu');

  const out = [
    `🔥 *FLASH SALE AKTIF*`,
    caption ? `_${caption}_` : '',
    '',
    body,
    '',
    items.length ? `⭐ Halaman *${page + 1}/${totalPages}*` : '',
    items.length
      ? (isGroup
        ? `💡 _Swipe-reply_ \`1 beli\` _untuk langsung order (DM)!_`
        : `⚡ _Balas angka promo sebelum kuota habis!_`)
      : '',
    nav.length ? `🧭 ${nav.join(' · ')}` : '',
  ].filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== ''));
  return out.join('\n');
}

function formatProductDetailCaption({
  item,
  bulkTiers = [],
  hasAlert = false,
  isFlashSale = false,
  isGroup = false,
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
      ? `├─ Promo: *${formatMoney(price, formatrupiah)}* (~${formatMoney(item.harga, formatrupiah)}~)`
      : `├─ Harga: *${formatMoney(price, formatrupiah)}*`,
    `├─ Stok: *${stok > 0 ? `${formatNumber(stok)} pcs` : 'HABIS'}*`,
    `└─ Terjual: *${formatNumber(item.terjual || 0)} pcs*`,
  ];

  if (!isFlashSale && Array.isArray(bulkTiers) && bulkTiers.length) {
    lines.push('', `🏷️ *Harga Grosir:*`);
    for (const tier of bulkTiers) {
      const tierPrice = Number(tier.price_per_unit ?? tier.unit_price ?? 0);
      lines.push(`• Min. *${tier.min_qty} pcs* → *${formatMoney(tierPrice, formatrupiah)}*/pcs`);
    }
  }

  if (item.deskripsi) {
    lines.push('', `📝 *Deskripsi:*`, String(item.deskripsi).trim());
  }

  if (item.snk) {
    lines.push('', `🛡️ *S&K Garansi:*`, String(item.snk).trim());
  }

  lines.push('', DIVIDER);
  if (isGroup) {
    if (stok > 0) {
      lines.push(`⚡ Order via DM: \`.beli ${item.kode} 1\``);
      if (!isFlashSale && Array.isArray(bulkTiers) && bulkTiers.length) {
        lines.push(`🏷️ Hitung grosir: \`.harga ${item.kode} 3\``);
      }
    } else {
      lines.push(`😔 _Stok habis. Chat DM bot untuk pengingat restock._`);
    }
    return lines.join('\n');
  }

  if (stok > 0) {
    lines.push(
      `⚡ *Cara Beli:*`,
      `• Balas angka qty (contoh: \`1\` / \`3\`)`,
      `• Cepat: \`1 qris\` atau \`1 saldo\``
    );
    if (footerHint) lines.push(`_${footerHint}_`);
    lines.push(`🧭 \`b\` Kembali · \`0\` Menu`);
  } else {
    lines.push(
      `😔 *Stok sedang habis.*`,
      hasAlert
        ? `🔔 Pengingat restock aktif. Ketik \`ingatkan\` untuk stop.`
        : `🔔 Balas *1* atau \`ingatkan\` agar bot chat saat restock!`,
      `🧭 \`b\` Kembali · \`0\` Menu`
    );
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
  const priceTag = isFlashSale ? ' (Promo)' : isBulkTier ? ' (Grosir)' : '';
  const lines = [
    `🧾 *RINGKASAN CHECKOUT*`,
    '',
    `├─ Produk: *${item.nama}*`,
    `├─ Kode: \`${item.kode}\` ×*${formatNumber(quantity)}*`,
    `├─ Satuan: *${formatMoney(unitPrice, formatrupiah)}*${priceTag}`,
    `├─ Subtotal: *${formatMoney(subtotal, formatrupiah)}*`,
    discount > 0 ? `├─ Voucher \`${voucherCode}\`: *-${formatMoney(discount, formatrupiah)}*` : '',
    `├─ *TOTAL: ${formatMoney(total, formatrupiah)}*`,
    `└─ Saldo: *${formatMoney(saldo, formatrupiah)}* ${canPaySaldo ? '✅' : '_(kurang)_'}`,
    '',
    footerText ? `_${footerText}_` : '',
    DIVIDER,
    `💳 *PILIH PEMBAYARAN*`,
    `*1.* 📲 Bayar *QRIS Otomatis*`,
    `*2.* 💎 Bayar *Saldo Dompet*${canPaySaldo ? '' : ' _(kurang)_'}`,
    !isFlashSale ? `*3.* 🎟️ ${voucherCode ? 'Ganti / Hapus Voucher' : 'Pakai Voucher'}` : '',
    `*4.* 🔢 Ubah Jumlah`,
    '',
    `🧭 \`b\` Detail · \`0\` Batal`,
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
    `├─ ID: \`${trxid}\``,
    `├─ Item: *${itemName}*${quantity > 1 ? ` ×${quantity}` : ''}`,
    subtotal > 0 ? `├─ Nominal: *${formatMoney(subtotal, formatrupiah)}*` : '',
    discount > 0 ? `├─ Voucher: *-${formatMoney(discount, formatrupiah)}*` : '',
    fee > 0 ? `├─ Kode Unik: *+${formatMoney(fee, formatrupiah)}*` : '',
    `├─ *TOTAL PAS: ${formatMoney(totalAmount, formatrupiah)}*`,
    `└─ Batas: *${expiresMinutes} mnt*${deadlineText ? ` (${deadlineText})` : ''}`,
    '',
    `> ${hintText || `Scan QRIS & transfer persis ${formatMoney(totalAmount, formatrupiah)}. Verifikasi otomatis ±10 detik.`}`,
    '',
    `• Ketik \`cek\` / \`udah bayar\` — cek status`,
    `• Ketik \`batal\` — batalkan tagihan`,
    `_(Jangan batal jika sudah transfer!)_`,
  ].filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== ''));

  return lines.join('\n');
}

function formatWalletCaption({ displayName, userId, saldo = 0, totalSpend = 0, monthlyItems = 0, hintText = '', formatrupiah = formatRupiah }) {
  return [
    `💎 *DOMPET & TOP UP SALDO*`,
    '',
    `├─ Nama: *${displayName || 'Pelanggan'}*`,
    `├─ WA: \`${userId}\``,
    `├─ Saldo: *${formatMoney(saldo, formatrupiah)}*`,
    `├─ Belanja: *${formatMoney(totalSpend, formatrupiah)}*`,
    `└─ Bulan Ini: *${formatNumber(monthlyItems)} pcs*`,
    '',
    DIVIDER,
    `💳 *PILIH NOMINAL TOP UP*`,
    `*1.* Rp10.000`,
    `*2.* Rp25.000`,
    `*3.* Rp50.000`,
    `*4.* Rp100.000`,
    `*5.* Rp250.000`,
    '',
    `✨ _${hintText || 'Balas 1–5 atau ketik nominal (contoh: 15000 / 15k). Min. Rp1.000.'}_`,
    `🧭 \`0\` Menu Utama`,
  ].join('\n');
}

function formatHistoryCaption({ items = [], page = 1, totalPages = 1, hintText = '', formatrupiah = formatRupiah, formatWIB }) {
  const body = items.length
    ? items.map((item, i) => [
      `*${i + 1}.* *${item.nama}*`,
      `   ├─ ID: \`${item.trxid || '-'}\``,
      `   ├─ Qty *${Number(item.jumlah || 1)}* · *${formatMoney(item.harga, formatrupiah)}*`,
      `   └─ ${formatWIB ? formatWIB(item.tanggal) : item.tanggal}`,
    ].join('\n')).join('\n\n')
    : '_Belum ada riwayat transaksi. Yuk mulai belanja!_';

  const nav = [];
  if (page > 1) nav.push('`p` Prev');
  if (page < totalPages) nav.push('`n` Next');
  nav.push('`0` Menu');

  return [
    `🧾 *RIWAYAT TRANSAKSI*`,
    '',
    body,
    '',
    `⭐ Halaman *${page}/${totalPages}*`,
    items.length ? `⚡ _${hintText || 'Balas angka untuk detail & akun.'}_` : '',
    `🧭 ${nav.join(' · ')}`,
  ].filter(Boolean).join('\n');
}

function formatHistoryDetailCaption({ detail, showStock = false, formatrupiah = formatRupiah, formatWIB }) {
  const lines = [
    `🧾 *DETAIL TRANSAKSI*`,
    '',
    `├─ ID: \`${detail.trxid}\``,
    `├─ Produk: *${detail.nama}*`,
    `├─ Jumlah: *${Number(detail.jumlah || 1)} pcs*`,
    `├─ Total: *${formatMoney(detail.harga, formatrupiah)}*`,
    `├─ Metode: *${String(detail.payment || '-').toUpperCase()}*`,
    `└─ Waktu: ${formatWIB ? formatWIB(detail.tanggal) : detail.tanggal}`,
  ];

  if (showStock && Array.isArray(detail.stockLines) && detail.stockLines.length) {
    const formattedLines = detail.stockLines.map((line) => formatCustomerStockLine(line)).join('\n');
    lines.push(
      '',
      DIVIDER,
      `🔑 *DATA AKUN KAMU*`,
      `_Format: Email | Password_`,
      '```',
      formattedLines,
      '```'
    );

    const tmailAccess = detail.product?.has_tmail ? String(detail.product?.tmail_access || '').trim() : '';
    if (tmailAccess) {
      lines.push('', `📬 *AKSES TMAIL / OTP*`, `> ${tmailAccess}`);
    }
  }

  lines.push('', DIVIDER, `⚡ *AKSI CEPAT*`);
  if (!showStock && Array.isArray(detail.stockLines) && detail.stockLines.length) {
    lines.push(`*1.* 🔑 Lihat Data Akun (\`akun\`)`);
  }
  if (detail.kode && detail.kode !== 'TOPUP') {
    if (detail.canReorder) lines.push(`*2.* 🔁 Beli Lagi (\`beli\`)`);
    lines.push(`*3.* 🛡️ Klaim Garansi (\`garansi\`)`);
    if (!detail.rating) lines.push(`• Kirim rating: \`rate 5\``);
  }
  lines.push(`🧭 \`b\` Riwayat · \`0\` Menu`);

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
    trxid ? `├─ ID: \`${trxid}\`` : '',
    `├─ Produk: *${productName}*`,
    `├─ Jumlah: *${Number(quantity || 0)} pcs*`,
    `├─ Satuan: *${formatMoney(unitPrice, formatrupiah)}*`,
    `├─ Subtotal: *${formatMoney(subtotal, formatrupiah)}*`,
    discount > 0 ? `├─ Voucher: *-${formatMoney(discount, formatrupiah)}*` : '',
    fee > 0 ? `├─ Kode Unik: *+${formatMoney(fee, formatrupiah)}*` : '',
    `├─ Total: *${formatMoney(total ?? subtotal, formatrupiah)}*`,
    payment ? `├─ Metode: *${payment}*` : '',
    dateText ? `└─ Waktu: ${dateText}` : '',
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
        `_Format: Email | Password_`,
      ].filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== '')).join('\n')
      : [
        `📦 *DATA AKUN (${index + 1}/${stockBlocks.length})*`,
        `_Format: Email | Password_`,
      ].join('\n');

    const footerParts = [];
    if (isLast) {
      if (cleanTmail) {
        footerParts.push(`📬 *AKSES TMAIL / OTP*\n> ${cleanTmail}`);
      }
      if (terms) {
        footerParts.push(`🛡️ *S&K Garansi*\n_${terms}_`);
      }
      footerParts.push(`✨ Terima kasih sudah belanja di *${botName || 'KabeyyaB2B'}* 🍓`);
      footerParts.push(`🧭 \`rate 5\` Rating · \`garansi\` Kendala · \`menu\` Menu`);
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
    `├─ Stok: *${formatNumber(stockCount)} pcs*`,
    `└─ Harga: *${formatMoney(price, formatrupiah)}*`,
    '',
    `⚡ Ketik \`beli ${productCode}\` sebelum kehabisan!`,
  ].join('\n');
}

function formatWarrantyReport({ detail, contactText = '', formatWIB }) {
  return [
    `🛡️ *FORMAT KLAIM GARANSI*`,
    '',
    `Salin format di bawah lalu kirim ke Admin:`,
    '',
    `> Halo Admin, saya butuh bantuan:`,
    `> • ID: ${detail.trxid}`,
    `> • Produk: ${detail.nama}`,
    `> • Qty: ${Number(detail.jumlah || 1)} pcs`,
    `> • Waktu: ${formatWIB ? formatWIB(detail.tanggal) : detail.tanggal}`,
    `> • Kendala: (jelaskan di sini)`,
    contactText ? `\n💬 *Kontak Admin:*\n${contactText}` : '',
  ].filter(Boolean).join('\n');
}

function formatTestimoniPost({ buyerName, productName, quantity = 1, rating = 5, botName = '' }) {
  const stars = '⭐'.repeat(Math.min(5, Math.max(1, Number(rating) || 5)));
  return [
    `✨ *TESTIMONI TERVERIFIKASI*`,
    '',
    `├─ Pembeli: *${maskBuyerName(buyerName)}*`,
    `├─ Produk: *${productName}* (${Number(quantity || 1)} pcs)`,
    `└─ Rating: ${stars} *(${rating}/5)*`,
    '',
    `_Terima kasih sudah belanja di_ *${botName || 'KabeyyaB2B'}*!`,
  ].join('\n');
}

function formatMentionTag(mentionJid = '', fallbackName = 'Kak') {
  const clean = String(mentionJid || '').trim();
  if (clean && clean.includes('@')) {
    const userPart = clean.split('@')[0].split(':')[0];
    if (userPart) return `@${userPart}`;
  }
  return `*${fallbackName || 'Kak'}*`;
}

function formatDmMemberMenuCaption({
  botName = 'KABEYYA B2B',
  userId,
  displayName,
  saldo = 0,
  totalSpend = 0,
  groupInviteUrl = '',
  formatrupiah = formatRupiah,
}) {
  const title = String(botName || 'KABEYYA B2B').toUpperCase();
  const lines = [
    `🍓 *${title} — CHAT PRIBADI*`,
    `_Akun Terverifikasi ✅_`,
    '',
    `💎 *Akun Kamu*`,
    `├─ Nama: *${displayName || 'Pelanggan'}*`,
    `├─ WA: \`${userId}\``,
    `├─ Saldo: *${formatMoney(saldo, formatrupiah)}*`,
    `└─ Belanja: *${formatMoney(totalSpend, formatrupiah)}*`,
    '',
    DIVIDER,
    `🔐 *MENU PRIBADI (CP)*`,
    `*1.* 💎 Dompet & Top Up Saldo`,
    `*2.* 🧾 Riwayat & Data Akun`,
    `*3.* 💡 Cara Order & FAQ`,
    `*4.* 💬 Hubungi Admin / CS`,
    '',
    DIVIDER,
    `🛍️ *MAU CEK STOK / BELANJA?*`,
    `Cek stok & mulai transaksi wajib`,
    `di *Grup Resmi* ya biar makin ramai!`,
    `Ketik \`.stok\` atau \`.menu\` di grup.`,
  ];
  if (groupInviteUrl) {
    lines.push(`👉 Grup Resmi: ${groupInviteUrl}`);
  }
  return lines.join('\n');
}

function formatGroupOnlyShopNotice({ groupInviteUrl = '' } = {}) {
  const lines = [
    `🛍️ *BELANJA & CEK STOK DI GRUP YA!*`,
    '',
    `Untuk cek stok, lihat katalog, atau`,
    `mulai order, silakan ketik di`,
    `*Grup Resmi* kami agar grup tetap`,
    `interaktif & update:`,
    '',
    `• \`.stok\` — Papan stok ready`,
    `• \`.menu\` — Semua menu grup`,
    `• \`.beli <kode>\` — Mulai order`,
  ];
  if (groupInviteUrl) {
    lines.push('', `👉 Masuk Grup: ${groupInviteUrl}`);
  }
  lines.push('', `_Pembayaran & data akun tetap dikirim aman di CP ini._`);
  return lines.join('\n');
}

function formatNotGroupMemberNotice({ botName = 'KABEYYA B2B', groupInviteUrl = '' } = {}) {
  const title = String(botName || 'KABEYYA B2B').toUpperCase();
  const lines = [
    `🔒 *KHUSUS MEMBER GRUP RESMI*`,
    '',
    `Bot *${title}* hanya melayani`,
    `member yang sudah tergabung di`,
    `Grup Resmi toko kami.`,
  ];
  if (groupInviteUrl) {
    lines.push('', `👉 *Gabung Grup Resmi di sini:*`, groupInviteUrl);
  } else {
    lines.push('', `_Hubungi Admin untuk mendapatkan link Grup Resmi._`);
  }
  lines.push('', `_Setelah gabung, chat lagi ke sini dengan teks apa saja untuk verifikasi singkat ya!_`);
  return lines.join('\n');
}

function formatMathVerificationPrompt({
  botName = 'KABEYYA B2B',
  displayName = 'Kak',
  question,
  retryNote = '',
}) {
  const title = String(botName || 'KABEYYA B2B').toUpperCase();
  const lines = [
    `🛡️ *VERIFIKASI MEMBER — ${title}*`,
    '',
    retryNote || `Halo *${displayName}*! Data akunmu sudah dicatat. Jawab 1 soal simpel dulu agar bisa pakai bot di Grup & CP:`,
    '',
    `🧮 Berapa hasil dari: *${question}* ?`,
    '',
    `⚡ _Balas angkanya saja (berlaku 5 mnt)._`,
  ];
  return lines.join('\n');
}

function formatVerificationSuccessNotice({ displayName = 'Kak', groupInviteUrl = '' } = {}) {
  const lines = [
    `✅ *VERIFIKASI BERHASIL!*`,
    '',
    `Selamat datang, *${displayName}*! 🎉`,
    `Akun kamu sekarang sudah aktif`,
    `dan terdata di sistem kami.`,
    '',
    `🛍️ *Langkah Belanja:*`,
    `1. Buka *Grup Resmi* lalu ketik \`.stok\` atau \`.menu\``,
    `2. Order via \`.beli <kode>\` atau *swipe-reply*`,
    `3. Bayar & terima akun otomatis di CP ini!`,
  ];
  if (groupInviteUrl) {
    lines.push('', `👉 Grup Resmi: ${groupInviteUrl}`);
  }
  return lines.join('\n');
}

function formatGroupVerifyNotice({ mentionJid = '', displayName = 'Kak', dmLink = '' } = {}) {
  const tag = formatMentionTag(mentionJid, displayName);
  const lines = [
    `👋 Halo ${tag}, verifikasi akun sebentar dulu ya sebelum pakai bot!`,
    `Chat teks apa saja (mis. \`halo\`) ke CP bot ini lalu jawab 1 soal hitung simpel.`,
  ];
  if (dmLink) {
    lines.push(`👉 Tap CP Bot: ${dmLink}`);
  }
  return lines.join('\n');
}

function formatGroupQrisSentNotice({
  mentionJid = '',
  displayName = 'Kak',
  productName = 'Pesanan',
  expiresMinutes = 12,
  isTopup = false,
}) {
  const tag = formatMentionTag(mentionJid, displayName);
  return [
    `📲 *TAGIHAN QRIS TERKIRIM*`,
    `Halo ${tag}, QRIS ${isTopup ? '*Top Up Saldo*' : `untuk *${productName}*`} sudah dikirim ke Chat Pribadi (CP) kamu ya!`,
    `⏳ Selesaikan pembayaran dalam *${expiresMinutes} menit* agar langsung diproses otomatis.`,
  ].join('\n');
}

function formatGroupOrderSuccessNotice({
  mentionJid = '',
  displayName = 'Kak',
  trxid = '-',
  productName = 'Produk',
  quantity = 1,
  botName = 'KABEYYA B2B',
  flashQuotaLeft = null,
}) {
  const tag = formatMentionTag(mentionJid, displayName);
  const lines = [
    `🎉 *TRANSAKSI BERHASIL!*`,
    `Terima kasih ${tag} sudah berbelanja di *${String(botName || 'KABEYYA B2B').toUpperCase()}* 🍓`,
    '',
    `├─ ID: \`${trxid}\``,
    `├─ Produk: *${productName}*${Number(quantity || 1) > 1 ? ` ×${Number(quantity)}` : ''}`,
    `└─ Status: *Terkirim otomatis ke CP* ✅`,
  ];
  if (flashQuotaLeft !== null && Number.isFinite(Number(flashQuotaLeft)) && Number(flashQuotaLeft) > 0 && Number(flashQuotaLeft) <= 3) {
    lines.push(`🔥 *Promo hampir habis! Sisa ${Number(flashQuotaLeft)} kuota lagi!*`);
  }
  lines.push('', `_Mau order juga? Ketik_ \`.stok\` _atau_ \`.menu\` _di grup!_`);
  return lines.join('\n');
}

function formatGroupRestockCard({
  productName,
  productCode,
  addedCount = 0,
  stockCount = 0,
  price = 0,
  formatrupiah = formatRupiah,
}) {
  return [
    `🔔 *RESTOCK BARU MASUK!*`,
    '',
    `*1.* *${productName}* (\`${productCode}\`)`,
    `├─ Baru Masuk: *+${formatNumber(addedCount)} pcs*`,
    `├─ Total Ready: *${formatNumber(stockCount)} pcs*`,
    `└─ Harga: *${formatMoney(price, formatrupiah)}*`,
    '',
    `⚡ _Swipe-reply_ \`1 beli\` _atau ketik_ \`.beli ${productCode}\` _sebelum kehabisan!_`,
  ].join('\n');
}

function formatPersonalRestockDm({
  displayName = 'Kak',
  productName,
  productCode,
  stockCount = 0,
  price = 0,
  groupInviteUrl = '',
  variantIndex = 0,
  formatrupiah = formatRupiah,
}) {
  const openings = [
    `Halo *${displayName}*! Produk wishlist kamu baru saja diisi stoknya:`,
    `Hai *${displayName}*, stok produk yang kamu tunggu baru masuk nih:`,
    `Kabar baik *${displayName}*! Produk incaran kamu sudah ready kembali:`,
  ];
  const opening = openings[Math.abs(Number(variantIndex || 0)) % openings.length];
  const lines = [
    `🔔 *STOK YANG KAMU TUNGGU READY!*`,
    '',
    opening,
    '',
    `📦 *${productName}* (\`${productCode}\`)`,
    `├─ Stok Ready: *${formatNumber(stockCount)} pcs*`,
    `└─ Harga: *${formatMoney(price, formatrupiah)}*`,
    '',
    `⚡ Yuk langsung ketik \`.beli ${productCode}\` di *Grup Resmi* sebelum kehabisan!`,
  ];
  if (groupInviteUrl) {
    lines.push(`👉 Grup Resmi: ${groupInviteUrl}`);
  }
  return lines.join('\n');
}

function formatMaintenanceNotice({ message = '', contactText = '' }) {
  return [
    `🛡️ *TOKO SEDANG PEMELIHARAAN*`,
    '',
    message || 'Toko sedang pemeliharaan singkat untuk restock & pengecekan sistem. Tunggu sebentar ya!',
    contactText ? `\n💬 *Info / Bantuan:*\n${contactText}` : '',
  ].filter(Boolean).join('\n');
}

function formatError(title, detail, action = 'Ketik `menu` untuk kembali ke Menu Utama.') {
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
  formatCountdown,
  formatMentionTag,
  formatCustomerStockLine,
  extractFirstHttpUrl,
  splitStockBlocks,
  maskBuyerName,
  formatHomeCaption,
  formatDmMemberMenuCaption,
  formatGroupOnlyShopNotice,
  formatNotGroupMemberNotice,
  formatMathVerificationPrompt,
  formatVerificationSuccessNotice,
  formatGroupVerifyNotice,
  formatGroupQrisSentNotice,
  formatGroupOrderSuccessNotice,
  formatGroupRestockCard,
  formatPersonalRestockDm,
  formatOwnerHomeCaption,
  formatGroupMenuCaption,
  formatGroupStockBoard,
  formatPriceCalculatorCaption,
  formatGroupSnkCaption,
  formatGroupRedirectNotice,
  formatManualReviewList,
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
