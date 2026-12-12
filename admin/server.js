'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const axios = require('axios');
const express = require('express');
const session = require('express-session');
const cors = require('cors');
const appSettings = require('../settings');
const { createTokenBucketGuard } = require('../lib/abuseGuard');
const { createDatabaseHealth } = require('../lib/databaseHealth');
const { DEFAULT_BOT_SETTINGS } = require('../lib/messages');
const {
  formatWaitlistRestockAlert,
  formatGroupRestockCard,
  formatPersonalRestockDm,
  formatRupiah,
} = require('../lib/waMessages');
const { createShomerchClient } = require('../lib/shomerchClient');
const {
  db,
  DB_PATH,
  audit,
  listProducts,
  listProductCategories,
  listCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  reorderCategories,
  createProductWithBulkTiers,
  updateProductWithBulkTiers,
  deleteProduct,
  bulkDeleteProducts,
  bulkSetProductActive,
  getProductById,
  listStock,
  addStock,
  previewStockImport,
  bulkAddStock,
  bulkDeleteStockItems,
  updateStockItem,
  deleteStockItem,
  listUsers,
  getUserByWhatsappId,
  isUserVerified,
  setUserVerified,
  adjustSaldo,
  setSaldo,
  listTransactions,
  listVouchers,
  createVoucher,
  updateVoucher,
  deleteVoucher,
  bulkDeleteVouchers,
  bulkSetVoucherActive,
  listFlashSales,
  getFlashSale,
  createFlashSale,
  updateFlashSale,
  deleteFlashSale,
  createFlashSaleItem,
  updateFlashSaleItem,
  deleteFlashSaleItem,
  listFlashSaleStock,
  allocateFlashSaleStock,
  releaseFlashSaleStock,
  getDashboardStats,
  getDatabaseOverview,
  getSettings,
  setSetting,
  verifyAdmin,
  updateAdminPassword,
  getAdminById,
  backupDatabase,
  normalizeCategory,
  normalizeCredentialRequirement,
  purgeOldData,
  listBulkTiers,
  setBulkTiers,
  countStockAlerts,
  listStockAlertsMap,
  consumeStockAlertsForProduct,
  listAllowedGroups,
  allowGroup,
  disallowGroup,
  listManualPaymentReviews,
  resolveManualPaymentReview,
} = require('../lib/db');

const ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT, 'admin', 'dist');
const UPLOAD_DIR = path.join(ROOT, 'Database', 'Uploads');
const ADMIN_RATE_GUARD = createTokenBucketGuard({ maxEntries: 5000 });

class SQLiteSessionStore extends session.Store {
  constructor(database) {
    super();
    this.database = database;
    this.getStatement = database.prepare('SELECT sess, expires_at FROM admin_sessions WHERE sid = ?');
    this.setStatement = database.prepare(`
      INSERT INTO admin_sessions (sid, sess, expires_at, updated_at)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(sid) DO UPDATE SET
        sess = excluded.sess,
        expires_at = excluded.expires_at,
        updated_at = CURRENT_TIMESTAMP
    `);
    this.destroyStatement = database.prepare('DELETE FROM admin_sessions WHERE sid = ?');
    this.touchStatement = database.prepare(
      'UPDATE admin_sessions SET expires_at = ?, updated_at = CURRENT_TIMESTAMP WHERE sid = ?'
    );
  }

  get(sid, callback) {
    try {
      const row = this.getStatement.get(sid);
      if (!row || Number(row.expires_at) <= Date.now()) {
        if (row) this.destroyStatement.run(sid);
        return callback(null, null);
      }
      callback(null, JSON.parse(row.sess));
    } catch (error) {
      callback(error);
    }
  }

  set(sid, value, callback = () => {}) {
    try {
      const expiresAt = value?.cookie?.expires
        ? new Date(value.cookie.expires).getTime()
        : Date.now() + 12 * 60 * 60 * 1000;
      this.setStatement.run(sid, JSON.stringify(value), expiresAt);
      callback(null);
    } catch (error) {
      callback(error);
    }
  }

  destroy(sid, callback = () => {}) {
    try {
      this.destroyStatement.run(sid);
      callback(null);
    } catch (error) {
      callback(error);
    }
  }

  touch(sid, value, callback = () => {}) {
    try {
      const expiresAt = value?.cookie?.expires
        ? new Date(value.cookie.expires).getTime()
        : Date.now() + 12 * 60 * 60 * 1000;
      this.touchStatement.run(expiresAt, sid);
      callback(null);
    } catch (error) {
      callback(error);
    }
  }
}

function ok(res, data = {}, status = 200) {
  res.status(status).json({ ok: true, ...data });
}

function fail(res, status, message, details) {
  res.status(status).json({ ok: false, message, details: process.env.NODE_ENV === 'production' ? undefined : details });
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function requireAuth(req, res, next) {
  const admin = req.session?.adminId ? getAdminById(req.session.adminId) : null;
  if (!admin) return fail(res, 401, 'Login admin diperlukan.');
  req.admin = admin;
  next();
}

function toBoolean(value, fallback = true) {
  if (value === undefined) return fallback;
  return value === true || value === 'true' || value === 1 || value === '1';
}

function productPayload(body) {
  const hasTmail = toBoolean(body.has_tmail, false);
  const payload = {
    nama: String(body.nama || '').trim(),
    kode: String(body.kode || '').trim(),
    category: normalizeCategory(body.category || body.kategori || body.nama),
    harga: Number(body.harga || 0),
    deskripsi: String(body.deskripsi || ''),
    snk: String(body.snk || ''),
    has_tmail: hasTmail,
    tmail_access: hasTmail ? String(body.tmail_access || '').trim().slice(0, 1000) : '',
    active: toBoolean(body.active, true),
  };
  if (body.bulkTiers !== undefined || body.bulk_tiers !== undefined) {
    payload.bulkTiers = body.bulkTiers ?? body.bulk_tiers;
  }
  return payload;
}

function voucherPayload(body) {
  return {
    kode: String(body.kode || '').trim(),
    produk: Array.isArray(body.produk) ? body.produk : String(body.produk || 'all').split(','),
    potongan: Number(body.potongan || 0),
    limit: Number(body.limit || body.limit_remaining || 0),
    active: toBoolean(body.active, true),
  };
}

function validateProduct(payload) {
  if (!payload.nama) return 'Nama produk wajib diisi.';
  if (!payload.kode) return 'Kode produk wajib diisi.';
  if (!/^[a-zA-Z0-9._-]+$/.test(payload.kode)) return 'Kode hanya boleh huruf, angka, titik, underscore, dan strip.';
  if (!payload.category || payload.category.length > 40) return 'Kategori wajib diisi maksimal 40 karakter.';
  if (payload.category.toLowerCase() === 'lainnya') return 'Pilih kategori aktif. Kategori fallback tidak ditampilkan untuk admin.';
  const category = listCategories({ includeInactive: false, includeFallback: false })
    .find((item) => String(item.name || item.category).toLowerCase() === payload.category.toLowerCase());
  if (!category) return 'Kategori tidak aktif atau tidak ditemukan.';
  if (!Number.isInteger(payload.harga) || payload.harga < 0) return 'Harga harus angka bulat minimal 0.';
  if (payload.has_tmail && !payload.tmail_access) return 'Isi link / info akses TMail jika opsi TMail diaktifkan.';
  return null;
}

function validateCategoryPayload(payload) {
  const name = normalizeCategory(payload.name || payload.category);
  if (!name || name.length > 40) return 'Nama kategori wajib diisi maksimal 40 karakter.';
  if (!/^[\w .&()+/-]+$/i.test(name)) return 'Nama kategori berisi karakter yang tidak aman.';
  const credentialRequirement = normalizeCredentialRequirement(payload.credential_requirement);
  if (payload.credential_requirement !== undefined && credentialRequirement !== String(payload.credential_requirement).trim().toLowerCase()) {
    return 'Kebutuhan data kategori tidak valid.';
  }
  return null;
}

function validateVoucher(payload) {
  if (!payload.kode) return 'Kode voucher wajib diisi.';
  if (!Number.isFinite(payload.potongan) || payload.potongan < 0) return 'Potongan harus angka minimal 0.';
  if (!Number.isFinite(payload.limit) || payload.limit < 0) return 'Limit harus angka minimal 0.';
  return null;
}

function translateFlashSaleError(err) {
  const code = err?.message || '';
  const map = {
    FLASH_SALE_TITLE_REQUIRED: 'Judul flash sale wajib diisi.',
    FLASH_SALE_INVALID_TIME: 'Jadwal flash sale tidak valid.',
    FLASH_SALE_NOT_FOUND: 'Flash sale tidak ditemukan.',
    PRODUCT_NOT_FOUND: 'Produk tidak ditemukan.',
    FLASH_SALE_INVALID_PRICE: 'Harga flash sale harus angka final dan lebih kecil dari harga normal.',
    FLASH_SALE_INVALID_QUOTA: 'Kuota flash sale tidak valid.',
    FLASH_SALE_OVERLAP: 'Produk ini sudah masuk flash sale lain pada jadwal yang overlap.',
    FLASH_SALE_QUOTA_BELOW_SOLD: 'Kuota tidak boleh lebih kecil dari jumlah yang sudah terjual.',
    FLASH_SALE_ITEM_HAS_SALES: 'Item flash sale yang sudah terjual tidak bisa dihapus.',
    FLASH_SALE_ITEM_NOT_FOUND: 'Item flash sale tidak ditemukan.',
    INSUFFICIENT_STOCK: 'Stok normal tersedia tidak mencukupi untuk dialokasikan.',
    INVALID_QUANTITY: 'Jumlah alokasi tidak valid.',
  };
  return map[code] || 'Gagal memproses flash sale.';
}

function createRateLimiter({ windowMs, max }) {
  return (req, res, next) => {
    const key = `${req.ip}:${req.path}`;
    const result = ADMIN_RATE_GUARD.consume(key, { capacity: max, windowMs });
    if (!result.allowed) {
      res.set('Retry-After', String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))));
      return fail(res, 429, 'Terlalu banyak percobaan. Coba lagi sebentar.');
    }
    next();
  };
}

