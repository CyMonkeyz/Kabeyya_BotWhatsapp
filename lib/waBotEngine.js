'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
const { resolvePricing, validateOrderQuantity } = require('./pricing');
const { formatShomerchUserError } = require('./shomerchClient');
const { writeStrawberryQrisFrame } = require('./qrisFrame');
const { createTokenBucketGuard } = require('./abuseGuard');
const { DEFAULT_BOT_SETTINGS, BOT_COPY, orderGuide } = require('./messages');
const {
  formatNumber,
  formatRupiah,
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
  formatWarrantyReport,
  formatTestimoniPost,
  formatMaintenanceNotice,
  formatError,
} = require('./waMessages');

dayjs.extend(utc);
dayjs.extend(timezone);

const TOPUP_PRESETS = [10_000, 25_000, 50_000, 100_000, 250_000];
const MAX_TOPUP_AMOUNT = 10_000_000;
const MIN_QRIS_AMOUNT = 1_000;
const DEFAULT_QR_EXPIRES_SEC = 720; // Tetap 12 menit
const PER_PAGE = 10;
const HISTORY_PER_PAGE = 5;
const POPULAR_PER_PAGE = 5;

const SESSION_TTL_MS = Object.freeze({
  saldo_confirm: 3 * 60 * 1000,
  topup_confirm: 3 * 60 * 1000,
  checkout: 10 * 60 * 1000,
  voucher_input: 10 * 60 * 1000,
  qty_input: 10 * 60 * 1000,
  default: 30 * 60 * 1000,
});

const MOVED_ADMIN_COMMANDS = new Set([
  '/addproduk', '/delproduk', '/addstok', '/editstok', '/editnama',
  '/editkode', '/editharga', '/editdeskripsi', '/editsnk',
  '/listuser', '/deluser', '/addvoucher', '/delvoucher', '/ownermenu',
]);

function formatWIB(isoString) {
  if (!isoString) return '-';
  const d = dayjs(isoString);
  if (!d.isValid()) return String(isoString);
  return `${d.tz('Asia/Jakarta').format('DD/MM/YYYY HH:mm')} WIB`;
}

function sanitizeUserText(value = '', maxLen = 120) {
  return String(value || '')
    .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[*_~`]/g, '')
    .trim()
    .slice(0, maxLen);
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i.test(String(value || '').trim());
}

function parseCredentialInput(requirement, text) {
  const raw = String(text || '').trim();
  if (requirement === 'email') {
    if (!isValidEmail(raw)) return null;
    return { email: raw, password: '' };
  }
  if (requirement === 'email_password') {
    const [email, ...rest] = raw.split('|');
    const password = rest.join('|').trim();
    if (!isValidEmail(email) || !password) return null;
    return { email: email.trim(), password };
  }
  return { email: '', password: '' };
}

function credentialPrompt(requirement, productName) {
  if (requirement === 'email_password') {
    return [
      `🔐 *DATA AKUN UNTUK PRODUK*`,
      '',
      `├─ Produk: *${productName}*`,
      `└─ Format: \`email@example.com|password\``,
      '',
      `_Kirim email dan password tujuan. Data kamu disimpan terenkripsi._`,
    ].join('\n');
  }
  return [
    `🔐 *EMAIL UNTUK PRODUK*`,
    '',
    `├─ Produk: *${productName}*`,
    `└─ Contoh: \`email@example.com\``,
    '',
    `_Kirim alamat email yang ingin digunakan untuk produk ini._`,
  ].join('\n');
}

function generateTrxId(prefix = 'KBY') {
  const stamp = dayjs().tz('Asia/Jakarta').format('YYMMDDHHmmss');
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `${prefix}-${stamp}-${rand}`;
}