function parseEnvBoolean(value) {
  if (value === undefined || value === null || value === '') return null;
  const clean = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(clean)) return true;
  if (['0', 'false', 'no', 'off'].includes(clean)) return false;
  return null;
}

function shouldUseSecureCookie() {
  const explicit = parseEnvBoolean(process.env.ADMIN_COOKIE_SECURE);
  if (explicit !== null) return explicit;
  const publicUrl = String(process.env.ADMIN_WEB_URL || '').trim().toLowerCase();
  if (publicUrl) return publicUrl.startsWith('https://');
  return false;
}

function requireCsrf(req, res, next) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  if (req.path === '/api/auth/login') return next();
  const expected = req.session?.csrfToken;
  const provided = req.get('x-csrf-token');
  if (!expected || provided !== expected) return fail(res, 403, 'Sesi admin tidak valid. Refresh halaman lalu coba lagi.');
  next();
}

function issueCsrf(req) {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(24).toString('hex');
  return req.session.csrfToken;
}

function sanitizeCsvCell(value) {
  const str = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return JSON.stringify(safe);
}

function validateSafeImagePath(rawPath) {
  const value = String(rawPath || '').trim();
  if (!value) return '';
  if (!/\.(?:png|jpe?g|webp)$/i.test(value)) {
    throw new Error('Path banner harus berupa file PNG, JPG, atau WEBP.');
  }
  const resolved = path.resolve(ROOT, value);
  const safeRoot = `${path.resolve(ROOT)}${path.sep}`;
  if (resolved !== path.resolve(ROOT) && !resolved.startsWith(safeRoot)) {
    throw new Error('Path banner tidak boleh keluar dari direktori aplikasi.');
  }
  return value;
}

function formatIdr(n = 0) {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(Number(n || 0));
}

function getActiveOfficialGroups(savedSettings = null) {
  const saved = savedSettings || publicSettings();
  const groupMode = String(saved.WA_GROUP_MODE || appSettings.WaGroupMode || 'allowlist').trim().toLowerCase();
  if (groupMode === 'off') return [];
  return listAllowedGroups().filter(Boolean);
}

const MAX_RESTOCK_DM_PER_BATCH = 40;

async function notifyStockWaitlist(bot, product, {
  addedCount = 0,
  delayMs = 3500,
  maxDmPerBatch = MAX_RESTOCK_DM_PER_BATCH,
  onGroupRestockPosted = null,
} = {}) {
  if (!bot || typeof bot.sendText !== 'function' || !product?.id) {
    return { notified: 0, groupNotified: 0, total: 0, queued: false };
  }
  if (typeof bot.isConnected === 'function' && !bot.isConnected()) {
    return { notified: 0, groupNotified: 0, total: 0, queued: false };
  }

  const saved = publicSettings();
  const groupInviteUrl = String(saved.WA_GROUP_INVITE_URL || saved.CHANNEL_STORE || '').trim();
  const shopGroups = getActiveOfficialGroups(saved);
  const requireVerify = !['0', 'false', 'no', 'off'].includes(String(saved.WA_REQUIRE_VERIFICATION ?? 'true').trim().toLowerCase());
  const requireMember = !['0', 'false', 'no', 'off'].includes(String(saved.WA_REQUIRE_GROUP_MEMBER ?? 'true').trim().toLowerCase());

  // 1. Kirim 1 kartu restock ke setiap Grup Resmi aktif (bisa langsung swipe-reply "1 beli"!)
  let groupNotified = 0;
  if (shopGroups.length) {
    const groupCard = formatGroupRestockCard({
      productName: product.nama,
      productCode: product.kode,
      addedCount: Number(addedCount || product.stok || 0),
      stockCount: Number(product.stok || 0),
      price: Number(product.harga || 0),
      formatrupiah: formatRupiah,
    });
    for (const groupJid of shopGroups) {
      try {
        const sent = await bot.sendText(groupJid, groupCard);
        groupNotified += 1;
        if (typeof onGroupRestockPosted === 'function' && sent?.key?.id) {
          onGroupRestockPosted(sent, { type: 'products', items: [product.kode] });
        }
      } catch {}
    }
  }

  // 2. Kirim pengingat personal ke CP tiap user waitlist (filter terverifikasi & member aktif jika grup resmi aktif)
  const rawSubscribers = consumeStockAlertsForProduct(product.id);
  const eligible = [];
  for (const whatsappId of rawSubscribers) {
    if (shopGroups.length && requireVerify && !isUserVerified(whatsappId)) {
      continue;
    }
    const user = getUserByWhatsappId(whatsappId);
    if (shopGroups.length && requireMember && typeof bot.isGroupMember === 'function') {
      try {
        const stillMember = await bot.isGroupMember(shopGroups, {
          whatsappId,
          lid: user?.lid || '',
          jid: user?.jid || '',
        });
        if (!stillMember) continue;
      } catch {}
    }
    eligible.push({
      whatsappId,
      displayName: user?.first_name || 'Kak',
    });
  }

  if (!eligible.length) {
    return { notified: 0, groupNotified, total: 0, queued: false };
  }

  // Anti-ban batch cap: batasi maks DM personal per 1x restock (Grup Resmi sudah menerima 1 kartu restock untuk semua member!)
  const dmCap = Math.max(1, Number(maxDmPerBatch || MAX_RESTOCK_DM_PER_BATCH));
  const targets = eligible.slice(0, dmCap);

  const sendOne = async (sub, variantIndex) => {
    const dmText = shopGroups.length
      ? formatPersonalRestockDm({
        displayName: sub.displayName,
        productName: product.nama,
        productCode: product.kode,
        stockCount: Number(product.stok || 0),
        price: Number(product.harga || 0),
        groupInviteUrl,
        variantIndex,
        formatrupiah: formatRupiah,
      })
      : formatWaitlistRestockAlert({
        productName: product.nama,
        productCode: product.kode,
        stockCount: Number(product.stok || 0),
        price: Number(product.harga || 0),
        formatrupiah: formatIdr,
      });
    await bot.sendText(sub.whatsappId, dmText);
  };

  const runLoop = async () => {
    let notified = 0;
    for (let idx = 0; idx < targets.length; idx += 1) {
      if (typeof bot.isConnected === 'function' && !bot.isConnected()) break;
      try {
        await sendOne(targets[idx], idx);
        notified += 1;
      } catch {}
      if (idx < targets.length - 1 && delayMs > 0) {
        const jitter = crypto.randomInt(0, 2500);
        await new Promise((resolve) => setTimeout(resolve, delayMs + jitter));
      }
    }
    return notified;
  };

  // Jika antrean > 2 user dan delay aktif, jalankan di background agar panel web tidak timeout & jeda tetap natural (3.5-6 detik)!
  if (delayMs > 0 && targets.length > 2) {
    setImmediate(() => {
      runLoop().catch(() => {});
    });
    return { notified: targets.length, groupNotified, total: targets.length, queued: true };
  }

  const notified = await runLoop();
  return { notified, groupNotified, total: targets.length, queued: false };
}

function publicSettings() {
  const saved = getSettings();
  return {
    BOT_NAME: saved.BOT_NAME || appSettings.NamaBot || '',
    CHANNEL_STORE: saved.CHANNEL_STORE || appSettings.ChannelStore || '',
    CUSTOMER_SERVICE: saved.CUSTOMER_SERVICE || appSettings.CS || '',
    OWNER_CONTACT_URL: saved.OWNER_CONTACT_URL || appSettings.OWNER_CONTACT_URL || '',
    ADMIN_WEB_URL: saved.ADMIN_WEB_URL || appSettings.AdminWebUrl || '',
    BOT_IMAGE_PATH: saved.BOT_IMAGE_PATH || appSettings.ImagePath || '',
    ...Object.fromEntries(
      Object.entries(DEFAULT_BOT_SETTINGS).map(([key, value]) => [key, saved[key] ?? value])
    ),
    WA_GROUP_INVITE_URL: saved.WA_GROUP_INVITE_URL ?? appSettings.WaGroupInviteUrl ?? '',
    WA_GROUP_MODE: saved.WA_GROUP_MODE ?? appSettings.WaGroupMode ?? 'allowlist',
    WA_REQUIRE_GROUP_MEMBER: saved.WA_REQUIRE_GROUP_MEMBER ?? String(appSettings.WaRequireGroupMember !== false),
    WA_REQUIRE_VERIFICATION: saved.WA_REQUIRE_VERIFICATION ?? String(appSettings.WaRequireVerification !== false),
    WA_AUTO_SEND_BACKUP: saved.WA_AUTO_SEND_BACKUP ?? String(appSettings.WaAutoSendBackup !== false),
  };
}

function saveUploadedBotImage(body = {}) {
  const raw = String(body.dataUrl || body.data || '');
  const match = raw.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([a-z0-9+/=\s]+)$/i);
  const mime = match ? match[1].toLowerCase().replace('image/jpg', 'image/jpeg') : String(body.mime || '').toLowerCase();
  const base64 = match ? match[2] : raw;
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime)) throw new Error('Format gambar harus PNG, JPG, atau WEBP.');
  const buffer = Buffer.from(base64.replace(/\s+/g, ''), 'base64');
  if (!buffer.length || buffer.length > 2 * 1024 * 1024) throw new Error('Ukuran gambar maksimal 2 MB.');
  const signatures = {
    'image/png': buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    'image/jpeg': buffer[0] === 0xff && buffer[1] === 0xd8,
    'image/webp': buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP',
  };
  if (!signatures[mime]) throw new Error('Isi file gambar tidak valid.');
  ensureDir(UPLOAD_DIR);
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  const file = `bot-banner-${crypto.randomBytes(10).toString('hex')}.${ext}`;
  const fullPath = path.join(UPLOAD_DIR, file);
  fs.writeFileSync(fullPath, buffer);
  return { path: fullPath, url: `/uploads/${file}` };
}

function pagePayload(result, key) {
  return {
    [key]: result.items,
    page: result.page,
    limit: result.limit,
    total: result.total,
    totalPages: result.totalPages,
    ...(result.summary ? { summary: result.summary } : {}),
  };
}