function parsePositiveInt(text) {
  const clean = String(text || '').trim().replace(/[.,\s]/g, '');
  if (!/^\d+$/.test(clean)) return null;
  const n = Number(clean);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Parser nominal top up ramah user:
 * Menerima "15000", "15.000", "Rp 15.000", "15k", "15rb", "15 ribu", "1.5jt".
 */
function parseTopupAmountInput(text) {
  const raw = String(text || '')
    .trim()
    .toLowerCase()
    .replace(/^rp\.?\s*/i, '')
    .trim();
  if (!raw) return null;

  const kMatch = /^(\d+(?:[.,]\d+)?)\s*(?:k|rb|ribu)$/i.exec(raw);
  if (kMatch) {
    const num = Number(kMatch[1].replace(',', '.'));
    if (!Number.isFinite(num) || num <= 0) return null;
    const result = Math.round(num * 1000);
    return Number.isSafeInteger(result) && result > 0 ? result : null;
  }

  const mMatch = /^(\d+(?:[.,]\d+)?)\s*(?:jt|juta|m)$/i.exec(raw);
  if (mMatch) {
    const num = Number(mMatch[1].replace(',', '.'));
    if (!Number.isFinite(num) || num <= 0) return null;
    const result = Math.round(num * 1_000_000);
    return Number.isSafeInteger(result) && result > 0 ? result : null;
  }

  return parsePositiveInt(raw);
}

function createWhatsAppBotEngine({
  db,
  waClient,
  shomerchClient,
  paymentVerifier = null,
  settings = {},
  dataDir = path.resolve(process.cwd(), 'Database'),
  rootDir = process.cwd(),
  isDatabaseReady = () => true,
  qrisRateLimit = { capacity: 3, windowMs: 5 * 60 * 1000, postCancelCooldownMs: 20_000 },
  now = () => Date.now(),
  logger = console,
} = {}) {
  const sessions = new Map();
  const userLocks = new Map();
  const ownerAlertCooldown = new Map();
  const cancelCooldownUntil = new Map();
  const rateGuard = createTokenBucketGuard({ maxEntries: 10_000 });
  const qrisRateGuard = createTokenBucketGuard({ maxEntries: 10_000 });
  const qrDir = path.join(dataDir, 'QR');
  let activeVerifier = paymentVerifier;

  if (!fs.existsSync(qrDir)) fs.mkdirSync(qrDir, { recursive: true });

  const ownerSet = new Set(Array.isArray(settings.OwnerPhones) ? settings.OwnerPhones.map(String) : []);

  // Bersihkan sesi idle & cooldown lama secara berkala agar RAM tetap ringan.
  const sessionGcTimer = setInterval(() => {
    const currentNow = now();
    for (const [key, sess] of sessions.entries()) {
      const ttl = SESSION_TTL_MS[sess?.mode] || SESSION_TTL_MS.default;
      if (currentNow - Number(sess?.updatedAt || 0) > Math.max(ttl, SESSION_TTL_MS.default)) {
        sessions.delete(key);
      }
    }
    for (const [key, until] of cancelCooldownUntil.entries()) {
      if (currentNow >= until) cancelCooldownUntil.delete(key);
    }
  }, 15 * 60 * 1000);
  sessionGcTimer.unref?.();

  function setPaymentVerifier(verifier) {
    activeVerifier = verifier;
  }

  function runtimeSetting(key, fallback = '') {
    try {
      const saved = db.getSettings();
      if (saved && saved[key] !== undefined && String(saved[key]).trim() !== '') {
        return String(saved[key]).trim();
      }
    } catch {}
    if (fallback !== undefined && fallback !== null && String(fallback).trim() !== '') {
      return String(fallback).trim();
    }
    return DEFAULT_BOT_SETTINGS[key] ?? '';
  }

  function runtimeBotName() {
    return runtimeSetting('BOT_NAME', settings.NamaBot || 'Kabeyya Auto Order');
  }

  function runtimeImagePath() {
    const raw = runtimeSetting('BOT_IMAGE_PATH', settings.ImagePath || './KabeyyaImage.jpg');
    if (!raw) return '';
    return path.isAbsolute(raw) ? raw : path.resolve(rootDir, raw);
  }

  function runtimeContactText() {
    const cs = runtimeSetting('CUSTOMER_SERVICE', settings.CS || '');
    const url = runtimeSetting('OWNER_CONTACT_URL', settings.OWNER_CONTACT_URL || '');
    const store = runtimeSetting('CHANNEL_STORE', settings.ChannelStore || '');
    const parts = [];
    if (cs) parts.push(cs);
    if (url && !cs.includes(url)) parts.push(url);
    if (store) parts.push(`\n📢 *Info Toko:*\n${store}`);
    return parts.join('\n') || 'Hubungi admin toko untuk bantuan.';
  }

  function logGroupTarget() {
    return runtimeSetting('WA_LOG_GROUP', settings.WaLogGroup || '');
  }

  function testimoniGroupTarget() {
    return runtimeSetting('WA_TESTIMONI_GROUP', settings.WaTestimoniGroup || '');
  }

  function isOwner(whatsappId) {
    return ownerSet.has(String(whatsappId || '').trim());
  }

  function isMaintenanceEnabled() {
    const raw = runtimeSetting('MAINTENANCE_MODE', 'false').toLowerCase();
    return ['1', 'true', 'yes', 'on'].includes(raw);
  }

  function getSession(userId) {
    const key = String(userId);
    let sess = sessions.get(key);
    if (!sess) {
      sess = { mode: 'home', updatedAt: now() };
      sessions.set(key, sess);
    }
    return sess;
  }

  function setSession(userId, patch = {}) {
    const prev = getSession(userId);
    const nextMode = patch.mode ?? prev.mode ?? 'home';
    const ttl = SESSION_TTL_MS[nextMode] || SESSION_TTL_MS.default;
    const ts = now();
    const next = {
      ...prev,
      ...patch,
      mode: nextMode,
      updatedAt: ts,
      expiresAt: ts + ttl,
    };
    sessions.set(String(userId), next);
    return next;
  }

  function resetSession(userId, keep = {}) {
    const prev = sessions.get(String(userId)) || {};
    const ts = now();
    const next = {
      mode: 'home',
      lastTransactionId: prev.lastTransactionId || null,
      updatedAt: ts,
      expiresAt: ts + SESSION_TTL_MS.default,
      ...keep,
    };
    sessions.set(String(userId), next);
    return next;
  }

  function isSessionExpired(sess) {
    if (!sess || sess.mode === 'home') return false;
    const exp = Number(sess.expiresAt || 0);
    if (exp > 0) return now() > exp;
    const ttl = SESSION_TTL_MS[sess.mode] || SESSION_TTL_MS.default;
    return now() - Number(sess.updatedAt || 0) > ttl;
  }

  async function withUserLock(userId, fn) {
    const key = String(userId);
    const prev = userLocks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const tail = prev.then(() => gate);
    userLocks.set(key, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (userLocks.get(key) === tail) userLocks.delete(key);
    }
  }

  async function replyText(target, text) {
    return waClient.sendText(target, text);
  }

  async function replyImage(target, imagePath, caption) {
    if (imagePath && fs.existsSync(imagePath)) {
      try {
        return await waClient.sendImage(target, imagePath, caption);
      } catch (err) {
        logger.warn?.('[WhatsApp] Gagal kirim gambar, fallback ke teks:', err?.message || err);
      }
    }
    return waClient.sendText(target, caption);
  }

  async function notifyOwnersPaymentAlert(code, detail, { bypassCooldown = false } = {}) {
    if (!ownerSet.size) return;
    const key = String(code || 'PAYMENT_ALERT');
    const last = ownerAlertCooldown.get(key) || 0;
    if (!bypassCooldown && now() - last < 5 * 60 * 1000) return;
    ownerAlertCooldown.set(key, now());
    const msg = `🚨 *ALERT PAYMENT SHOMERCH*\n\n├─ Kode: \`${key}\`\n└─ Detail: ${detail || 'Periksa koneksi SHOMERCH.'}`;
    for (const ownerPhone of ownerSet) {
      try { await waClient.sendText(ownerPhone, msg); } catch {}
    }
  }

  async function sendTransactionLog(payload) {
    const target = logGroupTarget();
    if (!target) return;
    const safeBuyer = sanitizeUserText(payload.buyerName || 'Pelanggan', 60) || 'Pelanggan';
    const lines = [
      '✅ *TRANSAKSI BERHASIL*',
      `👤 WA: \`${payload.whatsappId}\` (${safeBuyer})`,
      `🛒 Item: ${payload.category || '-'} — *${payload.productName || '-'}*`,
      `📦 Qty: *${Number(payload.quantity || 1)}* | Rp/pcs: *${formatRupiah(payload.unitPrice || 0)}* | Total: *${formatRupiah(payload.total || 0)}*`,
      `💳 Pay: *${String(payload.payment || '-').toUpperCase()}*`,
      `🧾 TRX: \`${payload.trxid || '-'}\` | 🕒 ${payload.dateText || formatWIB(new Date().toISOString())}`,
    ];
    if (payload.email) lines.push(`📩 Email: \`${payload.email}\``);
    try {
      await waClient.sendText(target, lines.join('\n'));
    } catch (err) {
      logger.error?.('[WhatsApp] Gagal mengirim log transaksi:', err?.message || err);
    }
  }

  async function cancelShomerchSilent(refId) {
    const clean = String(refId || '').trim();
    if (!clean || !shomerchClient?.isConfigured?.()) return null;
    try {
      return await shomerchClient.cancelTransaction(clean, { ignoreAlreadyFinal: true });
    } catch (err) {
      logger.warn?.('SHOMERCH cancel warning:', err?.code || err?.message || String(err));
      return null;
    }
  }

  async function renderShomerchQr(tx, outPath, { totalAmount = 0, refId = '' } = {}) {
    const finalAmount = Number(totalAmount || tx?.total_amount || tx?.amount || 0);
    const finalRef = String(refId || tx?.ref_id || '').trim();
    const expiresMinutes = Math.max(1, Math.round(Number(settings.Shomerch?.QrExpiresIn || DEFAULT_QR_EXPIRES_SEC) / 60));
    if (tx?.qr_string) {
      writeStrawberryQrisFrame({
        qrString: String(tx.qr_string),
        totalAmount: finalAmount,
        refId: finalRef,
        merchantName: runtimeBotName() || 'KABEYYA B2B',
        expiresMinutes,
      }, outPath);
      return outPath;
    }
    if (tx?.ref_id) {
      const pngBuffer = await shomerchClient.fetchQrImageBuffer(tx.ref_id, 512);
      fs.writeFileSync(outPath, pngBuffer);
      return outPath;
    }
    throw new Error('QRIS_PAYLOAD_MISSING');
  }

  function safeUnlink(filePath) {
    if (!filePath) return;
    try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch {}
  }

  function getActivePendingPayment(whatsappId) {
    const order = db.getPendingFlow('order', whatsappId);
    if (order?.payment?.status === 'waiting') {
      return { flowType: 'order', data: order };
    }
    const topup = db.getPendingFlow('topup', whatsappId);
    if (topup?.payment?.status === 'waiting') {
      return { flowType: 'topup', data: topup };
    }
    return null;
  }

  function checkQrisCreationAllowed(whatsappId) {
    const cooldownEnd = Number(cancelCooldownUntil.get(String(whatsappId)) || 0);
    if (cooldownEnd > now()) {
      const waitSec = Math.max(1, Math.ceil((cooldownEnd - now()) / 1000));
      return {
        allowed: false,
        message: `⏳ Tunggu *${waitSec} detik* lagi sebelum membuat tagihan QRIS baru ya.`,
      };
    }
    if (qrisRateLimit && Number(qrisRateLimit.capacity || 0) > 0) {
      const res = qrisRateGuard.consume(`qris:${whatsappId}`, {
        capacity: Number(qrisRateLimit.capacity || 3),
        windowMs: Number(qrisRateLimit.windowMs || 5 * 60 * 1000),
      });
      if (!res.allowed) {
        const waitSec = Math.max(1, Math.ceil(res.retryAfterMs / 1000));
        return {
          allowed: false,
          message: `⏳ Kamu sudah membuat beberapa tagihan QRIS dalam waktu singkat. Tunggu sekitar *${waitSec} detik* lagi atau gunakan *Saldo Dompet* ya.`,
        };
      }
    }
    return { allowed: true };
  }

  function getCategoryCredentialRequirement(categoryName) {
    try {
      const name = String(categoryName || '').trim();
      const categories = db.listCategories({ includeInactive: true, includeFallback: true });
      const category = categories.find((cat) => String(cat.name || cat.category || '').toLowerCase() === name.toLowerCase());
      return db.normalizeCredentialRequirement(category?.credential_requirement);
    } catch {
      return 'none';
    }
  }

  function findValidVoucher(voucherCode, productCode, whatsappId) {
    const code = String(voucherCode || '').trim();
    if (!code) return { valid: false, reason: 'EMPTY' };
    const voucher = db.findVoucherLegacy(code);
    if (!voucher || voucher.active === false) return { valid: false, reason: 'NOT_FOUND' };
    if (Number(voucher.limit || 0) <= 0) return { valid: false, reason: 'LIMIT_EXHAUSTED' };
    const eligibleProducts = Array.isArray(voucher.produk) ? voucher.produk : ['all'];
    const pCode = String(productCode || '').trim().toLowerCase();
    const matchesProduct = eligibleProducts.some((c) => {
      const clean = String(c || '').trim().toLowerCase();
      return clean === 'all' || clean === pCode;
    });
    if (!matchesProduct) return { valid: false, reason: 'PRODUCT_MISMATCH' };
    const usedBy = Array.isArray(voucher.user) ? voucher.user.map(String) : [];
    if (usedBy.includes(String(whatsappId))) return { valid: false, reason: 'ALREADY_USED' };
    if (voucher.id && db.hasPendingVoucherReservation?.(voucher.id, whatsappId)) {
      return { valid: false, reason: 'ALREADY_RESERVED' };
    }
    return { valid: true, voucher };
  }

  function computeCheckoutPricing({ item, quantity, voucherCode = '', whatsappId, isFlashSale = false }) {
    const qty = Math.max(1, Number(quantity || 1));
    let unitPrice;
    let isBulkTier = false;
    if (isFlashSale) {
      unitPrice = Number(item.sale_price || 0);
    } else {
      const tiers = db.listBulkTiers(item.id);
      const calc = resolvePricing({ quantity: qty, normalPrice: Number(item.harga || 0), tiers });
      unitPrice = Number(calc.unitPrice || 0);
      isBulkTier = Boolean(calc.bulkTier);
    }
    const subtotal = unitPrice * qty;
    let discount = 0;
    let validVoucherCode = '';
    if (!isFlashSale && voucherCode) {
      const check = findValidVoucher(voucherCode, item.kode, whatsappId);
      if (check.valid) {
        discount = Math.min(subtotal, Math.max(0, Number(check.voucher.potongan || 0)));
        validVoucherCode = check.voucher.kode;
      }
    }
    const total = Math.max(0, subtotal - discount);
    return { unitPrice, subtotal, discount, voucherCode: validVoucherCode, total, isBulkTier };
  }

  async function sendProductDelivery(target, whatsappId, payload) {
    const messages = formatProductDelivery({
      productName: payload.productName,
      stockLines: payload.stockLines,
      terms: payload.terms || runtimeSetting('BOT_DELIVERY_TERMS', DEFAULT_BOT_SETTINGS.BOT_DELIVERY_TERMS),
      orderSummary: payload.orderSummary,
      botName: runtimeBotName(),
      hasTmail: payload.hasTmail,
      tmailAccess: payload.tmailAccess,
    });
    for (const msg of messages) {
      await replyText(target, msg);
    }
    if (payload.transactionId) {
      setSession(whatsappId, { mode: 'home', lastTransactionId: Number(payload.transactionId) });
    }
  }

  async function deliverOrAskCredential(target, whatsappId, buyerName, context) {
    const requirement = getCategoryCredentialRequirement(context.category);
    if (requirement === 'none') {
      await sendProductDelivery(target, whatsappId, context.deliveryPayload);
      await sendTransactionLog(context.logPayload);
      return true;
    }
    const expiresAt = now() + 30 * 60 * 1000;
    // Persist di SQLite agar aman walau server restart tepat setelah pembayaran berhasil!
    db.setPendingCredential(whatsappId, {
      transactionId: context.transactionId,
      requirement,
      deliveryPayload: context.deliveryPayload,
      logPayload: context.logPayload,
      expiresAt,
    });
    resetSession(whatsappId, { lastTransactionId: context.transactionId });
    await replyText(target, credentialPrompt(requirement, context.deliveryPayload.productName));
    return false;
  }

  function buildDeliveryContext({ whatsappId, buyerName, trxid, qty, sold, product, stockLines, unitPrice, subtotal, discount = 0, fee = 0, total, payment, title }) {
    const fullProduct = (product.has_tmail === undefined && product.kode)
      ? (db.getProductByCode(product.kode, true) || product)
      : product;
    const dateText = formatWIB(sold.tanggal || new Date().toISOString());
    const hasTmail = Boolean(fullProduct?.has_tmail);
    const tmailAccess = hasTmail ? String(fullProduct?.tmail_access || '').trim() : '';
    return {
      transactionId: sold.transactionId,
      category: fullProduct.category || 'Lainnya',
      deliveryPayload: {
        transactionId: sold.transactionId,
        productCode: fullProduct.kode || '',
        productName: fullProduct.nama,
        stockLines,
        terms: fullProduct.snk,
        hasTmail,
        tmailAccess,
        orderSummary: formatOrderSummary({
          title: title || runtimeSetting('BOT_DELIVERY_HEADER', 'Pesanan Berhasil'),
          trxid,
          productName: fullProduct.nama,
          quantity: qty,
          unitPrice,
          subtotal,
          discount,
          fee,
          total,
          payment,
          dateText,
          formatrupiah: formatRupiah,
        }),
      },
      logPayload: {
        whatsappId,
        buyerName,
        category: fullProduct.category || 'Lainnya',
        productName: fullProduct.nama,
        quantity: qty,
        unitPrice,
        total,
        payment,
        trxid,
        dateText,
      },
    };
  }

  /* ======================== SCREENS ======================== */

  async function showHome(target, whatsappId, buyerName, { withBanner = true } = {}) {
    resetSession(whatsappId);
    const userSum = db.getUserSummary(whatsappId);
    const pubStats = db.getStorePublicStats();
    const safeName = sanitizeUserText(buyerName || db.getUserByWhatsappId(whatsappId)?.first_name || 'Pelanggan', 60) || 'Pelanggan';
    const caption = formatHomeCaption({
      botName: runtimeBotName(),
      userId: whatsappId,
      displayName: safeName,
      totalSpend: userSum.totalSpend,
      saldo: userSum.saldo,
      totalSold: pubStats.totalSold,
      totalUsers: pubStats.totalUsers,
      activeFlashSales: pubStats.activeFlashSales,
      customIntro: runtimeSetting('BOT_START_TEMPLATE', ''),
      formatrupiah: formatRupiah,
    });
    if (withBanner) {
      await replyImage(target, runtimeImagePath(), caption);
    } else {
      await replyText(target, caption);
    }
  }

  async function showCategories(target, whatsappId, page = 0) {
    const categories = db.listProductCategories({ includeInactive: false, includeFallback: false });
    const totalPages = Math.max(1, Math.ceil(categories.length / PER_PAGE));
    const safePage = Math.min(Math.max(0, page), totalPages - 1);
    const slice = categories.slice(safePage * PER_PAGE, safePage * PER_PAGE + PER_PAGE);
    setSession(whatsappId, {
      mode: 'categories',
      page: safePage,
      totalPages,
      items: slice.map((c) => c.category),
    });
    await replyText(target, formatCategoryCaption({
      categories,
      page: safePage,
      totalPages,
      perPage: PER_PAGE,
      hintText: runtimeSetting('PRODUCT_CATEGORY_CAPTION', ''),
      emptyText: 'Belum ada kategori produk aktif.',
    }));
  }

  async function showCategoryProducts(target, whatsappId, categoryName, page = 0) {
    const all = db.listProducts({ includeInactive: false, category: categoryName });
    const totalPages = Math.max(1, Math.ceil(all.length / PER_PAGE));
    const safePage = Math.min(Math.max(0, page), totalPages - 1);
    const slice = all.slice(safePage * PER_PAGE, safePage * PER_PAGE + PER_PAGE);
    setSession(whatsappId, {
      mode: 'products',
      category: categoryName,
      page: safePage,
      totalPages,
      items: slice.map((p) => p.kode),
    });
    await replyText(target, formatProductListCaption({
      category: categoryName,
      page: safePage,
      totalPages,
      slice,
      formatrupiah: formatRupiah,
    }));
  }

  async function showReadyStock(target, whatsappId, page = 0) {
    db.cleanupExpiredOrderReservations?.();
    const items = db.listReadyStockSummary();
    const totalPages = Math.max(1, Math.ceil(items.length / PER_PAGE));
    const safePage = Math.min(Math.max(0, page), totalPages - 1);
    const slice = items.slice(safePage * PER_PAGE, safePage * PER_PAGE + PER_PAGE);
    setSession(whatsappId, {
      mode: 'ready',
      page: safePage,
      totalPages,
      items: slice.map((p) => p.kode),
    });
    await replyText(target, formatReadyStockCaption({
      items,
      page: safePage,
      totalPages,
      perPage: PER_PAGE,
      formatrupiah: formatRupiah,
    }));
  }

  async function showPopular(target, whatsappId, page = 1) {
    db.cleanupExpiredOrderReservations?.();
    const res = db.listPopularProducts({ page, limit: POPULAR_PER_PAGE });
    setSession(whatsappId, {
      mode: 'popular',
      page: res.page,
      totalPages: res.totalPages,
      items: res.items.map((p) => p.kode),
    });
    await replyText(target, formatPopularCaption({
      items: res.items,
      page: res.page,
      totalPages: res.totalPages,
      formatrupiah: formatRupiah,
    }));
  }

  async function showFlashSales(target, whatsappId, page = 0) {
    const res = db.listActiveFlashSaleItems({ page: page + 1, limit: PER_PAGE });
    const safePage = Math.max(0, Number(res.page || 1) - 1);
    setSession(whatsappId, {
      mode: 'flashsale',
      page: safePage,
      totalPages: Number(res.totalPages || 1),
      items: (res.items || []).map((item) => Number(item.id)),
    });
    await replyText(target, formatFlashSaleCaption({
      items: res.items || [],
      page: safePage,
      totalPages: Number(res.totalPages || 1),
      caption: runtimeSetting('BOT_FLASHSALE_CAPTION', ''),
      emptyText: runtimeSetting('BOT_FLASHSALE_EMPTY_TEXT', ''),
      formatrupiah: formatRupiah,
    }));
  }

  async function showSearch(target, whatsappId, query) {
    db.cleanupExpiredOrderReservations?.();
    const safeQuery = sanitizeUserText(query, 60);
    const items = db.searchProducts(safeQuery, { limit: PER_PAGE });
    setSession(whatsappId, {
      mode: 'search',
      query: safeQuery,
      items: items.map((p) => p.kode),
    });
    await replyText(target, formatSearchCaption({
      query: safeQuery,
      items,
      formatrupiah: formatRupiah,
    }));
  }

  async function showProductDetail(target, whatsappId, kode, { flashSaleItemId = null } = {}) {
    if (flashSaleItemId) {
      const fsItem = db.getActiveFlashSaleItem(Number(flashSaleItemId));
      if (!fsItem) {
        await replyText(target, `⚠️ ${runtimeSetting('BOT_FLASHSALE_EXPIRED_TEXT', DEFAULT_BOT_SETTINGS.BOT_FLASHSALE_EXPIRED_TEXT)}`);
        return;
      }
      setSession(whatsappId, {
        mode: 'detail',
        kode: fsItem.kode,
        productId: fsItem.product_id,
        flashSaleItemId: Number(fsItem.id),
      });
      await replyText(target, formatProductDetailCaption({
        item: fsItem,
        isFlashSale: true,
        footerHint: runtimeSetting('BOT_PRODUCT_DETAIL_FOOTER', ''),
        formatrupiah: formatRupiah,
      }));
      return;
    }

    const product = db.getProductByCode(kode, false);
    if (!product) {
      await replyText(target, formatError('Produk Tidak Ditemukan', `Produk dengan kode \`${sanitizeUserText(kode, 40)}\` tidak ditemukan atau sedang nonaktif.`));
      return;
    }
    const bulkTiers = db.listBulkTiers(product.id);
    const hasAlert = db.hasStockAlert(whatsappId, product.id);
    setSession(whatsappId, {
      mode: 'detail',
      kode: product.kode,
      productId: product.id,
      flashSaleItemId: null,
    });
    await replyText(target, formatProductDetailCaption({
      item: product,
      bulkTiers,
      hasAlert,
      isFlashSale: false,
      footerHint: runtimeSetting('BOT_PRODUCT_DETAIL_FOOTER', ''),
      formatrupiah: formatRupiah,
    }));
  }

  async function showCheckout(target, whatsappId, { kode, quantity = 1, voucherCode = '', flashSaleItemId = null }) {
    const isFlash = Boolean(flashSaleItemId);
    const item = isFlash
      ? db.getActiveFlashSaleItem(Number(flashSaleItemId))
      : db.getProductByCode(kode, false);

    if (!item) {
      await replyText(target, formatError(
        isFlash ? 'Flash Sale Berakhir' : 'Produk Tidak Tersedia',
        isFlash
          ? runtimeSetting('BOT_FLASHSALE_EXPIRED_TEXT', DEFAULT_BOT_SETTINGS.BOT_FLASHSALE_EXPIRED_TEXT)
          : 'Produk tidak ditemukan atau sedang nonaktif.'
      ));
      resetSession(whatsappId);
      return;
    }

    const maxStock = isFlash
      ? Math.min(Number(item.quota_remaining || 0), Number(item.stock || 0))
      : Number(item.stok || 0);

    if (maxStock <= 0) {
      await replyText(target, formatError('Stok Habis / Sedang Dipesan', `Maaf, stok tersedia *${item.nama}* saat ini sedang habis atau sedang di-booking pembeli lain.`));
      await showProductDetail(target, whatsappId, item.kode, { flashSaleItemId: isFlash ? item.id : null });
      return;
    }

    let safeQty;
    try {
      safeQty = validateOrderQuantity(quantity);
    } catch {
      await replyText(target, '⚠️ Jumlah pembelian harus antara *1* sampai *50* pcs.');
      return;
    }

    if (safeQty > maxStock) {
      await replyText(target, `⚠️ Stok *${item.nama}* saat ini hanya tersedia *${maxStock} pcs*. Masukkan jumlah maksimal *${maxStock}*.`);
      return;
    }

    const pricing = computeCheckoutPricing({
      item,
      quantity: safeQty,
      voucherCode: isFlash ? '' : voucherCode,
      whatsappId,
      isFlashSale: isFlash,
    });
    const userSum = db.getUserSummary(whatsappId);

    setSession(whatsappId, {
      mode: 'checkout',
      checkout: {
        kode: item.kode,
        productId: isFlash ? item.product_id : item.id,
        quantity: safeQty,
        voucherCode: pricing.voucherCode,
        flashSaleItemId: isFlash ? Number(item.id) : null,
        pricing,
      },
    });

    await replyText(target, formatCheckoutSummary({
      item,
      quantity: safeQty,
      unitPrice: pricing.unitPrice,
      subtotal: pricing.subtotal,
      discount: pricing.discount,
      voucherCode: pricing.voucherCode,
      total: pricing.total,
      saldo: userSum.saldo,
      isFlashSale: isFlash,
      isBulkTier: pricing.isBulkTier,
      footerText: runtimeSetting('BOT_ORDER_SUMMARY_FOOTER', ''),
      formatrupiah: formatRupiah,
    }));
  }

  async function showSaldoConfirmScreen(target, whatsappId, co) {
    const userSum = db.getUserSummary(whatsappId);
    const total = Number(co.pricing?.total || 0);
    if (total > 0 && userSum.saldo < total) {
      await replyText(target, `⚠️ Saldo kamu (*${formatRupiah(userSum.saldo)}*) belum cukup untuk membayar *${formatRupiah(total)}*.\nBalas *1* untuk bayar via QRIS atau ketik \`topup\` untuk isi saldo.`);
      return;
    }
    setSession(whatsappId, { mode: 'saldo_confirm', checkout: co });
    await replyText(target, [
      total === 0 ? `🎟️ *KONFIRMASI KLAIM PESANAN (Rp 0)*` : `💎 *KONFIRMASI BAYAR SALDO*`,
      '',
      `├─ Produk: *${co.kode}* ×${co.quantity}`,
      co.voucherCode ? `├─ Voucher: \`${co.voucherCode}\` (-${formatRupiah(co.pricing?.discount || 0)})` : '',
      `├─ Total Bayar: *${formatRupiah(total)}*`,
      `└─ Sisa Saldo Nanti: *${formatRupiah(Math.max(0, userSum.saldo - total))}*`,
      '',
      runtimeSetting('BOT_SALDO_CONFIRM_TEXT', DEFAULT_BOT_SETTINGS.BOT_SALDO_CONFIRM_TEXT),
      `_(Berlaku 3 menit demi keamanan akunmu)_`,
    ].filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== '')).join('\n'));
  }

  async function showWallet(target, whatsappId, buyerName) {
    const userSum = db.getUserSummary(whatsappId);
    setSession(whatsappId, { mode: 'wallet' });
    await replyText(target, formatWalletCaption({
      displayName: sanitizeUserText(buyerName || db.getUserByWhatsappId(whatsappId)?.first_name || 'Pelanggan', 60) || 'Pelanggan',
      userId: whatsappId,
      saldo: userSum.saldo,
      totalSpend: userSum.totalSpend,
      monthlyItems: userSum.monthlyItems,
      hintText: runtimeSetting('BOT_ACCOUNT_TEMPLATE', ''),
      formatrupiah: formatRupiah,
    }));
  }

  async function showHistory(target, whatsappId, page = 1) {
    const res = db.listUserTransactions(whatsappId, { page, limit: HISTORY_PER_PAGE, maxItems: 20 });
    setSession(whatsappId, {
      mode: 'history',
      page: res.page,
      totalPages: res.totalPages,
      items: res.items.map((t) => Number(t.id)),
    });
    await replyText(target, formatHistoryCaption({
      items: res.items,
      page: res.page,
      totalPages: res.totalPages,
      hintText: runtimeSetting('BOT_HISTORY_TEMPLATE', ''),
      formatrupiah: formatRupiah,
      formatWIB,
    }));
  }

  async function showHistoryDetail(target, whatsappId, transactionId, { showStock = false } = {}) {
    const detail = db.getUserTransactionDetail(whatsappId, transactionId);
    if (!detail) {
      await replyText(target, '⚠️ Transaksi tidak ditemukan.');
      return;
    }
    setSession(whatsappId, {
      mode: 'history_detail',
      selectedTransactionId: Number(detail.id),
      lastTransactionId: Number(detail.id),
    });
    await replyText(target, formatHistoryDetailCaption({
      detail,
      showStock,
      formatrupiah: formatRupiah,
      formatWIB,
    }));
  }

  /* ======================== PAYMENT CREATION & FINALIZATION ======================== */

  async function executeSaldoPayment(target, whatsappId, buyerName, checkout) {
    if (!isDatabaseReady()) {
      await replyText(target, '🛠️ Sistem sedang pemeliharaan singkat untuk melindungi data. Coba beberapa saat lagi ya.');
      return;
    }

    const isFlash = Boolean(checkout.flashSaleItemId);
    const item = isFlash
      ? db.getActiveFlashSaleItem(Number(checkout.flashSaleItemId))
      : db.getProductByCode(checkout.kode, false);

    if (!item) {
      resetSession(whatsappId);
      await replyText(target, formatError('Produk Tidak Tersedia', 'Produk sudah tidak tersedia atau flash sale berakhir.'));
      return;
    }

    const freshPricing = computeCheckoutPricing({
      item,
      quantity: checkout.quantity,
      voucherCode: isFlash ? '' : checkout.voucherCode,
      whatsappId,
      isFlashSale: isFlash,
    });

    // Strict check: jika harga/diskon/voucher berubah sejak user melihat ringkasan, JANGAN potong saldo diam-diam!
    const expectedTotal = Number(checkout.pricing?.total);
    if (
      !Number.isSafeInteger(expectedTotal)
      || freshPricing.total !== expectedTotal
      || (checkout.voucherCode && !freshPricing.voucherCode)
    ) {
      await replyText(
        target,
        `⚠️ *Harga atau promo baru saja berubah*\nTotal sebelumnya *${formatRupiah(expectedTotal || 0)}*, sekarang menjadi *${formatRupiah(freshPricing.total)}*. Saldo kamu *tidak dipotong* — silakan cek ulang ringkasan di bawah ya.`
      );
      await showCheckout(target, whatsappId, {
        kode: checkout.kode,
        quantity: checkout.quantity,
        voucherCode: freshPricing.voucherCode,
        flashSaleItemId: checkout.flashSaleItemId,
      });
      return;
    }

    const trxid = generateTrxId('SLD');
    let reservationId = null;
    try {
      let sold;
      if (isFlash) {
        const resv = db.reserveFlashSaleItem({
          saleItemId: Number(checkout.flashSaleItemId),
          whatsappId,
          trxid,
          qty: checkout.quantity,
          ttlMs: 2 * 60 * 1000,
        });
        reservationId = resv.reservationId;
        sold = db.consumeFlashSaleReservationTx({
          reservationId,
          whatsappId,
          payment: 'saldo',
          trxid,
        });
      } else {
        sold = db.consumeProductTx({
          whatsappId,
          kode: item.kode,
          jumlah: checkout.quantity,
          harga: freshPricing.total,
          payment: 'saldo',
          trxid,
          voucherCode: freshPricing.voucherCode || null,
        });
      }

      resetSession(whatsappId, { lastTransactionId: sold.transactionId });
      await deliverOrAskCredential(target, whatsappId, buyerName, buildDeliveryContext({
        whatsappId,
        buyerName,
        trxid,
        qty: checkout.quantity,
        sold,
        product: sold.product,
        stockLines: sold.stock,
        unitPrice: freshPricing.unitPrice,
        subtotal: freshPricing.subtotal,
        discount: freshPricing.discount,
        fee: 0,
        total: freshPricing.total,
        payment: freshPricing.total === 0 ? 'VOUCHER (GRATIS)' : 'SALDO',
        title: freshPricing.total === 0 ? 'Pesanan Berhasil (Voucher)' : 'Pesanan Berhasil (Saldo)',
      }));
    } catch (err) {
      if (reservationId) {
        try { db.releaseFlashSaleReservation(reservationId); } catch {}
      }
      const code = String(err?.message || '');
      if (code === 'INSUFFICIENT_BALANCE') {
        await replyText(target, formatError('Saldo Tidak Cukup', `Saldo kamu belum cukup untuk membayar *${formatRupiah(freshPricing.total)}*. Ketik \`topup\` untuk isi saldo atau pilih *1 (QRIS)*.`));
        return;
      }
      if (['VOUCHER_INVALID', 'VOUCHER_ALREADY_USED', 'VOUCHER_ALREADY_RESERVED', 'VOUCHER_LIMIT_EXHAUSTED'].includes(code)) {
        await replyText(target, `⚠️ ${runtimeSetting('BOT_VOUCHER_INVALID_TEXT', DEFAULT_BOT_SETTINGS.BOT_VOUCHER_INVALID_TEXT)}`);
        await showCheckout(target, whatsappId, { ...checkout, voucherCode: '' });
        return;
      }
      if (code === 'INSUFFICIENT_STOCK' || code === 'FLASH_SALE_SOLD_OUT') {
        await replyText(target, formatError('Stok Tidak Mencukupi', 'Stok atau kuota promo sudah berkurang. Silakan cek stok terbaru ya.'));
        resetSession(whatsappId);
        return;
      }
      logger.error?.('[WhatsApp] Gagal checkout saldo:', err?.message || err);
      await replyText(target, BOT_COPY.temporaryError);
    }
  }

  async function startOrderQris(target, whatsappId, buyerName, checkout) {
    if (!isDatabaseReady()) {
      await replyText(target, '🛠️ Sistem sedang pemeliharaan singkat untuk melindungi data. Coba beberapa saat lagi ya.');
      return;
    }

    const isFlash = Boolean(checkout.flashSaleItemId);
    const item = isFlash
      ? db.getActiveFlashSaleItem(Number(checkout.flashSaleItemId))
      : db.getProductByCode(checkout.kode, false);

    if (!item) {
      resetSession(whatsappId);
      await replyText(target, formatError('Produk Tidak Tersedia', 'Produk atau promo flash sale sudah tidak tersedia.'));
      return;
    }

    const freshPricing = computeCheckoutPricing({
      item,
      quantity: checkout.quantity,
      voucherCode: isFlash ? '' : checkout.voucherCode,
      whatsappId,
      isFlashSale: isFlash,
    });

    // Strict check: cegah perubahan harga diam-diam
    const expectedTotal = Number(checkout.pricing?.total);
    if (
      Number.isSafeInteger(expectedTotal)
      && (freshPricing.total !== expectedTotal || (checkout.voucherCode && !freshPricing.voucherCode))
    ) {
      await replyText(
        target,
        `⚠️ *Harga atau promo baru saja berubah*\nTotal sebelumnya *${formatRupiah(expectedTotal)}*, sekarang *${formatRupiah(freshPricing.total)}*. Silakan cek ulang ringkasan checkout di bawah ya.`
      );
      await showCheckout(target, whatsappId, {
        kode: checkout.kode,
        quantity: checkout.quantity,
        voucherCode: freshPricing.voucherCode,
        flashSaleItemId: checkout.flashSaleItemId,
      });
      return;
    }

    // Order Rp 0 (diskon voucher 100%) wajib konfirmasi eksplisit, tidak langsung konsumsi stok!
    if (freshPricing.total === 0) {
      await showSaldoConfirmScreen(target, whatsappId, { ...checkout, pricing: freshPricing });
      return;
    }

    if (freshPricing.total < MIN_QRIS_AMOUNT) {
      await replyText(target, formatError(
        'Nominal QRIS Terlalu Kecil',
        `Minimal pembayaran QRIS adalah *${formatRupiah(MIN_QRIS_AMOUNT)}*. Tambah jumlah pesanan atau gunakan metode *Saldo*.`
      ));
      return;
    }

    // Anti-spam & anti-lock-stock rate limit
    const qrisAllowed = checkQrisCreationAllowed(whatsappId);
    if (!qrisAllowed.allowed) {
      await replyText(target, qrisAllowed.message);
      return;
    }

    const trxid = generateTrxId('ORD');
    const expiresIn = Number(settings.Shomerch?.QrExpiresIn || DEFAULT_QR_EXPIRES_SEC);
    const nowMs = now();
    const deadline = nowMs + expiresIn * 1000;
    const reserveTtlMs = (expiresIn + 180) * 1000; // 12 menit + 3 menit grace period

    let flashReservationId = null;
    let stockReserved = false;
    let voucherReserved = false;

    try {
      // 1. Reservasi stok secara atomik SEBELUM membuat QRIS agar tidak oversell!
      if (isFlash) {
        const resv = db.reserveFlashSaleItem({
          saleItemId: Number(checkout.flashSaleItemId),
          whatsappId,
          trxid,
          qty: checkout.quantity,
          ttlMs: reserveTtlMs,
        });
        flashReservationId = resv.reservationId;
      } else {
        db.reserveOrderStockTx({
          kode: item.kode,
          jumlah: checkout.quantity,
          trxid,
          ttlMs: reserveTtlMs,
        });
        stockReserved = true;
      }

      // 2. Reservasi voucher secara atomik agar tidak bisa dipakai 2x bersamaan!
      if (!isFlash && freshPricing.voucherCode) {
        db.reserveVoucherTx({
          kode: freshPricing.voucherCode,
          productCode: item.kode,
          whatsappId,
          trxid,
          ttlMs: reserveTtlMs,
        });
        voucherReserved = true;
      }

      const publicBase = String(runtimeSetting('ADMIN_WEB_URL', settings.AdminWebUrl || '')).replace(/\/+$/, '');
      const callbackUrl = shomerchClient.hasWebhookSecret() && publicBase.startsWith('https://')
        ? `${publicBase}/api/webhooks/shomerch`
        : undefined;

      const remoteTx = await shomerchClient.createQrisTransaction({
        refId: trxid,
        amount: freshPricing.total,
        expiresIn,
        customer: { name: sanitizeUserText(buyerName || whatsappId, 80) },
        callbackUrl,
        metadata: { flow: 'order', whatsappId, kode: item.kode, qty: checkout.quantity },
      });

      const totalAmount = Number(remoteTx?.total_amount || freshPricing.total);
      const fee = Math.max(0, totalAmount - freshPricing.total);
      const qrPath = path.join(qrDir, `${whatsappId}-ORD-${trxid}.png`);
      await renderShomerchQr(remoteTx, qrPath, { totalAmount, refId: trxid });

      const pendingPayload = {
        trxid,
        kode: item.kode,
        nama: item.nama,
        category: item.category || 'Lainnya',
        jumlah: checkout.quantity,
        voucher: freshPricing.voucherCode || null,
        flash_sale_item_id: isFlash ? Number(item.id) : null,
        flash_sale_reservation_id: flashReservationId,
        stock_reserved: stockReserved,
        voucher_reserved: voucherReserved,
        buyerName: sanitizeUserText(buyerName || 'Pelanggan', 60) || 'Pelanggan',
        qrPath,
        pricing: {
          unitPrice: freshPricing.unitPrice,
          subtotal: freshPricing.subtotal,
          discount: freshPricing.discount,
          orderAmount: freshPricing.total,
        },
        payment: {
          status: 'waiting',
          provider: 'shomerch',
          orderAmount: freshPricing.total,
          fee,
          totalAmount,
          startTime: nowMs,
          deadline,
          shomerchId: remoteTx?.id || null,
        },
      };

      db.setPendingFlow('order', whatsappId, pendingPayload);
      resetSession(whatsappId);

      const caption = formatQrisInvoiceCaption({
        title: 'TAGIHAN QRIS PESANAN',
        trxid,
        itemName: item.nama,
        quantity: checkout.quantity,
        subtotal: freshPricing.subtotal,
        discount: freshPricing.discount,
        fee,
        totalAmount,
        expiresMinutes: Math.max(1, Math.round(expiresIn / 60)),
        deadlineText: formatWIB(new Date(deadline).toISOString()),
        hintText: runtimeSetting('BOT_PAYMENT_QRIS_TEXT', ''),
        formatrupiah: formatRupiah,
      });

      await replyImage(target, qrPath, caption);
    } catch (err) {
      if (voucherReserved) {
        try { db.releaseVoucherReservation(trxid); } catch {}
      }
      if (stockReserved) {
        try { db.releaseOrderStockReservation(trxid); } catch {}
      }
      if (flashReservationId) {
        try { db.releaseFlashSaleReservation(flashReservationId); } catch {}
      }

      const code = String(err?.message || '');
      if (code === 'INSUFFICIENT_STOCK' || code === 'FLASH_SALE_SOLD_OUT') {
        await replyText(target, formatError('Stok Baru Saja Habis', `Maaf, stok *${item.nama}* baru saja dipesan pembeli lain. Coba lagi nanti atau kurangi jumlah pembelian.`));
        resetSession(whatsappId);
        return;
      }
      if (['VOUCHER_NOT_FOUND', 'VOUCHER_PRODUCT_MISMATCH', 'VOUCHER_ALREADY_USED', 'VOUCHER_ALREADY_RESERVED', 'VOUCHER_LIMIT_EXHAUSTED'].includes(code)) {
        await replyText(target, `⚠️ ${runtimeSetting('BOT_VOUCHER_INVALID_TEXT', DEFAULT_BOT_SETTINGS.BOT_VOUCHER_INVALID_TEXT)}`);
        await showCheckout(target, whatsappId, { ...checkout, voucherCode: '' });
        return;
      }

      const mapped = formatShomerchUserError(err);
      if (mapped.notifyOwner) {
        await notifyOwnersPaymentAlert(err?.code || 'SHOMERCH_ERROR', mapped.ownerDetail || err?.message);
      }
      await replyText(target, mapped.text);
    }
  }

  async function startTopupQris(target, whatsappId, buyerName, nominal) {
    if (!isDatabaseReady()) {
      await replyText(target, '🛠️ Sistem sedang pemeliharaan singkat untuk melindungi data. Coba beberapa saat lagi ya.');
      return;
    }

    const amount = Math.round(Number(nominal || 0));
    if (!Number.isSafeInteger(amount) || amount < MIN_QRIS_AMOUNT || amount > MAX_TOPUP_AMOUNT) {
      await replyText(target, `⚠️ Nominal top up harus antara *${formatRupiah(MIN_QRIS_AMOUNT)}* sampai *${formatRupiah(MAX_TOPUP_AMOUNT)}*.`);
      return;
    }

    const qrisAllowed = checkQrisCreationAllowed(whatsappId);
    if (!qrisAllowed.allowed) {
      await replyText(target, qrisAllowed.message);
      return;
    }

    const trxid = generateTrxId('TOP');
    const expiresIn = Number(settings.Shomerch?.QrExpiresIn || DEFAULT_QR_EXPIRES_SEC);
    const nowMs = now();
    const deadline = nowMs + expiresIn * 1000;

    try {
      const publicBase = String(runtimeSetting('ADMIN_WEB_URL', settings.AdminWebUrl || '')).replace(/\/+$/, '');
      const callbackUrl = shomerchClient.hasWebhookSecret() && publicBase.startsWith('https://')
        ? `${publicBase}/api/webhooks/shomerch`
        : undefined;

      const remoteTx = await shomerchClient.createQrisTransaction({
        refId: trxid,
        amount,
        expiresIn,
        customer: { name: sanitizeUserText(buyerName || whatsappId, 80) },
        callbackUrl,
        metadata: { flow: 'topup', whatsappId, nominal: amount },
      });

      const totalAmount = Number(remoteTx?.total_amount || amount);
      const fee = Math.max(0, totalAmount - amount);
      const qrPath = path.join(qrDir, `${whatsappId}-TOP-${trxid}.png`);
      await renderShomerchQr(remoteTx, qrPath, { totalAmount, refId: trxid });

      const pendingPayload = {
        trxid,
        nominal: amount,
        total: totalAmount,
        fee,
        buyerName: sanitizeUserText(buyerName || 'Pelanggan', 60) || 'Pelanggan',
        qrPath,
        payment: {
          status: 'waiting',
          provider: 'shomerch',
          orderAmount: amount,
          fee,
          totalAmount,
          startTime: nowMs,
          deadline,
          shomerchId: remoteTx?.id || null,
        },
      };

      db.setPendingFlow('topup', whatsappId, pendingPayload);
      resetSession(whatsappId);

      const caption = formatQrisInvoiceCaption({
        title: 'TAGIHAN QRIS TOP UP SALDO',
        trxid,
        itemName: 'Top Up Saldo Dompet',
        quantity: 1,
        subtotal: amount,
        discount: 0,
        fee,
        totalAmount,
        expiresMinutes: Math.max(1, Math.round(expiresIn / 60)),
        deadlineText: formatWIB(new Date(deadline).toISOString()),
        hintText: runtimeSetting('BOT_PAYMENT_QRIS_TEXT', ''),
        formatrupiah: formatRupiah,
      });

      await replyImage(target, qrPath, caption);
    } catch (err) {
      const mapped = formatShomerchUserError(err);
      if (mapped.notifyOwner) {
        await notifyOwnersPaymentAlert(err?.code || 'SHOMERCH_ERROR', mapped.ownerDetail || err?.message);
      }
      await replyText(target, mapped.text);
    }
  }

  function listPendingPaymentFlows() {
    return [
      ...db.db.prepare("SELECT 'order' AS flow_type, whatsapp_id, payload FROM pending_orders").all(),
      ...db.db.prepare("SELECT 'topup' AS flow_type, whatsapp_id, payload FROM pending_topups").all(),
    ].map((row) => {
      try {
        return {
          flowType: row.flow_type,
          whatsappId: String(row.whatsapp_id),
          data: JSON.parse(row.payload),
        };
      } catch {
        return null;
      }
    }).filter((row) => {
      if (row?.data?.payment?.status !== 'waiting') return false;
      return db.getPaymentAmountReservation(row.flowType, row.data.trxid)?.status !== 'review';
    });
  }

  async function finalizeVerifiedPayment(flow, { providerRef }) {
    const { flowType, whatsappId, data } = flow;
    const reservation = db.getPaymentAmountReservation(flowType, data.trxid);
    if (reservation?.status === 'review') throw new Error('PAYMENT_REVIEW_REQUIRED');
    const payment = data.payment || {};
    const buyerName = data.buyerName || db.getUserByWhatsappId(whatsappId)?.first_name || 'Pelanggan';

    if (flowType === 'topup') {
      const credited = db.completeQrisTopupTx({ whatsappId, data, providerRef });
      safeUnlink(data.qrPath);
      const dateText = formatWIB(new Date().toISOString());
      const topupFee = Math.max(0, Number(payment.fee || data.fee || 0));
      const msg = [
        `✅ *TOP UP SALDO BERHASIL*`,
        '',
        `├─ ID Transaksi: \`${data.trxid}\``,
        `├─ Nominal: *${formatRupiah(data.nominal)}*`,
        topupFee > 0 ? `├─ Kode Unik: *+${formatRupiah(topupFee)}*` : '',
        `├─ Total Dibayar: *${formatRupiah(payment.totalAmount || data.total || 0)}*`,
        `└─ Saldo Sekarang: *${formatRupiah(credited.saldo)}*`,
        '',
        `🛍️ _Ketik \`produk\` untuk langsung belanja, atau \`menu\` untuk Menu Utama._`,
      ].filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== '')).join('\n');

      await replyText(whatsappId, msg).catch(() => {});
      await sendTransactionLog({
        whatsappId,
        buyerName,
        category: 'TOP UP SALDO',
        productName: 'Saldo Dompet',
        quantity: 1,
        unitPrice: Number(data.nominal || 0),
        total: Number(payment.totalAmount || data.total || 0),
        payment: 'QRIS',
        trxid: data.trxid,
        dateText,
      });
      return credited;
    }

    const voucherCode = data.voucher || null;
    try {
      const sold = db.completeQrisOrderTx({
        whatsappId,
        data,
        providerRef,
        voucherCode,
      });
      safeUnlink(data.qrPath);

      await deliverOrAskCredential(whatsappId, whatsappId, buyerName, buildDeliveryContext({
        whatsappId,
        buyerName,
        trxid: data.trxid,
        qty: Number(data.jumlah || 1),
        sold,
        product: sold.product,
        stockLines: sold.stock,
        unitPrice: Number(data.pricing?.unitPrice || sold.salePrice || sold.product.harga),
        subtotal: Number(data.pricing?.subtotal || payment.orderAmount || 0),
        discount: Number(data.pricing?.discount || 0),
        fee: Number(payment.fee || 0),
        total: Number(payment.totalAmount || 0),
        payment: 'QRIS',
        title: 'Pesanan Berhasil',
      }));
      return sold;
    } catch (err) {
      const code = String(err?.message || '');
      const refundableErrors = [
        'INSUFFICIENT_STOCK',
        'PRODUCT_NOT_FOUND',
        'FLASH_SALE_RESERVATION_NOT_FOUND',
        'FLASH_SALE_RESERVATION_EXPIRED',
        'VOUCHER_INVALID',
        'VOUCHER_ALREADY_USED',
        'VOUCHER_LIMIT_EXHAUSTED',
      ];
      if (!refundableErrors.includes(code)) throw err;

      // Zero-Loss Safety Net: pembayaran SUDAH PAID di SHOMERCH, tapi pemenuhan gagal -> refund penuh ke Saldo Dompet!
      const refundAmount = Number(payment.totalAmount || payment.orderAmount || 0);
      const refunded = db.refundQrisToSaldoTx({
        whatsappId,
        data,
        providerRef,
        amount: refundAmount,
        reason: code,
      });
      safeUnlink(data.qrPath);

      await replyText(whatsappId, [
        `💰 *PEMBAYARAN DITERIMA — DANA DIKEMBALIKAN KE SALDO*`,
        '',
        `Maaf ya, pembayaran QRIS kamu untuk *${data.nama || data.kode}* (\`${data.trxid}\`) sudah masuk, namun stok/produk sedang tidak tersedia saat diproses.`,
        '',
        `├─ Dana Dikembalikan: *${formatRupiah(refunded.refundAmount)}*`,
        `└─ Saldo Dompet Sekarang: *${formatRupiah(refunded.saldo)}*`,
        '',
        `✅ _Kamu bisa langsung memakai saldo ini untuk order produk lain (ketik \`produk\`) atau hubungi admin jika butuh bantuan._`,
      ].join('\n')).catch(() => {});

      await notifyOwnersPaymentAlert(
        `AUTO_REFUND_${data.trxid}`,
        `QRIS PAID tetapi gagal fulfill (${code}). Dana ${formatRupiah(refunded.refundAmount)} otomatis dikembalikan ke Saldo WA ${whatsappId} (${data.kode} ×${data.jumlah}).`,
        { bypassCooldown: true }
      );
      return { refunded: true, ...refunded };
    }
  }

  async function expireVerifiedPayment(flow, meta = {}) {
    const { flowType, whatsappId, data } = flow;
    if (data.flash_sale_reservation_id) {
      try { db.releaseFlashSaleReservation(Number(data.flash_sale_reservation_id)); } catch {}
    }
    if (data.trxid) {
      try { db.releaseOrderStockReservation(data.trxid); } catch {}
      try { db.releaseVoucherReservation(data.trxid); } catch {}
    }
    db.deletePendingFlow(flowType, whatsappId);
    db.releasePaymentAmount({ flowType, trxid: data.trxid, status: 'released' });
    safeUnlink(data.qrPath);

    const reason = String(meta?.reason || 'expired').toLowerCase();
    if (reason === 'canceled' && meta?.source === 'user') {
      const postCooldown = Number(qrisRateLimit?.postCancelCooldownMs ?? 20_000);
      if (postCooldown > 0) {
        cancelCooldownUntil.set(String(whatsappId), now() + postCooldown);
      }
    }
    const notice = reason === 'canceled'
      ? `❌ *Transaksi QRIS Dibatalkan*\nTransaksi \`${data.trxid || '-'}\` telah dibatalkan. Ketik \`menu\` untuk membuat pesanan baru.`
      : reason === 'failed'
        ? `⚠️ *Pembayaran QRIS Gagal*\nTransaksi \`${data.trxid || '-'}\` gagal diproses. Jika saldo terpotong, hubungi admin dengan ID tersebut.`
        : `⏰ *QRIS Kedaluwarsa*\n${runtimeSetting('BOT_QRIS_EXPIRED_TEXT', DEFAULT_BOT_SETTINGS.BOT_QRIS_EXPIRED_TEXT)}\nJika kamu sudah terlanjur transfer, jangan transfer ulang dan hubungi admin dengan ID \`${data.trxid || '-'}\`.`;
    await replyText(whatsappId, notice).catch(() => {});
  }

  /* ======================== OWNER COMMANDS ======================== */

  async function handleOwnerCommand({ chatJid, replyJid, whatsappId, text, isGroup }) {
    const lower = text.trim().toLowerCase();
    const [cmdRaw, ...restParts] = text.trim().split(/\s+/);
    const cmd = cmdRaw.toLowerCase();
    const argText = restParts.join(' ').trim();

    if (cmd === '/getid') {
      const lines = [
        `🪪 *INFO ID WHATSAPP*`,
        `├─ Pengirim (WA ID): \`${whatsappId}\``,
        `├─ Chat JID: \`${chatJid}\``,
        `└─ Tipe: *${isGroup ? 'Grup WhatsApp' : 'Chat Pribadi'}*`,
      ];
      if (isGroup) {
        lines.push('', `_Salin Chat JID di atas ke \`WA_LOG_GROUP\` atau \`WA_TESTIMONI_GROUP\`._`);
      }
      await replyText(chatJid, lines.join('\n'));
      return true;
    }

    if (isGroup) return false;

    if (cmd === '/bc' || cmd === '/broadcast') {
      await replyText(replyJid, 'ℹ️ Fitur broadcast dinonaktifkan pada bot WhatsApp ini agar nomor tetap aman dari blokir.');
      return true;
    }

    if (MOVED_ADMIN_COMMANDS.has(cmd)) {
      const webUrl = runtimeSetting('ADMIN_WEB_URL', settings.AdminWebUrl || 'http://localhost:3000');
      await replyText(
        replyJid,
        `🌐 *Panel Admin Web*\nManajemen produk, stok, kategori, user, voucher, dan flash sale dilakukan lewat Dashboard Web:\n${webUrl}\n\nCommand WhatsApp Owner: \`/admin\`, \`/status\`, \`/backup\`, \`/rekap\`, \`/maintenance\`, \`/getid\`.`
      );
      return true;
    }

    if (cmd === '/admin') {
      const webUrl = runtimeSetting('ADMIN_WEB_URL', settings.AdminWebUrl || 'http://localhost:3000');
      await replyText(replyJid, [
        `👑 *MENU OWNER — ${runtimeBotName()}*`,
        '',
        `🌐 *Admin Web Panel:*`,
        webUrl,
        '',
        `🛠️ *Perintah Cepat Owner:*`,
        `• \`/status\` — Cek status toko, stok & SHOMERCH`,
        `• \`/rekap [YYYY-MM]\` — Rekap transaksi bulanan`,
        `• \`/backup\` — Buat & kirim backup SQLite ke WA`,
        `• \`/maintenance on|off\` — Toggle mode pemeliharaan`,
        `• \`/getid\` — Cek JID chat/grup (bisa dipakai di Grup WA)`,
      ].join('\n'));
      return true;
    }

    if (cmd === '/status') {
      const stats = db.getDashboardStats();
      const waStatus = waClient.getStatus ? waClient.getStatus() : { connected: true };
      const maintenance = isMaintenanceEnabled();
      await replyText(replyJid, [
        `📊 *STATUS BOT — ${runtimeBotName()}*`,
        '',
        `├─ WhatsApp: *${waStatus.connected ? 'Terhubung' : 'Terputus'}*`,
        `├─ Database: *${isDatabaseReady() ? 'Sehat' : 'Maintenance'}*`,
        `├─ Mode Maintenance: *${maintenance ? 'AKTIF' : 'Nonaktif'}*`,
        `├─ SHOMERCH API: *${shomerchClient.isConfigured() ? 'Terpasang' : 'Belum Diset'}* (${shomerchClient.hasWebhookSecret() ? 'Webhook' : 'Smart Polling'})`,
        `├─ Produk Aktif: *${stats.activeProductCount}/${stats.productCount}*`,
        `├─ Stok Tersedia: *${formatNumber(stats.stockCount)} pcs*`,
        `├─ User Terdaftar: *${formatNumber(stats.userCount)}*`,
        `├─ Pending QRIS: *${Number(stats.pendingOrdersCount || 0) + Number(stats.pendingTopupsCount || 0)}*`,
        `├─ Hari Ini: *${stats.todayTransactions} trx* (${formatRupiah(stats.todayOmzet)})`,
        `└─ Bulan Ini: *${stats.monthTransactions} trx* (${formatRupiah(stats.monthOmzet)})`,
      ].join('\n'));
      return true;
    }

    if (cmd === '/backup') {
      await replyText(replyJid, '⏳ Membuat backup SQLite...');
      try {
        const backupFile = await db.backupDatabase();
        await waClient.sendDocument(replyJid, backupFile, path.basename(backupFile), `🗄️ Backup SQLite terbaru (${formatWIB(new Date().toISOString())})`);
      } catch (err) {
        await replyText(replyJid, `⚠️ Backup gagal: ${err?.message || err}`);
      }
      return true;
    }

    if (cmd === '/rekap') {
      const targetMonth = /^\d{4}-\d{2}$/.test(argText)
        ? argText
        : dayjs().tz('Asia/Jakarta').format('YYYY-MM');
      const res = db.listTransactions({ month: targetMonth, paginated: true, limit: 1 });
      const sum = res.summary || {};
      await replyText(replyJid, [
        `📈 *REKAP TRANSAKSI (${targetMonth})*`,
        '',
        `├─ Total Transaksi: *${formatNumber(sum.count || 0)}*`,
        `├─ Total Omzet: *${formatRupiah(sum.totalOmzet || 0)}*`,
        `├─ Via QRIS: *${formatRupiah(sum.qrisOmzet || 0)}*`,
        `└─ Via Saldo: *${formatRupiah(sum.saldoOmzet || 0)}*`,
      ].join('\n'));
      return true;
    }

    if (cmd === '/maintenance') {
      if (lower.includes('on')) {
        db.setSetting('MAINTENANCE_MODE', 'true');
        await replyText(replyJid, '🛡️ Mode Maintenance *DIAKTIFKAN*. Hanya owner yang bisa menggunakan bot.');
      } else if (lower.includes('off')) {
        db.setSetting('MAINTENANCE_MODE', 'false');
        await replyText(replyJid, '✅ Mode Maintenance *DINONAKTIFKAN*. Toko kembali dibuka untuk semua pembeli.');
      } else {
        await replyText(replyJid, `Status Maintenance saat ini: *${isMaintenanceEnabled() ? 'AKTIF' : 'Nonaktif'}*.\nGunakan \`/maintenance on\` atau \`/maintenance off\`.`);
      }
      return true;
    }

    return false;
  }

  function buildContextHint(mode) {
    switch (mode) {
      case 'categories':
        return '💡 Balas *angka kategori* yang ingin dilihat, `n`/`p` untuk pindah halaman, atau `0` untuk Menu Utama.';
      case 'products':
      case 'ready':
      case 'popular':
      case 'flashsale':
      case 'search':
        return '💡 Balas *angka produk* dari daftar di atas untuk melihat detail, atau ketik `0` untuk kembali ke Menu Utama.';
      case 'detail':
        return '💡 Balas *angka jumlah* yang ingin dibeli (contoh: `1`), atau ketik `0` untuk kembali ke Menu Utama.';
      case 'checkout':
        return '💡 Pilih aksi checkout: *1* (QRIS), *2* (Saldo), *3* (Voucher), *4* (Ubah Qty), atau *0* (Batal).';
      case 'wallet':
        return '💡 Balas nomor *1–5* atau ketik nominal top up (contoh: `15000` atau `25k`), atau `0` untuk Menu Utama.';
      case 'history':
        return '💡 Balas *angka transaksi* untuk melihat detail & data akun, atau `0` untuk Menu Utama.';
      case 'history_detail':
        return '💡 Ketik `akun` (lihat data akun), `garansi` (format klaim), `beli` (order ulang), `rate 5`, atau `0` (Menu Utama).';
      default:
        return BOT_COPY.unknown;
    }
  }

  /* ======================== MESSAGE ROUTER ======================== */

  async function handleIncomingMessage(msg) {
    if (!msg || !msg.whatsappId || !msg.text) return;
    const { chatJid, replyJid, whatsappId, isGroup, pushName, text, lid } = msg;
    const owner = isOwner(whatsappId);

    if (isGroup) {
      if (owner && text.trim().toLowerCase().startsWith('/getid')) {
        await handleOwnerCommand(msg);
      }
      return;
    }

    const rate = rateGuard.consume(whatsappId, { capacity: 20, windowMs: 10_000 });
    if (!rate.allowed) return;

    await withUserLock(whatsappId, async () => {
      db.ensureUser(whatsappId, {
        first_name: sanitizeUserText(pushName || '', 80) || null,
        jid: replyJid || chatJid,
        lid: lid || null,
      });

      const cleanText = text.trim();
      if (cleanText.length > 4096) {
        await replyText(replyJid, '⚠️ Pesan terlalu panjang (maksimal 4.096 karakter).');
        return;
      }

      if (owner && cleanText.startsWith('/')) {
        const handled = await handleOwnerCommand(msg);
        if (handled) return;
      }

      if (!owner && isMaintenanceEnabled()) {
        await replyText(replyJid, formatMaintenanceNotice({
          message: runtimeSetting('MAINTENANCE_MESSAGE', DEFAULT_BOT_SETTINGS.MAINTENANCE_MESSAGE),
          contactText: runtimeContactText(),
        }));
        return;
      }

      const lower = cleanText.toLowerCase();
      const buyerName = sanitizeUserText(pushName || db.getUserByWhatsappId(whatsappId)?.first_name || 'Pelanggan', 60) || 'Pelanggan';

      // 1. Cek pending credential yang tersimpan persisten di SQLite (tahan restart!)
      const pendingCred = db.getPendingCredential(whatsappId);
      if (pendingCred) {
        if (now() > Number(pendingCred.expiresAt || 0)) {
          db.deletePendingCredential(whatsappId);
          await replyText(replyJid, '⏰ Sesi input data akun sudah lewat. Ketik `menu` atau hubungi admin jika pesanan belum terkirim.');
          return;
        }
        const parsed = parseCredentialInput(pendingCred.requirement, cleanText);
        if (!parsed) {
          await replyText(
            replyJid,
            pendingCred.requirement === 'email_password'
              ? '⚠️ Format belum sesuai. Kirim seperti ini ya:\n`email@example.com|password`'
              : '⚠️ Email belum valid. Contoh yang benar:\n`email@example.com`'
          );
          return;
        }
        try {
          db.setTransactionCredential(pendingCred.transactionId, parsed);
        } catch {}
        db.deletePendingCredential(whatsappId);
        if (pendingCred.logPayload) pendingCred.logPayload.email = parsed.email;
        resetSession(whatsappId, { lastTransactionId: pendingCred.transactionId });
        await sendProductDelivery(replyJid, whatsappId, pendingCred.deliveryPayload);
        if (pendingCred.logPayload) await sendTransactionLog(pendingCred.logPayload);
        return;
      }

      // 2. Cek apakah ada tagihan QRIS aktif (terkunci sampai dibayar / konfirmasi 2-langkah batal)
      const activePayment = getActivePendingPayment(whatsappId);
      if (activePayment) {
        if (['cek', '/cek', 'status', 'check'].includes(lower)) {
          if (!activeVerifier) {
            await replyText(replyJid, '⏳ Pembayaran sedang dicek otomatis. Tunggu beberapa detik ya.');
            return;
          }
          try {
            const res = await activeVerifier.verifyFlow({
              flowType: activePayment.flowType,
              whatsappId,
              source: 'manual',
            });
            if (res.status === 'paid' || res.status === 'already_processed') return;
            if (res.throttled) {
              await replyText(replyJid, '⏳ Tunggu beberapa detik sebelum cek lagi ya. Verifikasi otomatis juga terus berjalan.');
              return;
            }
            if (res.status === 'pending') {
              await replyText(replyJid, `⏳ Pembayaran untuk \`${activePayment.data.trxid}\` belum terdeteksi masuk. Jika baru transfer, tunggu 10–20 detik lalu ketik \`cek\` lagi.`);
              return;
            }
          } catch (err) {
            logger.error?.('[WhatsApp] Cek manual SHOMERCH error:', err?.message || err);
            await replyText(replyJid, '⚠️ Gagal mengecek status pembayaran sementara. Coba ketik `cek` beberapa detik lagi ya.');
          }
          return;
        }

        // Langkah 1 batal: peringatan tegas agar user yang sudah transfer tidak salah batal!
        if (['batal', '/batal', 'cancel', '/cancel'].includes(lower)) {
          setSession(whatsappId, {
            mode: 'qris_cancel_confirm',
            cancelTrxid: activePayment.data.trxid,
            expiresAt: now() + 60_000,
          });
          await replyText(replyJid, [
            `⚠️ *KONFIRMASI PEMBATALAN QRIS*`,
            '',
            `Tagihan: \`${activePayment.data.trxid}\` (*${formatRupiah(activePayment.data?.payment?.totalAmount || activePayment.data?.total || 0)}*)`,
            '',
            `❗ *Jika kamu SUDAH scan & transfer, JANGAN dibatalkan!* Ketik \`cek\` untuk verifikasi pembayaranmu.`,
            `Jika kamu *BELUM* transfer dan yakin ingin membatalkan, ketik: *yakin batal*`,
          ].join('\n'));
          return;
        }

        // Langkah 2 batal: WAJIB cek live ke SHOMERCH sebelum membatalkan!
        if (['yakin batal', 'konfirmasi batal', 'ya batal'].includes(lower)) {
          if (activeVerifier) {
            try {
              const live = await activeVerifier.verifyFlow({
                flowType: activePayment.flowType,
                whatsappId,
                source: 'manual',
                bypassCooldown: true,
              });
              if (live.status === 'paid' || live.status === 'already_processed') {
                // Pembayaran ternyata sudah masuk! Jangan batalkan, pesanan sudah/sedang dikirim.
                return;
              }
              if (['expired', 'canceled', 'failed'].includes(live.status)) {
                return;
              }
            } catch (err) {
              logger.warn?.('[WhatsApp] Gagal verifikasi pre-cancel ke SHOMERCH:', err?.message || err);
              await replyText(replyJid, '⚠️ Tidak dapat memastikan status pembayaran ke server saat ini. Jika belum transfer, coba ketik `yakin batal` lagi beberapa detik lagi ya.');
              return;
            }
          }
          await cancelShomerchSilent(activePayment.data.trxid);
          await expireVerifiedPayment(
            { flowType: activePayment.flowType, whatsappId, data: activePayment.data },
            { reason: 'canceled', source: 'user' }
          );
          resetSession(whatsappId);
          return;
        }

        const totalPay = Number(activePayment.data?.payment?.totalAmount || activePayment.data?.total || 0);
        await replyText(
          replyJid,
          `⏳ *Tagihan QRIS Masih Aktif*\n\n├─ ID: \`${activePayment.data.trxid}\`\n└─ Total Pas: *${formatRupiah(totalPay)}*\n\nKetik \`cek\` untuk cek status pembayaran atau \`batal\` untuk membatalkan tagihan ini.`
        );
        return;
      }

      // 3. Cek apakah sesi konfirmasi sudah kedaluwarsa (cegah user ketik "ya" dari sesi kemarin!)
      let currentSession = getSession(whatsappId);
      if (isSessionExpired(currentSession)) {
        const wasConfirm = ['saldo_confirm', 'topup_confirm'].includes(currentSession.mode);
        resetSession(whatsappId);
        currentSession = getSession(whatsappId);
        if (wasConfirm && ['ya', 'y', 'yes', 'ok', 'lanjut', 'konfirmasi'].includes(lower)) {
          await replyText(replyJid, '⏰ *Sesi konfirmasi sebelumnya sudah kedaluwarsa* demi keamanan akunmu agar tidak terjadi transaksi tak sengaja.\n\nKetik `menu` untuk memulai lagi ya.');
          return;
        }
      }

      // 4. Perintah global
      if (['/start', 'start', 'menu', '/menu', 'halo', 'hai', 'hi', 'p', 'home'].includes(lower)) {
        await showHome(replyJid, whatsappId, buyerName, { withBanner: true });
        return;
      }

      if (['/batal', 'batal', '/cancel', 'cancel', 'stop'].includes(lower)) {
        resetSession(whatsappId);
        await replyText(replyJid, BOT_COPY.cancelled);
        return;
      }

      if (['/produk', 'produk', 'products', 'katalog', 'belanja'].includes(lower)) {
        await showCategories(replyJid, whatsappId, 0);
        return;
      }

      if (['/stok', '/stock', 'stok', 'stock', 'ready'].includes(lower)) {
        await showReadyStock(replyJid, whatsappId, 0);
        return;
      }

      if (['/flashsale', 'flashsale', 'flash', 'promo'].includes(lower)) {
        await showFlashSales(replyJid, whatsappId, 0);
        return;
      }

      if (['/populer', '/popular', 'populer', 'popular', 'terlaris'].includes(lower)) {
        await showPopular(replyJid, whatsappId, 1);
        return;
      }

      if (['/saldo', '/dompet', '/wallet', '/topup', 'saldo', 'dompet', 'wallet', 'topup', 'isi saldo'].includes(lower)) {
        await showWallet(replyJid, whatsappId, buyerName);
        return;
      }

      if (['/riwayat', '/history', 'riwayat', 'history'].includes(lower)) {
        await showHistory(replyJid, whatsappId, 1);
        return;
      }

      if (['/help', '/caraorder', 'help', 'bantuan', 'cara order', 'caraorder', 'faq'].includes(lower)) {
        await replyText(replyJid, orderGuide(runtimeBotName()));
        return;
      }

      if (['cs', 'kontak', 'admin', 'hubungi admin'].includes(lower)) {
        await replyText(replyJid, `💬 *HUBUNGI ADMIN / CUSTOMER SERVICE*\n\n${runtimeContactText()}\n\n🧭 Ketik \`menu\` untuk kembali ke Menu Utama.`);
        return;
      }

      const searchMatch = /^\/?(?:cari|search)\s+(.+)$/i.exec(cleanText);
      if (searchMatch) {
        await showSearch(replyJid, whatsappId, searchMatch[1].trim());
        return;
      }

      const buyMatch = /^\/?(?:beli|order|buy)\s+([a-zA-Z0-9._-]+)(?:\s+(\d+))?$/i.exec(cleanText);
      if (buyMatch) {
        const kode = buyMatch[1].trim();
        const qtyArg = buyMatch[2] ? Number(buyMatch[2]) : null;
        if (qtyArg) {
          await showCheckout(replyJid, whatsappId, { kode, quantity: qtyArg });
        } else {
          await showProductDetail(replyJid, whatsappId, kode);
        }
        return;
      }

      const rateMatch = /^\/?rate\s+([1-5])$/i.exec(cleanText);
      if (rateMatch) {
        const trxDbId = currentSession.selectedTransactionId || currentSession.lastTransactionId;
        if (!trxDbId) {
          await replyText(replyJid, 'ℹ️ Buka `riwayat` lalu pilih transaksi dulu sebelum memberi rating ya.');
          return;
        }
        const ratingVal = Number(rateMatch[1]);
        const saved = db.saveOrderRating({ transactionId: trxDbId, whatsappId, rating: ratingVal });
        if (!saved.saved) {
          await replyText(replyJid, saved.alreadyRated ? '⭐ Kamu sudah memberi rating untuk transaksi ini. Terima kasih!' : '⚠️ Transaksi tidak ditemukan.');
          return;
        }
        await replyText(replyJid, `⭐ Terima kasih atas rating *${ratingVal}/5* untuk *${saved.transaction.nama}*!`);
        const testiTarget = testimoniGroupTarget();
        if (testiTarget) {
          const detail = db.getUserTransactionDetail(whatsappId, trxDbId);
          await waClient.sendText(testiTarget, formatTestimoniPost({
            buyerName,
            productName: detail?.nama || saved.transaction.nama,
            quantity: detail?.jumlah || 1,
            rating: ratingVal,
            botName: runtimeBotName(),
          })).catch(() => {});
        }
        return;
      }

      if (lower === 'garansi' || lower === 'kendala') {
        const trxDbId = currentSession.selectedTransactionId || currentSession.lastTransactionId;
        const detail = trxDbId ? db.getUserTransactionDetail(whatsappId, trxDbId) : null;
        if (!detail) {
          await replyText(replyJid, `💬 Untuk bantuan / kendala, hubungi admin:\n${runtimeContactText()}\n\nAtau buka \`riwayat\` lalu pilih transaksi terkait terlebih dahulu.`);
          return;
        }
        await replyText(replyJid, formatWarrantyReport({
          detail,
          contactText: runtimeContactText(),
          formatWIB,
        }));
        return;
      }

      // 5. Router kontekstual
      if (lower === '0') {
        await showHome(replyJid, whatsappId, buyerName, { withBanner: false });
        return;
      }

      const mode = currentSession.mode || 'home';

      if (mode === 'home') {
        if (lower === '1') return showCategories(replyJid, whatsappId, 0);
        if (lower === '2') return showReadyStock(replyJid, whatsappId, 0);
        if (lower === '3') return showFlashSales(replyJid, whatsappId, 0);
        if (lower === '4') return showPopular(replyJid, whatsappId, 1);
        if (lower === '5') return showWallet(replyJid, whatsappId, buyerName);
        if (lower === '6') return showHistory(replyJid, whatsappId, 1);
        if (lower === '7') return replyText(replyJid, orderGuide(runtimeBotName()));
        if (lower === '8') return replyText(replyJid, `💬 *HUBUNGI ADMIN / CS*\n\n${runtimeContactText()}`);
      }

      if (mode === 'categories') {
        if (lower === 'n' && currentSession.page + 1 < currentSession.totalPages) {
          return showCategories(replyJid, whatsappId, currentSession.page + 1);
        }
        if (lower === 'p' && currentSession.page > 0) {
          return showCategories(replyJid, whatsappId, currentSession.page - 1);
        }
        const idx = parsePositiveInt(cleanText);
        if (idx && Array.isArray(currentSession.items) && currentSession.items[idx - 1]) {
          return showCategoryProducts(replyJid, whatsappId, currentSession.items[idx - 1], 0);
        }
      }

      if (mode === 'products') {
        if (lower === 'k') return showCategories(replyJid, whatsappId, 0);
        if (lower === 'n' && currentSession.page + 1 < currentSession.totalPages) {
          return showCategoryProducts(replyJid, whatsappId, currentSession.category, currentSession.page + 1);
        }
        if (lower === 'p' && currentSession.page > 0) {
          return showCategoryProducts(replyJid, whatsappId, currentSession.category, currentSession.page - 1);
        }
        const idx = parsePositiveInt(cleanText);
        if (idx && Array.isArray(currentSession.items) && currentSession.items[idx - 1]) {
          return showProductDetail(replyJid, whatsappId, currentSession.items[idx - 1]);
        }
      }

      if (mode === 'ready') {
        if (lower === 'n' && currentSession.page + 1 < currentSession.totalPages) {
          return showReadyStock(replyJid, whatsappId, currentSession.page + 1);
        }
        if (lower === 'p' && currentSession.page > 0) {
          return showReadyStock(replyJid, whatsappId, currentSession.page - 1);
        }
        const idx = parsePositiveInt(cleanText);
        if (idx && Array.isArray(currentSession.items) && currentSession.items[idx - 1]) {
          return showProductDetail(replyJid, whatsappId, currentSession.items[idx - 1]);
        }
      }

      if (mode === 'popular') {
        if (lower === 'n' && currentSession.page < currentSession.totalPages) {
          return showPopular(replyJid, whatsappId, currentSession.page + 1);
        }
        if (lower === 'p' && currentSession.page > 1) {
          return showPopular(replyJid, whatsappId, currentSession.page - 1);
        }
        const idx = parsePositiveInt(cleanText);
        if (idx && Array.isArray(currentSession.items) && currentSession.items[idx - 1]) {
          return showProductDetail(replyJid, whatsappId, currentSession.items[idx - 1]);
        }
      }

      if (mode === 'flashsale') {
        if (lower === 'n' && currentSession.page + 1 < currentSession.totalPages) {
          return showFlashSales(replyJid, whatsappId, currentSession.page + 1);
        }
        if (lower === 'p' && currentSession.page > 0) {
          return showFlashSales(replyJid, whatsappId, currentSession.page - 1);
        }
        const idx = parsePositiveInt(cleanText);
        if (idx && Array.isArray(currentSession.items) && currentSession.items[idx - 1]) {
          return showProductDetail(replyJid, whatsappId, '', { flashSaleItemId: currentSession.items[idx - 1] });
        }
      }

      if (mode === 'search') {
        const idx = parsePositiveInt(cleanText);
        if (idx && Array.isArray(currentSession.items) && currentSession.items[idx - 1]) {
          return showProductDetail(replyJid, whatsappId, currentSession.items[idx - 1]);
        }
      }

      if (mode === 'detail') {
        const isFlash = Boolean(currentSession.flashSaleItemId);
        const item = isFlash
          ? db.getActiveFlashSaleItem(Number(currentSession.flashSaleItemId))
          : db.getProductByCode(currentSession.kode, false);

        if (!item) {
          resetSession(whatsappId);
          await replyText(replyJid, BOT_COPY.missingFlow);
          return;
        }
        const avail = isFlash
          ? Math.min(Number(item.quota_remaining || 0), Number(item.stock || 0))
          : Number(item.stok || 0);

        if (avail <= 0) {
          if (lower === '1' || lower === 'ingatkan' || lower === 'waitlist') {
            if (!isFlash) {
              const already = db.hasStockAlert(whatsappId, item.id);
              if (already) {
                db.unsubscribeStockAlert(whatsappId, item.id);
                await replyText(replyJid, `🔕 Pengingat restock untuk *${item.nama}* telah dimatikan.`);
              } else {
                db.subscribeStockAlert(whatsappId, item.id);
                await replyText(replyJid, `🔔 Berhasil! Bot akan otomatis chat kamu begitu stok *${item.nama}* tersedia kembali.`);
              }
            }
            return;
          }
        } else {
          const qty = parsePositiveInt(cleanText);
          if (qty) {
            return showCheckout(replyJid, whatsappId, {
              kode: item.kode,
              quantity: qty,
              flashSaleItemId: isFlash ? Number(item.id) : null,
            });
          }
        }
      }

      if (mode === 'checkout' && currentSession.checkout) {
        const co = currentSession.checkout;
        if (lower === '1' || lower === 'qris') {
          return startOrderQris(replyJid, whatsappId, buyerName, co);
        }
        if (lower === '2' || lower === 'saldo') {
          return showSaldoConfirmScreen(replyJid, whatsappId, co);
        }
        if (!co.flashSaleItemId && lower === '3') {
          setSession(whatsappId, { mode: 'voucher_input' });
          await replyText(replyJid, `🎟️ ${runtimeSetting('BOT_VOUCHER_PROMPT_TEXT', DEFAULT_BOT_SETTINGS.BOT_VOUCHER_PROMPT_TEXT)}\n_(Ketik \`hapus\` untuk melepas voucher saat ini)_`);
          return;
        }
        const voucherInline = /^voucher\s+(.+)$/i.exec(cleanText);
        if (!co.flashSaleItemId && voucherInline) {
          const code = voucherInline[1].trim();
          if (code.toLowerCase() === 'hapus' || code.toLowerCase() === 'clear') {
            return showCheckout(replyJid, whatsappId, { ...co, voucherCode: '' });
          }
          const check = findValidVoucher(code, co.kode, whatsappId);
          if (!check.valid) {
            await replyText(replyJid, `⚠️ ${runtimeSetting('BOT_VOUCHER_INVALID_TEXT', DEFAULT_BOT_SETTINGS.BOT_VOUCHER_INVALID_TEXT)}`);
            return;
          }
          return showCheckout(replyJid, whatsappId, { ...co, voucherCode: check.voucher.kode });
        }
        if (lower === '4') {
          setSession(whatsappId, { mode: 'qty_input' });
          await replyText(replyJid, '🔢 Ketik jumlah baru yang ingin dibeli (contoh: `2` atau `5`):');
          return;
        }
        const qtyInline = /^qty\s+(\d+)$/i.exec(cleanText);
        if (qtyInline) {
          return showCheckout(replyJid, whatsappId, { ...co, quantity: Number(qtyInline[1]) });
        }
      }

      if (mode === 'voucher_input' && currentSession.checkout) {
        const co = currentSession.checkout;
        if (lower === 'hapus' || lower === 'clear') {
          return showCheckout(replyJid, whatsappId, { ...co, voucherCode: '' });
        }
        const check = findValidVoucher(cleanText, co.kode, whatsappId);
        if (!check.valid) {
          await replyText(replyJid, `⚠️ ${runtimeSetting('BOT_VOUCHER_INVALID_TEXT', DEFAULT_BOT_SETTINGS.BOT_VOUCHER_INVALID_TEXT)}`);
          return showCheckout(replyJid, whatsappId, co);
        }
        await replyText(replyJid, `✅ Voucher \`${check.voucher.kode}\` berhasil dipasang! Potongan *${formatRupiah(check.voucher.potongan)}*.`);
        return showCheckout(replyJid, whatsappId, { ...co, voucherCode: check.voucher.kode });
      }

      if (mode === 'qty_input' && currentSession.checkout) {
        const qty = parsePositiveInt(cleanText);
        if (!qty) {
          await replyText(replyJid, '⚠️ Kirim angka jumlah yang valid ya (contoh: `2`).');
          return;
        }
        return showCheckout(replyJid, whatsappId, { ...currentSession.checkout, quantity: qty });
      }

      if (mode === 'saldo_confirm' && currentSession.checkout) {
        if (['ya', 'y', 'yes', 'lanjut', 'ok', 'konfirmasi', '1'].includes(lower)) {
          return executeSaldoPayment(replyJid, whatsappId, buyerName, currentSession.checkout);
        }
        await replyText(replyJid, 'Balas *YA* untuk konfirmasi pembayaran, atau *BATAL* untuk membatalkan.');
        return;
      }

      if (mode === 'wallet') {
        const presetIdx = parsePositiveInt(cleanText);
        let chosenNominal = null;
        if (presetIdx && presetIdx >= 1 && presetIdx <= TOPUP_PRESETS.length) {
          chosenNominal = TOPUP_PRESETS[presetIdx - 1];
        } else {
          const parsedAmt = parseTopupAmountInput(cleanText);
          if (parsedAmt && parsedAmt >= MIN_QRIS_AMOUNT) {
            chosenNominal = parsedAmt;
          } else if (parsedAmt && parsedAmt > 0 && parsedAmt < MIN_QRIS_AMOUNT) {
            await replyText(replyJid, `⚠️ Minimal top up QRIS adalah *${formatRupiah(MIN_QRIS_AMOUNT)}*. Contoh: \`15000\` atau \`15k\`.`);
            return;
          }
        }
        if (chosenNominal) {
          if (chosenNominal > MAX_TOPUP_AMOUNT) {
            await replyText(replyJid, `⚠️ Maksimal top up per transaksi adalah *${formatRupiah(MAX_TOPUP_AMOUNT)}*.`);
            return;
          }
          setSession(whatsappId, { mode: 'topup_confirm', topupNominal: chosenNominal });
          await replyText(replyJid, [
            `💳 *KONFIRMASI TOP UP SALDO*`,
            '',
            `├─ Nominal Top Up: *${formatRupiah(chosenNominal)}*`,
            `└─ Metode: *QRIS Otomatis (SHOMERCH, 12 menit)*`,
            '',
            `Pastikan nominal sudah benar. Balas *YA* untuk membuat QRIS, atau *BATAL* untuk membatalkan.`,
            `_(Konfirmasi berlaku 3 menit)_`,
          ].join('\n'));
          return;
        }
      }

      if (mode === 'topup_confirm' && currentSession.topupNominal) {
        if (['ya', 'y', 'yes', 'lanjut', 'ok', '1'].includes(lower)) {
          return startTopupQris(replyJid, whatsappId, buyerName, currentSession.topupNominal);
        }
        await replyText(replyJid, 'Balas *YA* untuk membuat tagihan QRIS Top Up, atau *BATAL* untuk membatalkan.');
        return;
      }

      if (mode === 'history') {
        if (lower === 'n' && currentSession.page < currentSession.totalPages) {
          return showHistory(replyJid, whatsappId, currentSession.page + 1);
        }
        if (lower === 'p' && currentSession.page > 1) {
          return showHistory(replyJid, whatsappId, currentSession.page - 1);
        }
        const idx = parsePositiveInt(cleanText);
        if (idx && Array.isArray(currentSession.items) && currentSession.items[idx - 1]) {
          return showHistoryDetail(replyJid, whatsappId, currentSession.items[idx - 1], { showStock: false });
        }
      }

      if (mode === 'history_detail' && currentSession.selectedTransactionId) {
        if (lower === 'akun' || lower === 'data' || lower === 'lihat akun') {
          return showHistoryDetail(replyJid, whatsappId, currentSession.selectedTransactionId, { showStock: true });
        }
        if (lower === 'beli' || lower === 'order' || lower === 'beli lagi') {
          const detail = db.getUserTransactionDetail(whatsappId, currentSession.selectedTransactionId);
          if (detail?.kode && detail.kode !== 'TOPUP') {
            return showProductDetail(replyJid, whatsappId, detail.kode);
          }
        }
      }

      // Context-aware helpful fallback
      await replyText(replyJid, buildContextHint(mode));
    });
  }

  function stop() {
    clearInterval(sessionGcTimer);
    rateGuard.stop();
    qrisRateGuard.stop();
  }

  return {
    handleIncomingMessage,
    listPendingPaymentFlows,
    finalizeVerifiedPayment,
    expireVerifiedPayment,
    setPaymentVerifier,
    getSession,
    resetSession,
    stop,
  };
}

module.exports = {
  createWhatsAppBotEngine,
  formatWIB,
  parseCredentialInput,
  parseTopupAmountInput,
  sanitizeUserText,
  TOPUP_PRESETS,
};