function startAdminServer(options = {}) {
  const app = express();
  const port = Number(options.port ?? process.env.ADMIN_PORT ?? process.env.SERVER_PORT ?? 3000);
  const host = String(options.host ?? process.env.ADMIN_HOST ?? '0.0.0.0').trim() || '0.0.0.0';
  const waitlistDelayMs = Number(options.waitlistDelayMs ?? 3500);
  const maxWaitlistDmPerBatch = Number(options.maxWaitlistDmPerBatch ?? MAX_RESTOCK_DM_PER_BATCH);
  const databaseHealth = createDatabaseHealth({
    db,
    dbPath: DB_PATH,
    minimumFreeMb: Number(process.env.MIN_FREE_DISK_MB || 256),
  });
  const initialDatabaseHealth = databaseHealth.start();
  if (!initialDatabaseHealth.ready) {
    console.error('Database masuk maintenance mode:', initialDatabaseHealth.error || initialDatabaseHealth.integrity);
  }
  const sessionSecret = process.env.ADMIN_SESSION_SECRET || 'change-this-admin-session-secret';
  if (
    process.env.NODE_ENV === 'production'
    && (!process.env.ADMIN_SESSION_SECRET || sessionSecret === 'change-this-admin-session-secret' || sessionSecret.length < 32)
  ) {
    throw new Error('ADMIN_SESSION_SECRET wajib acak dan minimal 32 karakter pada production.');
  }
  const secureCookie = shouldUseSecureCookie();
  const trustProxy = parseEnvBoolean(process.env.ADMIN_TRUST_PROXY);
  if (trustProxy || secureCookie) app.set('trust proxy', 1);

  const allowedOrigins = (process.env.ADMIN_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .concat([`http://localhost:${port}`, `http://127.0.0.1:${port}`, 'http://localhost:5173', 'http://127.0.0.1:5173']);
  if (process.env.ADMIN_WEB_URL) allowedOrigins.push(process.env.ADMIN_WEB_URL);

  const shomerchClient = options.shomerchClient || createShomerchClient({
    baseUrl: appSettings.Shomerch.BaseUrl,
    apiKey: appSettings.Shomerch.ApiKey,
    webhookSecret: appSettings.Shomerch.WebhookSecret,
    qrExpiresIn: appSettings.Shomerch.QrExpiresIn,
  });

  // SHOMERCH Webhook wajib membaca raw body sebelum express.json() & tanpa CSRF browser.
  app.post(
    '/api/webhooks/shomerch',
    createRateLimiter({ windowMs: 60 * 1000, max: 120 }),
    express.raw({ type: 'application/json', limit: '256kb' }),
    (req, res) => {
      if (!shomerchClient.hasWebhookSecret()) {
        return res.status(503).json({ ok: false, error: 'WEBHOOK_NOT_CONFIGURED' });
      }
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body || ''), 'utf8');
      const timestamp = req.get('x-shomerch-timestamp') || '';
      const signature = req.get('x-shomerch-signature') || '';
      const eventId = req.get('x-shomerch-event-id') || '';
      const headerEvent = req.get('x-shomerch-event') || '';

      const check = shomerchClient.verifyWebhook({ rawBody, timestamp, signature });
      if (!check.ok) {
        const status = ['INVALID_TIMESTAMP', 'TIMESTAMP_EXPIRED'].includes(check.reason) ? 400 : 401;
        return res.status(status).json({ ok: false, error: check.reason });
      }

      let payload;
      try {
        payload = JSON.parse(rawBody.toString('utf8'));
      } catch {
        return res.status(400).json({ ok: false, error: 'INVALID_JSON' });
      }

      if (databaseHealth.isMaintenance()) {
        return res.status(503).json({ ok: false, error: 'DATABASE_MAINTENANCE' });
      }

      res.status(200).json({ ok: true });

      if (typeof options.onShomerchWebhook === 'function') {
        setImmediate(() => {
          Promise.resolve(options.onShomerchWebhook(payload, { eventId, headerEvent }))
            .catch((err) => {
              console.error('SHOMERCH webhook processing error:', err?.message || String(err));
            });
        });
      }
    }
  );

  app.use(cors({
    origin: (origin, cb) => cb(null, !origin || allowedOrigins.includes(origin)),
    credentials: true,
  }));
  app.use(express.json({ limit: '3mb' }));
  app.use(session({
    name: 'kabeyya_wa_admin.sid',
    store: new SQLiteSessionStore(db),
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureCookie,
      maxAge: 1000 * 60 * 60 * 12,
    },
  }));
  app.use(requireCsrf);
  app.use((req, res, next) => {
    if (
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)
      && !req.path.startsWith('/api/auth/')
      && databaseHealth.isMaintenance()
    ) {
      return fail(res, 503, 'Sistem sedang dalam mode pemeliharaan untuk melindungi data. Coba lagi setelah pemeriksaan selesai.');
    }
    next();
  });

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'interest-cohort=()',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    });
    if (process.env.NODE_ENV === 'production') {
      res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  try {
    purgeOldData({ months: 4 });
  } catch (err) {
    console.error('Retention cleanup gagal:', err.message || err);
  }
  const retentionTimer = setInterval(() => {
    try {
      purgeOldData({ months: 4 });
    } catch (err) {
      console.error('Retention cleanup gagal:', err.message || err);
    }
  }, 24 * 60 * 60 * 1000);
  retentionTimer.unref?.();

  app.get('/api/health', (req, res) => {
    const database = databaseHealth.status();
    const pendingPayments = db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM pending_orders) AS orders,
        (SELECT COUNT(*) FROM pending_topups) AS topups
    `).get();
    const waStatus = typeof options.bot?.getStatus === 'function'
      ? options.bot.getStatus()
      : { connected: false, user: null };
    ok(res, {
      status: database.ready ? 'ok' : 'maintenance',
      ready: database.ready,
      whatsapp: waStatus,
      database: {
        ready: database.ready,
        integrity: database.integrity,
        diskFreeBytes: database.disk.freeBytes,
        minimumDiskFreeBytes: database.disk.minimumFreeBytes,
        lastCheck: database.lastCheck,
      },
      payments: {
        ready: database.ready,
        pendingOrders: Number(pendingPayments.orders || 0),
        pendingTopups: Number(pendingPayments.topups || 0),
      },
      shuttingDown: false,
    });
  });

  app.get('/api/auth/csrf', (req, res) => ok(res, { csrfToken: issueCsrf(req) }));

  app.post('/api/auth/login', createRateLimiter({ windowMs: 5 * 60 * 1000, max: 10 }), (req, res) => {
    const cleanUsername = String(req.body.username || '').trim().toLowerCase();
    if (cleanUsername) {
      const userRate = ADMIN_RATE_GUARD.consume(`login_user:${cleanUsername}`, { capacity: 10, windowMs: 5 * 60 * 1000 });
      if (!userRate.allowed) {
        return fail(res, 429, 'Terlalu banyak percobaan login pada akun ini. Coba lagi sebentar.');
      }
    }
    const admin = verifyAdmin(req.body.username, req.body.password);
    if (!admin) {
      try {
        audit('login_failed', 'admin', cleanUsername || 'unknown', { ip: req.ip || '' }, null);
      } catch {}
      return fail(res, 401, 'Username atau password salah.');
    }
    req.session.regenerate((err) => {
      if (err) return fail(res, 500, 'Gagal membuat sesi login.');
      req.session.adminId = admin.id;
      ok(res, { admin, csrfToken: issueCsrf(req) });
    });
  });

  app.post('/api/auth/password', requireAuth, createRateLimiter({ windowMs: 15 * 60 * 1000, max: 5 }), (req, res) => {
    try {
      updateAdminPassword(req.admin.id, req.body.currentPassword, req.body.newPassword);
      ok(res, { message: 'Password admin berhasil diperbarui.' });
    } catch (err) {
      const code = String(err?.message || '');
      if (code === 'INVALID_CURRENT_PASSWORD') return fail(res, 400, 'Password lama salah.');
      if (code === 'WEAK_PASSWORD') return fail(res, 400, 'Password baru minimal 8 karakter.');
      return fail(res, 400, 'Gagal memperbarui password admin.');
    }
  });

  app.post('/api/auth/logout', requireAuth, (req, res) => {
    req.session.destroy(() => ok(res));
  });

  app.get('/api/auth/me', (req, res) => {
    const admin = req.session?.adminId ? getAdminById(req.session.adminId) : null;
    ok(res, { admin: admin || null, csrfToken: admin ? issueCsrf(req) : null });
  });

  app.get('/api/stats', requireAuth, (req, res) => ok(res, { stats: getDashboardStats() }));

  app.get('/api/products', requireAuth, (req, res) => {
    const result = listProducts({
      includeInactive: true,
      q: String(req.query.q || ''),
      category: String(req.query.category || ''),
      page: req.query.page,
      limit: req.query.limit,
      paginated: true,
    });
    const alertsMap = listStockAlertsMap();
    result.items = result.items.map((item) => ({
      ...item,
      waitlistCount: Number(alertsMap[item.id] || 0),
    }));
    ok(res, pagePayload(result, 'products'));
  });

  app.get('/api/products/categories', requireAuth, (req, res) => {
    ok(res, { categories: listProductCategories({ includeInactive: true, includeFallback: req.query.includeFallback === '1' }) });
  });

  app.get('/api/categories', requireAuth, (req, res) => {
    ok(res, {
      categories: listCategories({
        includeInactive: req.query.includeInactive !== 'false',
        includeFallback: req.query.includeFallback === '1',
        q: String(req.query.q || ''),
      }),
    });
  });

  app.post('/api/categories', requireAuth, (req, res) => {
    const error = validateCategoryPayload(req.body);
    if (error) return fail(res, 400, error);
    try {
      ok(res, { category: createCategory(req.body, req.admin.id) });
    } catch (err) {
      fail(res, 400, 'Gagal membuat kategori.', err.message);
    }
  });

  app.post('/api/categories/reorder', requireAuth, (req, res) => {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    if (!ids.length) return fail(res, 400, 'Urutan kategori kosong.');
    ok(res, reorderCategories(ids, req.admin.id));
  });

  app.put('/api/categories/:id', requireAuth, (req, res) => {
    const error = validateCategoryPayload(req.body);
    if (error) return fail(res, 400, error);
    try {
      const category = updateCategory(Number(req.params.id), req.body, req.admin.id);
      if (!category) return fail(res, 404, 'Kategori tidak ditemukan.');
      ok(res, { category });
    } catch (err) {
      fail(res, 400, 'Gagal memperbarui kategori.', err.message);
    }
  });

  app.delete('/api/categories/:id', requireAuth, (req, res) => {
    try {
      const result = deleteCategory(Number(req.params.id), { reassignTo: req.body?.reassignTo || '' }, req.admin.id);
      if (!result.deleted && result.reason === 'not_found') return fail(res, 404, 'Kategori tidak ditemukan.');
      if (!result.deleted && result.reason === 'default_category') return fail(res, 400, 'Kategori Lainnya tidak bisa dihapus.');
      if (!result.deleted && result.reason === 'category_in_use') return fail(res, 409, 'Kategori masih dipakai produk. Pilih opsi pindahkan produk ke Lainnya.', result);
      ok(res, result);
    } catch (err) {
      fail(res, 400, 'Gagal menghapus kategori.', err.message);
    }
  });

  app.post('/api/products', requireAuth, (req, res) => {
    const payload = productPayload(req.body);
    const error = validateProduct(payload);
    if (error) return fail(res, 400, error);
    try {
      ok(res, { product: createProductWithBulkTiers(payload, req.admin.id) });
    } catch (err) {
      fail(res, 400, err.message || 'Gagal membuat produk.', err.code || null);
    }
  });

  app.put('/api/products/:id', requireAuth, (req, res) => {
    const payload = productPayload(req.body);
    const error = validateProduct(payload);
    if (error) return fail(res, 400, error);
    try {
      const product = updateProductWithBulkTiers(Number(req.params.id), payload, req.admin.id);
      if (!product) return fail(res, 404, 'Produk tidak ditemukan.');
      ok(res, { product });
    } catch (err) {
      fail(res, 400, err.message || 'Gagal memperbarui produk.', err.code || null);
    }
  });

  app.delete('/api/products/:id', requireAuth, (req, res) => {
    try {
      if (!deleteProduct(Number(req.params.id), req.admin.id)) return fail(res, 404, 'Produk tidak ditemukan.');
      ok(res);
    } catch (err) {
      if (err?.message === 'PRODUCT_HAS_ACTIVE_RESERVATION') {
        return fail(res, 409, 'Produk tidak dapat dihapus karena masih ada tagihan QRIS / reservasi stok aktif.', err.message);
      }
      fail(res, 400, err?.message || 'Gagal menghapus produk.');
    }
  });

  app.post('/api/products/bulk', requireAuth, (req, res) => {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    if (!ids.length) return fail(res, 400, 'Pilih minimal satu produk.');
    try {
      if (req.body.action === 'delete') return ok(res, bulkDeleteProducts(ids, req.admin.id));
      if (req.body.action === 'activate') return ok(res, bulkSetProductActive(ids, true, req.admin.id));
      if (req.body.action === 'deactivate') return ok(res, bulkSetProductActive(ids, false, req.admin.id));
      return fail(res, 400, 'Aksi bulk produk tidak dikenal.');
    } catch (err) {
      if (err?.message === 'PRODUCT_HAS_ACTIVE_RESERVATION') {
        return fail(res, 409, 'Sebagian produk masih memiliki tagihan QRIS / reservasi stok aktif sehingga tidak bisa dihapus.', err.message);
      }
      return fail(res, 400, err?.message || 'Aksi bulk produk gagal.');
    }
  });

  app.get('/api/products/:id/stock', requireAuth, (req, res) => {
    const product = getProductById(Number(req.params.id), true);
    if (!product) return fail(res, 404, 'Produk tidak ditemukan.');
    const result = listStock(product.id, {
      q: String(req.query.q || ''),
      status: String(req.query.status || 'available'),
      page: req.query.page,
      limit: req.query.limit,
      paginated: true,
    });
    ok(res, {
      product: { ...product, waitlistCount: countStockAlerts(product.id) },
      ...pagePayload(result, 'stock'),
    });
  });

  const MAX_BULK_STOCK_LINES = 5000;
  function countRawLines(raw) {
    if (Array.isArray(raw)) return raw.length;
    return String(raw || '').split(/\r?\n/).length;
  }

  app.post('/api/products/:id/stock', requireAuth, async (req, res) => {
    const productId = Number(req.params.id);
    const rawInput = Array.isArray(req.body.lines) ? req.body.lines : String(req.body.text || '');
    if (countRawLines(rawInput) > MAX_BULK_STOCK_LINES) {
      return fail(res, 400, `Maksimal ${MAX_BULK_STOCK_LINES} baris stok per request.`);
    }
    const lines = Array.isArray(rawInput) ? rawInput : rawInput.split(/\r?\n/);
    const result = addStock(productId, lines, req.admin.id);
    const shouldNotify = req.body.notifyRestock !== false;
    let waitlistNotified = 0;
    let groupNotified = 0;
    let waitlistQueued = false;
    if (shouldNotify && options.bot && Number(result?.added || 0) > 0) {
      const updated = getProductById(productId, true);
      const notifyRes = await notifyStockWaitlist(options.bot, updated, {
        addedCount: Number(result.added || 0),
        delayMs: waitlistDelayMs,
        maxDmPerBatch: maxWaitlistDmPerBatch,
        onGroupRestockPosted: options.onGroupRestockPosted,
      }).catch(() => ({ notified: 0, groupNotified: 0, queued: false }));
      waitlistNotified = Number(notifyRes.notified || 0);
      groupNotified = Number(notifyRes.groupNotified || 0);
      waitlistQueued = Boolean(notifyRes.queued);
    }
    ok(res, { ...result, waitlistNotified, groupNotified, waitlistQueued });
  });

  app.post('/api/products/:id/stock/preview', requireAuth, (req, res) => {
    const rawInput = req.body.text || req.body.lines || '';
    if (countRawLines(rawInput) > MAX_BULK_STOCK_LINES) {
      return fail(res, 400, `Maksimal ${MAX_BULK_STOCK_LINES} baris stok per preview.`);
    }
    const preview = previewStockImport(Number(req.params.id), rawInput);
    if (!preview) return fail(res, 404, 'Produk tidak ditemukan.');
    ok(res, { preview });
  });

  app.get('/api/products/:id/stock/export.txt', requireAuth, (req, res) => {
    const product = getProductById(Number(req.params.id), true);
    if (!product) return fail(res, 404, 'Produk tidak ditemukan.');
    const status = String(req.query.status || 'available');
    const raw = listStock(product.id, { status });
    const items = Array.isArray(raw) ? raw : (raw?.items || []);
    const safeCode = String(product.kode || product.id).replace(/[^a-zA-Z0-9._-]/g, '_');
    const text = items.map((row) => String(row.value || '')).join('\n');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="stock-${safeCode}-${status}.txt"`);
    res.send(text);
  });

  app.post('/api/products/:id/stock/bulk-add', requireAuth, async (req, res) => {
    const productId = Number(req.params.id);
    const rawInput = req.body.text || req.body.lines || '';
    if (countRawLines(rawInput) > MAX_BULK_STOCK_LINES) {
      return fail(res, 400, `Maksimal ${MAX_BULK_STOCK_LINES} baris stok per bulk upload.`);
    }
    const result = bulkAddStock(productId, rawInput, req.admin.id);
    if (!result) return fail(res, 404, 'Produk tidak ditemukan.');
    const shouldNotify = req.body.notifyRestock !== false;
    let waitlistNotified = 0;
    let groupNotified = 0;
    let waitlistQueued = false;
    const updated = Number(result?.added || 0) > 0 ? getProductById(productId, true) : null;
    if (shouldNotify && options.bot && updated) {
      const notifyRes = await notifyStockWaitlist(options.bot, updated, {
        addedCount: Number(result.added || 0),
        delayMs: waitlistDelayMs,
        maxDmPerBatch: maxWaitlistDmPerBatch,
        onGroupRestockPosted: options.onGroupRestockPosted,
      }).catch(() => ({ notified: 0, groupNotified: 0, queued: false }));
      waitlistNotified = Number(notifyRes.notified || 0);
      groupNotified = Number(notifyRes.groupNotified || 0);
      waitlistQueued = Boolean(notifyRes.queued);
    }
    ok(res, { ...result, waitlistNotified, groupNotified, waitlistQueued });
  });

  app.post('/api/stock/bulk-delete', requireAuth, (req, res) => {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    ok(res, bulkDeleteStockItems(ids, req.admin.id));
  });

  app.put('/api/stock/:id', requireAuth, (req, res) => {
    try {
      const item = updateStockItem(Number(req.params.id), req.body.value, req.admin.id);
      if (!item) return fail(res, 404, 'Stok tidak ditemukan.');
      ok(res, { item });
    } catch (err) {
      if (err?.message === 'STOCK_ITEM_LOCKED') {
        return fail(res, 409, 'Stok tidak dapat diubah karena sedang di-booking QRIS atau sudah terjual.', err.message);
      }
      fail(res, 400, err?.message || 'Gagal memperbarui stok.');
    }
  });

  app.delete('/api/stock/:id', requireAuth, (req, res) => {
    try {
      if (!deleteStockItem(Number(req.params.id), req.admin.id)) return fail(res, 404, 'Stok tidak ditemukan.');
      ok(res);
    } catch (err) {
      if (err?.message === 'STOCK_ITEM_LOCKED') {
        return fail(res, 409, 'Stok tidak dapat dihapus karena sedang di-booking QRIS atau sudah terjual.', err.message);
      }
      fail(res, 400, err?.message || 'Gagal menghapus stok.');
    }
  });

  app.get('/api/products/:id/bulk-tiers', requireAuth, (req, res) => {
    ok(res, { tiers: listBulkTiers(Number(req.params.id)) });
  });

  app.put('/api/products/:id/bulk-tiers', requireAuth, (req, res) => {
    try {
      const tiers = Array.isArray(req.body.tiers) ? req.body.tiers : [];
      const result = setBulkTiers(Number(req.params.id), tiers, req.admin.id);
      if (result === null) return fail(res, 404, 'Produk tidak ditemukan.');
      ok(res, { tiers: result });
    } catch (err) {
      fail(res, 400, err.message || 'Tier bulk tidak valid.', err.code || null);
    }
  });

  app.get('/api/users', requireAuth, (req, res) => {
    const result = listUsers({
      q: String(req.query.q || ''),
      sort: String(req.query.sort || 'newest'),
      verified: req.query.verified !== undefined ? String(req.query.verified) : '',
      page: req.query.page,
      limit: req.query.limit,
      paginated: true,
    });
    ok(res, pagePayload(result, 'users'));
  });

  app.post('/api/users/:whatsappId/verify', requireAuth, (req, res) => {
    const targetId = decodeURIComponent(String(req.params.whatsappId || '').trim());
    if (!targetId) return fail(res, 400, 'WhatsApp ID tidak valid.');
    const existing = getUserByWhatsappId(targetId);
    if (!existing) return fail(res, 404, 'User tidak ditemukan.');
    const nextVerified = req.body.verified !== false;
    try {
      const user = setUserVerified(targetId, nextVerified, req.admin.id);
      ok(res, { user });
    } catch (err) {
      fail(res, 400, err.message || 'Gagal memperbarui status verifikasi user.');
    }
  });

  app.post('/api/users/:whatsappId/saldo', requireAuth, (req, res) => {
    const amount = Number(req.body.amount);
    if (!Number.isSafeInteger(amount) || Math.abs(amount) > 1_000_000_000) {
      return fail(res, 400, 'Nominal saldo harus bilangan bulat valid (maks Rp1.000.000.000).');
    }
    if (req.body.mode === 'set' && amount < 0) {
      return fail(res, 400, 'Nominal set saldo minimal 0.');
    }
    if (!String(req.body.reason || '').trim()) return fail(res, 400, 'Alasan perubahan saldo wajib diisi.');
    const targetId = decodeURIComponent(String(req.params.whatsappId || '').trim());
    if (!targetId) return fail(res, 400, 'WhatsApp ID tidak valid.');
    try {
      const user = req.body.mode === 'set'
        ? setSaldo(targetId, amount, req.admin.id)
        : adjustSaldo(targetId, amount, req.body.reason || 'manual', req.admin.id);
      ok(res, { user });
    } catch (err) {
      fail(res, 400, err.message || 'Gagal memperbarui saldo.');
    }
  });

  app.get('/api/transactions', requireAuth, (req, res) => {
    const result = listTransactions({ ...req.query, paginated: true });
    ok(res, pagePayload(result, 'transactions'));
  });

  app.get('/api/transactions/export.csv', requireAuth, (req, res) => {
    const rows = listTransactions({ ...req.query, limit: 10000 });
    const header = ['id', 'whatsapp_id', 'nama', 'kode', 'jumlah', 'harga', 'tanggal', 'payment', 'status', 'trxid'];
    const csv = [
      header.join(','),
      ...rows.map((row) => header.map((key) => sanitizeCsvCell(row[key] ?? '')).join(',')),
    ].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="transactions.csv"');
    res.send(csv);
  });

  app.get('/api/vouchers', requireAuth, (req, res) => {
    const result = listVouchers({ q: String(req.query.q || ''), active: req.query.active, page: req.query.page, limit: req.query.limit, paginated: true });
    ok(res, pagePayload(result, 'vouchers'));
  });

  app.post('/api/vouchers', requireAuth, (req, res) => {
    const payload = voucherPayload(req.body);
    const error = validateVoucher(payload);
    if (error) return fail(res, 400, error);
    try {
      ok(res, { voucher: createVoucher(payload, req.admin.id) });
    } catch (err) {
      fail(res, 400, 'Gagal membuat voucher.', err.message);
    }
  });

  app.put('/api/vouchers/:id', requireAuth, (req, res) => {
    const payload = voucherPayload(req.body);
    const error = validateVoucher(payload);
    if (error) return fail(res, 400, error);
    try {
      const voucher = updateVoucher(Number(req.params.id), payload, req.admin.id);
      if (!voucher) return fail(res, 404, 'Voucher tidak ditemukan.');
      ok(res, { voucher });
    } catch (err) {
      fail(res, 400, 'Gagal memperbarui voucher.', err.message);
    }
  });

  app.delete('/api/vouchers/:id', requireAuth, (req, res) => {
    if (!deleteVoucher(Number(req.params.id), req.admin.id)) return fail(res, 404, 'Voucher tidak ditemukan.');
    ok(res);
  });

  app.post('/api/vouchers/bulk', requireAuth, (req, res) => {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    if (!ids.length) return fail(res, 400, 'Pilih minimal satu voucher.');
    if (req.body.action === 'delete') return ok(res, bulkDeleteVouchers(ids, req.admin.id));
    if (req.body.action === 'activate') return ok(res, bulkSetVoucherActive(ids, true, req.admin.id));
    if (req.body.action === 'deactivate') return ok(res, bulkSetVoucherActive(ids, false, req.admin.id));
    return fail(res, 400, 'Aksi bulk voucher tidak dikenal.');
  });

  app.get('/api/flash-sales', requireAuth, (req, res) => {
    const sales = listFlashSales({ includeInactive: req.query.includeInactive !== 'false' });
    ok(res, { sales });
  });

  app.get('/api/flash-sales/:id', requireAuth, (req, res) => {
    const sale = getFlashSale(Number(req.params.id));
    if (!sale) return fail(res, 404, 'Flash sale tidak ditemukan.');
    ok(res, { sale });
  });

  app.post('/api/flash-sales', requireAuth, (req, res) => {
    try {
      ok(res, { sale: createFlashSale(req.body, req.admin.id) });
    } catch (err) {
      fail(res, 400, translateFlashSaleError(err), err.message);
    }
  });

  app.put('/api/flash-sales/:id', requireAuth, (req, res) => {
    try {
      const sale = updateFlashSale(Number(req.params.id), req.body, req.admin.id);
      if (!sale) return fail(res, 404, 'Flash sale tidak ditemukan.');
      ok(res, { sale });
    } catch (err) {
      fail(res, 400, translateFlashSaleError(err), err.message);
    }
  });

  app.delete('/api/flash-sales/:id', requireAuth, (req, res) => {
    if (!deleteFlashSale(Number(req.params.id), req.admin.id)) return fail(res, 404, 'Flash sale tidak ditemukan.');
    ok(res);
  });

  app.post('/api/flash-sales/:id/items', requireAuth, (req, res) => {
    try {
      ok(res, { sale: createFlashSaleItem(Number(req.params.id), req.body, req.admin.id) });
    } catch (err) {
      fail(res, 400, translateFlashSaleError(err), err.message);
    }
  });

  app.put('/api/flash-sale-items/:id', requireAuth, (req, res) => {
    try {
      const sale = updateFlashSaleItem(Number(req.params.id), req.body, req.admin.id);
      if (!sale) return fail(res, 404, 'Item flash sale tidak ditemukan.');
      ok(res, { sale });
    } catch (err) {
      fail(res, 400, translateFlashSaleError(err), err.message);
    }
  });

  app.delete('/api/flash-sale-items/:id', requireAuth, (req, res) => {
    try {
      if (!deleteFlashSaleItem(Number(req.params.id), req.admin.id)) return fail(res, 404, 'Item flash sale tidak ditemukan.');
      ok(res);
    } catch (err) {
      fail(res, 400, translateFlashSaleError(err), err.message);
    }
  });

  app.get('/api/flash-sale-items/:id/stock', requireAuth, (req, res) => {
    ok(res, { stock: listFlashSaleStock(Number(req.params.id)) });
  });

  app.post('/api/flash-sale-items/:id/allocate-stock', requireAuth, (req, res) => {
    try {
      const result = allocateFlashSaleStock(Number(req.params.id), Number(req.body.quantity || req.body.qty || 0), req.admin.id);
      ok(res, result);
    } catch (err) {
      fail(res, 400, translateFlashSaleError(err), err.message);
    }
  });

  app.post('/api/flash-sale-items/:id/release-stock', requireAuth, (req, res) => {
    try {
      const result = releaseFlashSaleStock(Number(req.params.id), Number(req.body.quantity || req.body.qty || 0), req.admin.id);
      ok(res, result);
    } catch (err) {
      fail(res, 400, translateFlashSaleError(err), err.message);
    }
  });

  app.get('/api/settings', requireAuth, (req, res) => ok(res, { settings: publicSettings() }));

  app.put('/api/settings', requireAuth, (req, res) => {
    try {
      if (req.body.BOT_IMAGE_PATH !== undefined && String(req.body.BOT_IMAGE_PATH).trim() !== '') {
        req.body.BOT_IMAGE_PATH = validateSafeImagePath(req.body.BOT_IMAGE_PATH);
      }
    } catch (err) {
      return fail(res, 400, err.message || 'Pengaturan tidak valid.');
    }
    const allowed = [
      'BOT_NAME',
      'CHANNEL_STORE',
      'CUSTOMER_SERVICE',
      'OWNER_CONTACT_URL',
      'ADMIN_WEB_URL',
      'BOT_IMAGE_PATH',
      ...Object.keys(DEFAULT_BOT_SETTINGS),
    ];
    for (const key of allowed) {
      if (req.body[key] !== undefined) setSetting(key, req.body[key]);
    }
    ok(res, { settings: publicSettings() });
  });

  app.post('/api/settings/upload', requireAuth, (req, res) => {
    try {
      const uploaded = saveUploadedBotImage(req.body);
      setSetting('BOT_IMAGE_PATH', uploaded.path);
      ok(res, { uploaded, settings: publicSettings() });
    } catch (err) {
      fail(res, 400, err.message || 'Upload gambar gagal.');
    }
  });

  app.post('/api/backup', requireAuth, async (req, res) => {
    try {
      const file = await backupDatabase();
      ok(res, { file });
    } catch (err) {
      fail(res, 500, 'Backup database gagal.', err.message);
    }
  });

  app.get('/api/database/overview', requireAuth, (req, res) => {
    try {
      const health = databaseHealth.status();
      ok(res, {
        overview: getDatabaseOverview(),
        health: {
          ready: health.ready,
          integrity: health.integrity,
          diskFreeBytes: health.disk.freeBytes,
          minimumDiskFreeBytes: health.disk.minimumFreeBytes,
          lastCheck: health.lastCheck,
        },
      });
    } catch (err) {
      fail(res, 500, 'Gagal memuat ringkasan database.', err.message);
    }
  });

  app.get('/api/backup/download', requireAuth, async (req, res) => {
    try {
      const file = await backupDatabase();
      const filename = path.basename(file);
      res.download(file, filename, (err) => {
        if (err && !res.headersSent) {
          fail(res, 500, 'Gagal mengunduh file backup.', err.message);
        }
      });
    } catch (err) {
      fail(res, 500, 'Backup database gagal.', err.message);
    }
  });

  async function inspectShomerchStatus() {
    const publicBase = String(publicSettings().ADMIN_WEB_URL || '').replace(/\/+$/, '');
    const webhookUrl = publicBase ? `${publicBase}/api/webhooks/shomerch` : '/api/webhooks/shomerch';
    const baseInfo = {
      provider: 'shomerch',
      configured: shomerchClient.isConfigured(),
      webhookEnabled: shomerchClient.hasWebhookSecret(),
      webhookUrl,
      pollIntervalMs: shomerchClient.hasWebhookSecret()
        ? appSettings.Shomerch.WebhookBackupPollMs
        : appSettings.Shomerch.PollIntervalMs,
      qrExpiresIn: appSettings.Shomerch.QrExpiresIn,
      rateLimit: shomerchClient.getRateLimitState(),
    };
    if (!shomerchClient.isConfigured()) {
      return { ...baseInfo, ping: null, me: null, error: 'SHOMERCH_API_KEY belum diisi di .env.' };
    }
    let pingData = null;
    let meData = null;
    let errorMessage = null;
    try {
      pingData = await shomerchClient.ping();
    } catch (err) {
      errorMessage = err.message || 'Gagal menghubungi SHOMERCH.';
    }
    if (pingData?.plan_active) {
      try {
        meData = await shomerchClient.getMe();
      } catch (err) {
        if (!errorMessage) errorMessage = err.message || null;
      }
    }
    return {
      ...baseInfo,
      rateLimit: shomerchClient.getRateLimitState(),
      ping: pingData,
      me: meData,
      error: errorMessage,
    };
  }

  app.get('/api/payment/status', requireAuth, async (req, res) => {
    try {
      const payment = await inspectShomerchStatus();
      ok(res, { payment });
    } catch (err) {
      fail(res, 500, 'Gagal mengecek status payment gateway.', err.message);
    }
  });

  app.post('/api/payment/ping', requireAuth, async (req, res) => {
    try {
      const payment = await inspectShomerchStatus();
      ok(res, { payment });
    } catch (err) {
      fail(res, 500, 'Gagal tes koneksi SHOMERCH.', err.message);
    }
  });

  app.get('/api/payment/reviews', requireAuth, (req, res) => {
    try {
      const status = String(req.query.status || 'open').trim().toLowerCase();
      const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));
      const reviews = listManualPaymentReviews({ status, limit });
      ok(res, { reviews });
    } catch (err) {
      fail(res, 500, 'Gagal memuat daftar tinjauan pembayaran manual.', err.message);
    }
  });

  app.post('/api/payment/reviews/:trxid/resolve', requireAuth, (req, res) => {
    const trxid = decodeURIComponent(String(req.params.trxid || '').trim());
    if (!trxid) return fail(res, 400, 'TRXID tidak valid.');
    try {
      const review = resolveManualPaymentReview(trxid, `admin:${req.admin.username || req.admin.id}`);
      if (!review) return fail(res, 404, 'Tinjauan manual tidak ditemukan.');
      audit('resolve_manual_review', 'payment_review', trxid, { amount: review.amount, reason: review.reason }, req.admin.id);
      ok(res, { review });
    } catch (err) {
      fail(res, 400, err.message || 'Gagal menyelesaikan tinjauan manual.');
    }
  });

  app.get('/api/groups', requireAuth, (req, res) => {
    ok(res, { groups: listAllowedGroups() });
  });

  app.post('/api/groups', requireAuth, (req, res) => {
    const jid = String(req.body.jid || '').trim();
    if (!jid || !jid.endsWith('@g.us') || jid.length > 120) {
      return fail(res, 400, 'Format JID grup harus diakhiri @g.us (cek pakai /getid di grup).');
    }
    try {
      allowGroup(jid);
      audit('allow_group', 'group', jid, {}, req.admin.id);
      options.bot?.refreshGroupMembers?.(jid).catch(() => {});
      ok(res, { groups: listAllowedGroups() });
    } catch (err) {
      fail(res, 400, err.message || 'Gagal menambahkan grup.');
    }
  });

  app.delete('/api/groups/:jid', requireAuth, (req, res) => {
    const jid = decodeURIComponent(String(req.params.jid || '').trim());
    if (!jid) return fail(res, 400, 'JID grup tidak valid.');
    try {
      disallowGroup(jid);
      audit('disallow_group', 'group', jid, {}, req.admin.id);
      ok(res, { groups: listAllowedGroups() });
    } catch (err) {
      fail(res, 400, err.message || 'Gagal menghapus grup.');
    }
  });

  ensureDir(UPLOAD_DIR);
  app.use('/uploads', requireAuth, express.static(UPLOAD_DIR));

  app.use('/api', (req, res) => fail(res, 404, 'Endpoint tidak ditemukan.'));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const tooLarge = error?.type === 'entity.too.large' || error?.code === 'LIMIT_FILE_SIZE';
    return fail(
      res,
      tooLarge ? 413 : 400,
      tooLarge ? 'Ukuran request melebihi batas.' : 'Request tidak dapat dibaca.',
      error?.message
    );
  });

  if (fs.existsSync(DIST_DIR)) {
    app.use(express.static(DIST_DIR));
    app.get(/.*/, (req, res) => res.sendFile(path.join(DIST_DIR, 'index.html')));
  }

  async function detectRuntimeServerHost() {
    const panelIp = String(process.env.SERVER_IP || process.env.P_SERVER_IP || '').trim();
    if (panelIp && !['0.0.0.0', '127.0.0.1', '::', 'localhost'].includes(panelIp)) {
      return panelIp;
    }
    try {
      const res = await axios.get('https://api.ipify.org?format=text', { timeout: 2000 });
      const ip = String(res?.data || '').trim();
      if (/^[0-9a-fA-F.:]+$/.test(ip)) return ip;
    } catch {}
    const nets = os.networkInterfaces();
    for (const list of Object.values(nets)) {
      for (const net of (list || [])) {
        if (net && net.family === 'IPv4' && !net.internal) return net.address;
      }
    }
    return 'localhost';
  }

  const server = app.listen(port, host, () => {
    const address = server.address();
    const actualPort = typeof address === 'object' && address ? address.port : port;
    const publicUrl = String(process.env.ADMIN_WEB_URL || '').trim();
    console.log(`Admin dashboard listening on ${host}:${actualPort}`);
    if (options.port === 0) {
      if (publicUrl) console.log(`Admin dashboard public URL: ${publicUrl}`);
      return;
    }
    detectRuntimeServerHost().then((detectedHost) => {
      const autoUrl = `http://${detectedHost}:${actualPort}`;
      if (!allowedOrigins.includes(autoUrl)) allowedOrigins.push(autoUrl);
      console.log('==============================================');
      console.log(`Server Host / Port : ${detectedHost}:${actualPort}`);
      console.log(`Auto Admin Web URL : ${autoUrl}`);
      if (publicUrl) {
        console.log(`Env ADMIN_WEB_URL  : ${publicUrl}`);
      } else {
        console.log('Tips: salin URL di atas ke ADMIN_WEB_URL di .env');
      }
      console.log('==============================================');
    }).catch(() => {});
  });
  server.requestTimeout = 120_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;

  const close = async () => {
    clearInterval(retentionTimer);
    databaseHealth.stop();
    await new Promise((resolve) => server.close(resolve));
  };

  return { app, server, close, databaseHealth };
}

if (require.main === module) {
  startAdminServer();
}

module.exports = { startAdminServer, notifyStockWaitlist };
