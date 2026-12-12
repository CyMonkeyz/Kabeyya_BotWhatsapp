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
const { isGroupJid } = require('./waJid');
const { DEFAULT_BOT_SETTINGS, BOT_COPY, orderGuide } = require('./messages');
const {
  formatNumber,
  formatRupiah,
  formatMentionTag,
  formatHomeCaption,
  formatDmMemberMenuCaption,
  formatGroupOnlyShopNotice,
  formatNotGroupMemberNotice,
  formatMathVerificationPrompt,
  formatVerificationSuccessNotice,
  formatGroupVerifyNotice,
  formatGroupQrisSentNotice,
  formatGroupOrderSuccessNotice,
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
  formatWarrantyReport,
  formatTestimoniPost,
  formatMaintenanceNotice,
  formatError,
} = require('./waMessages');

function generateMathChallenge() {
  const op = crypto.randomInt(0, 3);
  if (op === 0) {
    const a = crypto.randomInt(2, 16);
    const b = crypto.randomInt(2, 15);
    return { question: `${a} + ${b}`, answer: a + b };
  }
  if (op === 1) {
    const a = crypto.randomInt(8, 22);
    const b = crypto.randomInt(2, a);
    return { question: `${a} - ${b}`, answer: a - b };
  }
  const a = crypto.randomInt(2, 8);
  const b = crypto.randomInt(2, 7);
  return { question: `${a} × ${b}`, answer: a * b };
}

dayjs.extend(utc);
dayjs.extend(timezone);

const TOPUP_PRESETS = [10_000, 25_000, 50_000, 100_000, 250_000];
const MAX_TOPUP_AMOUNT = 10_000_000;
const MIN_QRIS_AMOUNT = 1_000;
const DEFAULT_QR_EXPIRES_SEC = 720; // Tetap 12 menit
const PER_PAGE = 10;
const HISTORY_PER_PAGE = 5;
const POPULAR_PER_PAGE = 5;
const GROUP_SNAPSHOT_TTL_MS = 30 * 60 * 1000;
const GROUP_SNAPSHOT_MAX = 300;
const CONFIRM_PAYMENT_WORDS = new Set(['ya', 'bayar', 'lanjut', 'konfirmasi']);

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

const SENSITIVE_OWNER_COMMANDS = new Set([
  '/admin', '/status', '/backup', '/rekap', '/maintenance', '/review', '/resolve', '/bc', '/broadcast',
  ...MOVED_ADMIN_COMMANDS,
]);

const HOME_GREETINGS = new Set([
  '/start', 'start', 'menu', '/menu', 'halo', 'hai', 'hi', 'p', 'home',
  'pagi', 'siang', 'sore', 'malam', 'assalamualaikum', 'min', 'kak', 'order', 'mau beli',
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
      `└─ Format: \`email@mail.com|password\``,
      '',
      `_Kirim email & password tujuan._`,
      `_Data disimpan terenkripsi._`,
      `_(Ketik \`bantuan\` / \`cs\` jika bingung)_`,
    ].join('\n');
  }
  return [
    `🔐 *EMAIL UNTUK PRODUK*`,
    '',
    `├─ Produk: *${productName}*`,
    `└─ Contoh: \`email@mail.com\``,
    '',
    `_Kirim email yang ingin dipakai._`,
    `_(Ketik \`bantuan\` / \`cs\` jika bingung)_`,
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
  qrisRateLimit = {
    capacity: 3,
    windowMs: 5 * 60 * 1000,
    postCancelCooldownMs: 20_000,
    maxCancelsPerHour: 6,
  },
  groupRateLimit = {
    groupCapacity: 10,
    groupWindowMs: 30_000,
    userCapacity: 4,
    userWindowMs: 10_000,
  },
  now = () => Date.now(),
  logger = console,
} = {}) {
  const sessions = new Map();
  const userLocks = new Map();
  const ownerAlertCooldown = new Map();
  const cancelCooldownUntil = new Map();
  const groupListSnapshots = new Map();
  const rateGuard = createTokenBucketGuard({ maxEntries: 10_000 });
  const qrisRateGuard = createTokenBucketGuard({ maxEntries: 10_000 });
  const cancelAbuseGuard = createTokenBucketGuard({ maxEntries: 10_000 });
  const groupFloodGuard = createTokenBucketGuard({ maxEntries: 1_000 });
  const groupUserGuard = createTokenBucketGuard({ maxEntries: 10_000 });
  const verifyGenGuard = createTokenBucketGuard({ maxEntries: 10_000 });
  const groupVerifyRemindGuard = createTokenBucketGuard({ maxEntries: 10_000 });
  const nonMemberReplyGuard = createTokenBucketGuard({ maxEntries: 10_000 });
  const qrDir = path.join(dataDir, 'QR');
  let activeVerifier = paymentVerifier;

  if (!fs.existsSync(qrDir)) fs.mkdirSync(qrDir, { recursive: true });

  const ownerSet = new Set(Array.isArray(settings.OwnerPhones) ? settings.OwnerPhones.map(String) : []);
  const defaultGroupMode = ['allowlist', 'all', 'off'].includes(String(settings.WaGroupMode || 'allowlist').toLowerCase())
    ? String(settings.WaGroupMode || 'allowlist').toLowerCase()
    : 'allowlist';

  // Bersihkan sesi idle, cooldown lama, dan snapshot grup secara berkala agar RAM tetap ringan.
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
    for (const [msgId, snap] of groupListSnapshots.entries()) {
      if (currentNow - Number(snap?.createdAt || 0) > GROUP_SNAPSHOT_TTL_MS) {
        groupListSnapshots.delete(msgId);
      }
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

  function runtimeBoolSetting(key, envFallback = false) {
    const saved = db.getSettings?.() || {};
    if (saved[key] !== undefined && String(saved[key]).trim() !== '') {
      const v = String(saved[key]).trim().toLowerCase();
      if (['1', 'true', 'yes', 'on'].includes(v)) return true;
      if (['0', 'false', 'no', 'off'].includes(v)) return false;
    }
    return Boolean(envFallback);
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

  function runtimeGroupMode() {
    const saved = db.getSettings?.()?.WA_GROUP_MODE;
    const raw = String(saved || defaultGroupMode || 'allowlist').trim().toLowerCase();
    return ['allowlist', 'all', 'off'].includes(raw) ? raw : 'allowlist';
  }

  function runtimeGroupInviteUrl() {
    return runtimeSetting('WA_GROUP_INVITE_URL', settings.WaGroupInviteUrl || settings.ChannelStore || '');
  }

  function isGroupMemberRequired() {
    const defaultVal = settings.WaRequireGroupMember !== undefined ? Boolean(settings.WaRequireGroupMember) : true;
    return runtimeBoolSetting('WA_REQUIRE_GROUP_MEMBER', defaultVal);
  }

  function isVerificationRequired() {
    const defaultVal = settings.WaRequireVerification !== undefined ? Boolean(settings.WaRequireVerification) : true;
    return runtimeBoolSetting('WA_REQUIRE_VERIFICATION', defaultVal);
  }

  function isAutoSendBackupEnabled() {
    const defaultVal = settings.WaAutoSendBackup !== undefined ? Boolean(settings.WaAutoSendBackup) : true;
    return runtimeBoolSetting('WA_AUTO_SEND_BACKUP', defaultVal);
  }

  function getOfficialShopGroups() {
    const allowed = typeof db.listAllowedGroups === 'function' ? db.listAllowedGroups() : [];
    return allowed.filter(Boolean);
  }

  function isGroupOnlyShopEnforced(whatsappId) {
    if (isOwner(whatsappId)) return false;
    if (runtimeGroupMode() === 'off') return false;
    return getOfficialShopGroups().length > 0;
  }

  function isOwner(whatsappId) {
    return ownerSet.has(String(whatsappId || '').trim());
  }

  function isMaintenanceEnabled() {
    const raw = runtimeSetting('MAINTENANCE_MODE', 'false').toLowerCase();
    return ['1', 'true', 'yes', 'on'].includes(raw);
  }

  async function checkUserGroupMembership({ whatsappId, lid = '', jid = '', inAllowedGroup = false } = {}) {
    if (isOwner(whatsappId)) return { allowed: true };
    if (!isGroupMemberRequired()) return { allowed: true };
    if (inAllowedGroup) return { allowed: true };

    const shopGroups = getOfficialShopGroups();
    if (!shopGroups.length) {
      // Jika belum ada grup resmi yang diaktifkan Owner sama sekali, cek apakah waClient mendukung pengecekan
      if (typeof waClient?.isGroupMember !== 'function') return { allowed: true };
      logger.warn?.(
        `[GroupGate] User ${whatsappId} ditolak karena belum ada Grup Utama yang diaktifkan. Ketik /enablegroup di dalam grup toko.`
      );
      return { allowed: false, reason: 'NO_OFFICIAL_GROUP' };
    }
    if (typeof waClient?.isGroupMember !== 'function') {
      return { allowed: true };
    }
    const savedUser = db.getUserByWhatsappId?.(whatsappId) || null;
    const effectiveLid = lid || savedUser?.lid || '';
    const effectiveJid = jid || savedUser?.jid || '';
    const member = await waClient.isGroupMember(shopGroups, {
      whatsappId,
      lid: effectiveLid,
      jid: effectiveJid,
    });
    if (!member) {
      const counts = shopGroups.map((g) => {
        const st = waClient.getGroupMemberStats?.(g);
        return `${g}:${st?.participantCount ?? 0}`;
      }).join(', ');
      logger.log?.(
        `[GroupGate] User ${whatsappId} (lid=${effectiveLid || '-'}) tidak ditemukan di Grup Utama [${counts}].`
      );
    }
    return member ? { allowed: true } : { allowed: false, reason: 'NOT_GROUP_MEMBER' };
  }

  async function handleDmVerification(safeReplyJid, whatsappId, buyerName, cleanText) {
    const currentNow = now();
    const challenge = db.getUserVerificationChallenge?.(whatsappId) || null;

    if (challenge && challenge.lockedUntil > currentNow) {
      const waitMin = Math.max(1, Math.ceil((challenge.lockedUntil - currentNow) / 60_000));
      await replyText(safeReplyJid, `⏳ Terlalu banyak percobaan verifikasi salah.\nTunggu sekitar *${waitMin} menit* lagi lalu chat ke sini kembali ya.`);
      return 'locked';
    }

    if (challenge && challenge.expiresAt > currentNow && challenge.question) {
      const rawNum = String(cleanText || '').trim();
      const parsed = /^\d+$/.test(rawNum) ? Number(rawNum) : null;
      if (parsed !== null && parsed === Number(challenge.answer)) {
        db.setUserVerified?.(whatsappId, true);
        await replyText(safeReplyJid, formatVerificationSuccessNotice({
          displayName: buyerName,
          groupInviteUrl: runtimeGroupInviteUrl(),
        }));
        return 'verified';
      }

      const nextAttempts = Number(challenge.attempts || 0) + 1;
      if (nextAttempts >= 3) {
        const nextCycles = Number(challenge.failedCycles || 0) + 1;
        if (nextCycles >= 2) {
          db.saveUserVerificationChallenge?.(whatsappId, {
            question: '',
            answer: 0,
            attempts: 0,
            failedCycles: 0,
            expiresAt: currentNow,
            lockedUntil: currentNow + 5 * 60 * 1000,
          });
          await replyText(safeReplyJid, '🔒 Verifikasi gagal terlalu sering.\nDemi keamanan, tunggu *5 menit* lagi lalu chat kembali ya.');
          return 'locked';
        }
        const fresh = generateMathChallenge();
        db.saveUserVerificationChallenge?.(whatsappId, {
          question: fresh.question,
          answer: fresh.answer,
          attempts: 0,
          failedCycles: nextCycles,
          expiresAt: currentNow + 5 * 60 * 1000,
          lockedUntil: 0,
        });
        await replyText(safeReplyJid, formatMathVerificationPrompt({
          botName: runtimeBotName(),
          displayName: buyerName,
          question: fresh.question,
          retryNote: '❌ Jawaban salah (3/3). Coba soal baru yang gampang ini ya:',
        }));
        return 'pending';
      }

      db.saveUserVerificationChallenge?.(whatsappId, {
        ...challenge,
        attempts: nextAttempts,
      });
      await replyText(
        safeReplyJid,
        `❌ Jawaban belum tepat *(percobaan ${nextAttempts}/3)*.\n\n🧮 Berapa hasil dari: *${challenge.question}* ?\n_(Balas angkanya saja)_`
      );
      return 'pending';
    }

    const genAllowed = verifyGenGuard.consume(`vgen:${whatsappId}`, { capacity: 5, windowMs: 15 * 60 * 1000 });
    if (!genAllowed.allowed) {
      await replyText(safeReplyJid, '⏳ Terlalu sering meminta soal verifikasi. Tunggu beberapa menit lagi ya.');
      return 'locked';
    }

    const fresh = generateMathChallenge();
    db.saveUserVerificationChallenge?.(whatsappId, {
      question: fresh.question,
      answer: fresh.answer,
      attempts: 0,
      failedCycles: challenge ? Number(challenge.failedCycles || 0) : 0,
      expiresAt: currentNow + 5 * 60 * 1000,
      lockedUntil: 0,
    });
    await replyText(safeReplyJid, formatMathVerificationPrompt({
      botName: runtimeBotName(),
      displayName: buyerName,
      question: fresh.question,
    }));
    return 'pending';
  }

  async function sendGroupTagNotification(groupJid, text, mentionJid = '') {
    const targetGroup = String(groupJid || '').trim();
    if (!targetGroup || !isGroupJid(targetGroup)) return false;
    if (runtimeGroupMode() === 'off') return false;
    if (runtimeGroupMode() === 'allowlist' && !db.isGroupAllowed?.(targetGroup)) return false;
    try {
      const opts = mentionJid && String(mentionJid).includes('@') ? { mentions: [String(mentionJid)] } : {};
      await replyText(targetGroup, text, opts);
      return true;
    } catch (err) {
      logger.warn?.('[WhatsApp] Gagal mengirim notifikasi grup:', err?.message || err);
      return false;
    }
  }

  function resolveNotifyGroup(whatsappId, sourceGroupJid = '') {
    const src = String(sourceGroupJid || '').trim();
    if (src && isGroupJid(src)) return src;
    if (isOwner(whatsappId)) return '';
    const official = getOfficialShopGroups();
    return official.length ? official[0] : '';
  }

  function resolveMentionJid(whatsappId, preferredMentionJid = '') {
    const clean = String(preferredMentionJid || '').trim();
    if (clean && clean.includes('@')) return clean;
    const user = db.getUserByWhatsappId?.(whatsappId);
    if (user?.jid && !isGroupJid(user.jid)) return String(user.jid);
    if (user?.lid && String(user.lid).includes('@')) return String(user.lid);
    const digits = String(whatsappId || '').replace(/[^0-9]/g, '');
    return digits ? `${digits}@s.whatsapp.net` : '';
  }

  function getBotPhoneForLink(fallbackBotPhone = '') {
    const direct = String(fallbackBotPhone || '').replace(/[^0-9]/g, '');
    if (direct.length >= 8) return direct;
    const statusId = String(waClient?.getStatus?.()?.user?.id || '');
    const digits = statusId.split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
    return digits.length >= 8 ? digits : '';
  }

  /**
   * HARD PRIVACY BOUNDARY: Data sensitif (QRIS, akun, saldo, riwayat, kredensial, laporan owner)
   * TIDAK BOLEH PERNAH dikirim ke grup (@g.us).
   */
  function assertPrivateTarget(target, fallbackWhatsappId) {
    const clean = String(target || '').trim();
    if (!clean || isGroupJid(clean)) {
      const fb = String(fallbackWhatsappId || '').trim();
      if (fb && !isGroupJid(fb)) return fb;
      throw new Error('PRIVATE_TARGET_REQUIRED');
    }
    return clean;
  }

  function saveGroupSnapshot(sentMsg, snapshot) {
    const msgId = String(sentMsg?.key?.id || '').trim();
    if (!msgId || !snapshot) return;
    if (groupListSnapshots.has(msgId)) groupListSnapshots.delete(msgId);
    groupListSnapshots.set(msgId, { ...snapshot, createdAt: now() });
    if (groupListSnapshots.size > GROUP_SNAPSHOT_MAX) {
      const oldest = groupListSnapshots.keys().next().value;
      groupListSnapshots.delete(oldest);
    }
  }

  function getGroupSnapshot(msgId) {
    const key = String(msgId || '').trim();
    if (!key) return null;
    const snap = groupListSnapshots.get(key);
    if (!snap) return null;
    if (now() - Number(snap.createdAt || 0) > GROUP_SNAPSHOT_TTL_MS) {
      groupListSnapshots.delete(key);
      return null;
    }
    return snap;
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
      backScreen: null,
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

  async function replyText(target, text, options = {}) {
    return waClient.sendText(target, text, options);
  }

  async function replyImage(target, imagePath, caption, options = {}) {
    if (imagePath && fs.existsSync(imagePath)) {
      try {
        return await waClient.sendImage(target, imagePath, caption, options);
      } catch (err) {
        logger.warn?.('[WhatsApp] Gagal kirim gambar, fallback ke teks:', err?.message || err);
      }
    }
    return waClient.sendText(target, caption, options);
  }

  async function revokeQrisMessage(target, qrisMessageKey) {
    if (!qrisMessageKey || !qrisMessageKey.id) return false;
    if (typeof waClient?.deleteMessage !== 'function') return false;
    try {
      const res = await waClient.deleteMessage(target, qrisMessageKey);
      return Boolean(res?.deleted);
    } catch (err) {
      logger.warn?.('[WhatsApp] Gagal menarik pesan QRIS:', err?.message || err);
      return false;
    }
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

  async function notifyOwnersTransactionSuccess(payload) {
    if (!ownerSet.size) return { sent: 0 };
    const safeBuyer = sanitizeUserText(payload.buyerName || 'Pelanggan', 60) || 'Pelanggan';
    const isTopup = String(payload.category || '').toUpperCase() === 'TOP UP SALDO';
    const qty = Number(payload.quantity || 1);
    const unitPrice = Number(payload.unitPrice || 0);
    const subtotal = Number(payload.subtotal ?? (unitPrice * qty));
    const discount = Math.max(0, Number(payload.discount || 0));
    const fee = Math.max(0, Number(payload.fee || 0));
    const total = Number(payload.total || 0);
    const title = isTopup
      ? `💳 *TOP UP SALDO BERHASIL — ${runtimeBotName()}*`
      : `💰 *TRANSAKSI BERHASIL — ${runtimeBotName()}*`;

    const lines = [
      title,
      '',
      `├─ Pembeli: *${safeBuyer}* (\`${payload.whatsappId}\`)`,
      `├─ ID Trx: \`${payload.trxid || '-'}\``,
      isTopup
        ? `├─ Nominal Top Up: *${formatRupiah(unitPrice || subtotal)}*`
        : `├─ Produk: ${payload.category || '-'} — *${payload.productName || '-'}*${payload.productCode ? ` (\`${payload.productCode}\`)` : ''}`,
      !isTopup ? `├─ Qty & Satuan: *${qty} pcs* × *${formatRupiah(unitPrice)}*` : '',
      !isTopup && discount > 0 ? `├─ Voucher${payload.voucherCode ? ` (\`${payload.voucherCode}\`)` : ''}: *-${formatRupiah(discount)}*` : '',
      fee > 0 ? `├─ Kode Unik: *+${formatRupiah(fee)}*` : '',
      `├─ Total: *${formatRupiah(total)}* · Pay: *${String(payload.payment || '-').toUpperCase()}*`,
      payload.email ? `├─ Email Pembeli: \`${payload.email}\`` : '',
      `└─ Waktu: ${payload.dateText || formatWIB(new Date().toISOString())}`,
    ].filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== ''));

    const text = lines.join('\n');
    let sent = 0;
    for (const ownerPhone of ownerSet) {
      try {
        const safeOwnerTarget = assertPrivateTarget(ownerPhone, ownerPhone);
        await waClient.sendText(safeOwnerTarget, text);
        sent += 1;
      } catch (err) {
        logger.error?.(`[WhatsApp] Gagal mengirim detail transaksi ke DM Owner ${ownerPhone}:`, err?.message || err);
      }
    }
    return { sent };
  }

  async function sendScheduledBackupToOwners(backupFilePath, { delayMs = 1200, maxBytes = 50 * 1024 * 1024 } = {}) {
    if (!isAutoSendBackupEnabled()) return { skipped: true, reason: 'disabled', sent: 0 };
    if (!ownerSet.size) return { skipped: true, reason: 'no_owners', sent: 0 };
    if (typeof waClient?.isConnected === 'function' && !waClient.isConnected()) {
      return { skipped: true, reason: 'disconnected', sent: 0 };
    }
    if (!backupFilePath || !fs.existsSync(backupFilePath)) {
      return { skipped: true, reason: 'file_missing', sent: 0 };
    }

    const stat = fs.statSync(backupFilePath);
    const sizeBytes = Number(stat.size || 0);
    const sizeLabel = sizeBytes >= 1024 * 1024
      ? `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`
      : `${Math.max(1, Math.round(sizeBytes / 1024))} KB`;
    const fileName = path.basename(backupFilePath);
    const timeLabel = formatWIB(new Date(now()).toISOString());
    const owners = Array.from(ownerSet);

    let sent = 0;
    const oversized = sizeBytes > maxBytes;
    const caption = `🗄️ *Backup SQLite Otomatis — ${runtimeBotName()}*\n├─ File: \`${fileName}\`\n├─ Ukuran: *${sizeLabel}*\n└─ Waktu: ${timeLabel}`;
    const oversizedNotice = [
      `🗄️ *Backup SQLite Otomatis Tersimpan (Server Lokal)*`,
      '',
      `├─ File: \`${fileName}\``,
      `├─ Ukuran: *${sizeLabel}* (melebihi batas kirim WA 50 MB)`,
      `└─ Waktu: ${timeLabel}`,
      '',
      `_Unduh file backup melalui Website Admin Panel → Database & Log → Download .sqlite._`,
    ].join('\n');

    for (let i = 0; i < owners.length; i += 1) {
      const ownerPhone = owners[i];
      try {
        const safeOwnerTarget = assertPrivateTarget(ownerPhone, ownerPhone);
        if (oversized || typeof waClient?.sendDocument !== 'function') {
          await waClient.sendText(safeOwnerTarget, oversizedNotice);
        } else {
          await waClient.sendDocument(safeOwnerTarget, backupFilePath, fileName, caption);
        }
        sent += 1;
      } catch (err) {
        logger.warn?.(`[Backup] Gagal kirim backup terjadwal ke DM Owner ${ownerPhone}:`, err?.message || err);
      }
      if (i < owners.length - 1 && delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    return { skipped: false, oversized, sent, totalOwners: owners.length };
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
        message: `⏳ Tunggu *${waitSec} detik* lagi sebelum membuat QRIS baru ya.`,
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
          message: `⏳ Terlalu sering membuat QRIS.\nTunggu *${waitSec} detik* lagi atau bayar pakai *Saldo Dompet*.`,
        };
      }
    }
    return { allowed: true };
  }

  function checkCancelAbuseAllowed(whatsappId) {
    const maxPerHour = Number(qrisRateLimit?.maxCancelsPerHour ?? 6);
    if (maxPerHour <= 0) return { allowed: true };
    const res = cancelAbuseGuard.consume(`cancel:${whatsappId}`, {
      capacity: maxPerHour,
      windowMs: 60 * 60 * 1000,
    });
    if (!res.allowed) {
      const waitMin = Math.max(1, Math.ceil(res.retryAfterMs / 60_000));
      return {
        allowed: false,
        message: `⚠️ Batas pembatalan QRIS per jam tercapai.\nTunggu sekitar *${waitMin} menit* atau selesaikan tagihan aktif terlebih dahulu.`,
      };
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
    const safeTarget = assertPrivateTarget(target, whatsappId);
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
      await replyText(safeTarget, msg);
    }
    if (payload.transactionId) {
      setSession(whatsappId, { mode: 'home', lastTransactionId: Number(payload.transactionId) });
    }
  }

  async function deliverOrAskCredential(target, whatsappId, buyerName, context) {
    const safeTarget = assertPrivateTarget(target, whatsappId);
    const requirement = getCategoryCredentialRequirement(context.category);
    if (requirement === 'none') {
      await sendProductDelivery(safeTarget, whatsappId, context.deliveryPayload);
      await notifyOwnersTransactionSuccess(context.logPayload);
      return true;
    }
    const expiresAt = now() + 30 * 60 * 1000;
    db.setPendingCredential(whatsappId, {
      transactionId: context.transactionId,
      requirement,
      deliveryPayload: context.deliveryPayload,
      logPayload: context.logPayload,
      expiresAt,
    });
    resetSession(whatsappId, { lastTransactionId: context.transactionId });
    await replyText(safeTarget, credentialPrompt(requirement, context.deliveryPayload.productName));
    return false;
  }

  function buildDeliveryContext({ whatsappId, buyerName, trxid, qty, sold, product, stockLines, unitPrice, subtotal, discount = 0, voucherCode = '', fee = 0, total, payment, title }) {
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
        productCode: fullProduct.kode || '',
        productName: fullProduct.nama,
        quantity: qty,
        unitPrice,
        subtotal,
        discount,
        voucherCode: voucherCode || '',
        fee,
        total,
        payment,
        trxid,
        dateText,
      },
    };
  }

  /* ======================== DM SCREENS ======================== */

  async function showHome(target, whatsappId, buyerName, { withBanner = true } = {}) {
    const safeTarget = assertPrivateTarget(target, whatsappId);
    resetSession(whatsappId);
    const owner = isOwner(whatsappId);

    if (owner) {
      const stats = db.getDashboardStats();
      const pubStats = db.getStorePublicStats();
      const openReviews = typeof db.countOpenManualPaymentReviews === 'function'
        ? db.countOpenManualPaymentReviews()
        : 0;
      const caption = formatOwnerHomeCaption({
        botName: runtimeBotName(),
        maintenance: isMaintenanceEnabled(),
        pendingQris: Number(stats.pendingOrdersCount || 0) + Number(stats.pendingTopupsCount || 0),
        stockCount: stats.stockCount,
        todayTransactions: stats.todayTransactions,
        todayOmzet: stats.todayOmzet,
        openReviews,
        activeFlashSales: pubStats.activeFlashSales,
        formatrupiah: formatRupiah,
      });
      await replyText(safeTarget, caption);
      return;
    }

    const userSum = db.getUserSummary(whatsappId);
    const safeName = sanitizeUserText(buyerName || db.getUserByWhatsappId(whatsappId)?.first_name || 'Pelanggan', 60) || 'Pelanggan';

    if (isGroupOnlyShopEnforced(whatsappId)) {
      const caption = formatDmMemberMenuCaption({
        botName: runtimeBotName(),
        userId: whatsappId,
        displayName: safeName,
        saldo: userSum.saldo,
        totalSpend: userSum.totalSpend,
        groupInviteUrl: runtimeGroupInviteUrl(),
        formatrupiah: formatRupiah,
      });
      if (withBanner) {
        await replyImage(safeTarget, runtimeImagePath(), caption);
      } else {
        await replyText(safeTarget, caption);
      }
      return;
    }

    const pubStats = db.getStorePublicStats();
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
      await replyImage(safeTarget, runtimeImagePath(), caption);
    } else {
      await replyText(safeTarget, caption);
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
      backScreen: { type: 'home' },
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
      backScreen: { type: 'categories', page: 0 },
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
      backScreen: { type: 'home' },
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
      backScreen: { type: 'home' },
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
      backScreen: { type: 'home' },
    });
    await replyText(target, formatFlashSaleCaption({
      items: res.items || [],
      page: safePage,
      totalPages: Number(res.totalPages || 1),
      caption: runtimeSetting('BOT_FLASHSALE_CAPTION', ''),
      emptyText: runtimeSetting('BOT_FLASHSALE_EMPTY_TEXT', ''),
      formatrupiah: formatRupiah,
      nowMs: now(),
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
      backScreen: { type: 'home' },
    });
    await replyText(target, formatSearchCaption({
      query: safeQuery,
      items,
      formatrupiah: formatRupiah,
    }));
  }

  async function showProductDetail(target, whatsappId, kode, { flashSaleItemId = null, backScreen = null, sourceGroupJid = '', mentionJid = '' } = {}) {
    const safeTarget = assertPrivateTarget(target, whatsappId);
    const prev = getSession(whatsappId);
    const carriedGroupJid = sourceGroupJid || prev.sourceGroupJid || '';
    const carriedMentionJid = mentionJid || prev.mentionJid || '';
    const resolvedBack = backScreen || (
      ['products', 'ready', 'popular', 'flashsale', 'search'].includes(prev.mode)
        ? { type: prev.mode, category: prev.category, page: prev.page, query: prev.query }
        : { type: 'home' }
    );

    if (flashSaleItemId) {
      const fsItem = db.getActiveFlashSaleItem(Number(flashSaleItemId));
      if (!fsItem) {
        await replyText(safeTarget, `⚠️ ${runtimeSetting('BOT_FLASHSALE_EXPIRED_TEXT', DEFAULT_BOT_SETTINGS.BOT_FLASHSALE_EXPIRED_TEXT)}`);
        return;
      }
      setSession(whatsappId, {
        mode: 'detail',
        kode: fsItem.kode,
        productId: fsItem.product_id,
        flashSaleItemId: Number(fsItem.id),
        sourceGroupJid: carriedGroupJid,
        mentionJid: carriedMentionJid,
        backScreen: resolvedBack,
      });
      await replyText(safeTarget, formatProductDetailCaption({
        item: fsItem,
        isFlashSale: true,
        footerHint: runtimeSetting('BOT_PRODUCT_DETAIL_FOOTER', ''),
        formatrupiah: formatRupiah,
      }));
      return;
    }

    const product = db.getProductByCode(kode, false);
    if (!product) {
      await replyText(safeTarget, formatError('Produk Tidak Ditemukan', `Produk dengan kode \`${sanitizeUserText(kode, 40)}\` tidak ditemukan atau sedang nonaktif.`));
      return;
    }
    const bulkTiers = db.listBulkTiers(product.id);
    const hasAlert = db.hasStockAlert(whatsappId, product.id);
    setSession(whatsappId, {
      mode: 'detail',
      kode: product.kode,
      productId: product.id,
      flashSaleItemId: null,
      sourceGroupJid: carriedGroupJid,
      mentionJid: carriedMentionJid,
      backScreen: resolvedBack,
    });
    await replyText(safeTarget, formatProductDetailCaption({
      item: product,
      bulkTiers,
      hasAlert,
      isFlashSale: false,
      footerHint: runtimeSetting('BOT_PRODUCT_DETAIL_FOOTER', ''),
      formatrupiah: formatRupiah,
    }));
  }

  async function showCheckout(target, whatsappId, { kode, quantity = 1, voucherCode = '', flashSaleItemId = null, autoPay = '', sourceGroupJid = '', mentionJid = '' }) {
    const safeTarget = assertPrivateTarget(target, whatsappId);
    const prev = getSession(whatsappId);
    const carriedGroupJid = sourceGroupJid || prev.checkout?.sourceGroupJid || prev.sourceGroupJid || '';
    const carriedMentionJid = mentionJid || prev.checkout?.mentionJid || prev.mentionJid || '';
    const isFlash = Boolean(flashSaleItemId);
    const item = isFlash
      ? db.getActiveFlashSaleItem(Number(flashSaleItemId))
      : db.getProductByCode(kode, false);

    if (!item) {
      await replyText(safeTarget, formatError(
        isFlash ? 'Flash Sale Berakhir' : 'Produk Tidak Tersedia',
        isFlash
          ? runtimeSetting('BOT_FLASHSALE_EXPIRED_TEXT', DEFAULT_BOT_SETTINGS.BOT_FLASHSALE_EXPIRED_TEXT)
          : 'Produk tidak ditemukan atau sedang nonaktif.'
      ));
      resetSession(whatsappId);
      return null;
    }

    const maxStock = isFlash
      ? Math.min(Number(item.quota_remaining || 0), Number(item.stock || 0))
      : Number(item.stok || 0);

    if (maxStock <= 0) {
      await replyText(safeTarget, formatError('Stok Habis / Sedang Dipesan', `Maaf, stok *${item.nama}* saat ini habis atau sedang di-booking pembeli lain.`));
      await showProductDetail(safeTarget, whatsappId, item.kode, { flashSaleItemId: isFlash ? item.id : null, sourceGroupJid: carriedGroupJid, mentionJid: carriedMentionJid });
      return null;
    }

    let safeQty;
    try {
      safeQty = validateOrderQuantity(quantity);
    } catch {
      await replyText(safeTarget, '⚠️ Jumlah pembelian harus antara *1* sampai *50* pcs.\n_(Kalau maksud kamu isi saldo, ketik `topup` ya.)_');
      return null;
    }

    if (safeQty > maxStock) {
      await replyText(safeTarget, `⚠️ Stok *${item.nama}* saat ini tersedia *${maxStock} pcs*.\nMasukkan jumlah maksimal *${maxStock}*.`);
      return null;
    }

    const pricing = computeCheckoutPricing({
      item,
      quantity: safeQty,
      voucherCode: isFlash ? '' : voucherCode,
      whatsappId,
      isFlashSale: isFlash,
    });
    const userSum = db.getUserSummary(whatsappId);

    const checkoutObj = {
      kode: item.kode,
      nama: item.nama,
      productId: isFlash ? item.product_id : item.id,
      quantity: safeQty,
      voucherCode: pricing.voucherCode,
      flashSaleItemId: isFlash ? Number(item.id) : null,
      sourceGroupJid: carriedGroupJid,
      mentionJid: carriedMentionJid,
      pricing,
    };

    setSession(whatsappId, {
      mode: 'checkout',
      checkout: checkoutObj,
      sourceGroupJid: carriedGroupJid,
      mentionJid: carriedMentionJid,
      backScreen: { type: 'detail', kode: item.kode, flashSaleItemId: isFlash ? Number(item.id) : null },
    });

    if (autoPay) return checkoutObj;

    await replyText(safeTarget, formatCheckoutSummary({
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
    return checkoutObj;
  }

  async function showSaldoConfirmScreen(target, whatsappId, co) {
    const safeTarget = assertPrivateTarget(target, whatsappId);
    const userSum = db.getUserSummary(whatsappId);
    const total = Number(co.pricing?.total || 0);
    if (total > 0 && userSum.saldo < total) {
      const shortage = Math.max(MIN_QRIS_AMOUNT, total - userSum.saldo);
      await replyText(safeTarget, [
        `⚠️ *Saldo Belum Cukup*`,
        '',
        `├─ Total: *${formatRupiah(total)}*`,
        `├─ Saldo Kamu: *${formatRupiah(userSum.saldo)}*`,
        `└─ Kurang: *${formatRupiah(total - userSum.saldo)}*`,
        '',
        `• Balas *1* — bayar via *QRIS*`,
        `• Ketik \`topup ${shortage}\` — isi saldo pas`,
      ].join('\n'));
      return;
    }
    setSession(whatsappId, { mode: 'saldo_confirm', checkout: co });
    await replyText(safeTarget, [
      total === 0 ? `🎟️ *KONFIRMASI KLAIM (Rp0)*` : `💎 *KONFIRMASI BAYAR SALDO*`,
      '',
      `├─ Produk: *${co.nama || co.kode}* ×${co.quantity}`,
      co.voucherCode ? `├─ Voucher: \`${co.voucherCode}\` (-${formatRupiah(co.pricing?.discount || 0)})` : '',
      `├─ Total: *${formatRupiah(total)}*`,
      `└─ Sisa Saldo: *${formatRupiah(Math.max(0, userSum.saldo - total))}*`,
      '',
      runtimeSetting('BOT_SALDO_CONFIRM_TEXT', DEFAULT_BOT_SETTINGS.BOT_SALDO_CONFIRM_TEXT),
      `_(Berlaku 3 menit demi keamanan akunmu)_`,
    ].filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== '')).join('\n'));
  }

  async function showTopupConfirmScreen(target, whatsappId, nominal, { sourceGroupJid = '', mentionJid = '' } = {}) {
    const safeTarget = assertPrivateTarget(target, whatsappId);
    const chosenNominal = Math.round(Number(nominal || 0));
    if (!Number.isSafeInteger(chosenNominal) || chosenNominal < MIN_QRIS_AMOUNT) {
      await replyText(safeTarget, `⚠️ Minimal top up QRIS *${formatRupiah(MIN_QRIS_AMOUNT)}*.\nContoh: \`topup 15000\` atau \`topup 15k\`.`);
      return;
    }
    if (chosenNominal > MAX_TOPUP_AMOUNT) {
      await replyText(safeTarget, `⚠️ Maksimal top up per transaksi *${formatRupiah(MAX_TOPUP_AMOUNT)}*.`);
      return;
    }
    setSession(whatsappId, {
      mode: 'topup_confirm',
      topupNominal: chosenNominal,
      sourceGroupJid: sourceGroupJid || '',
      mentionJid: mentionJid || '',
    });
    await replyText(safeTarget, [
      `💳 *KONFIRMASI TOP UP SALDO*`,
      '',
      `├─ Nominal: *${formatRupiah(chosenNominal)}*`,
      `└─ Metode: *QRIS Otomatis (12 mnt)*`,
      '',
      `Balas *YA* untuk membuat QRIS,`,
      `atau *BATAL* untuk membatalkan.`,
      `_(Konfirmasi berlaku 3 menit)_`,
    ].join('\n'));
  }

  async function showWallet(target, whatsappId, buyerName) {
    const safeTarget = assertPrivateTarget(target, whatsappId);
    const userSum = db.getUserSummary(whatsappId);
    setSession(whatsappId, { mode: 'wallet', backScreen: { type: 'home' } });
    await replyText(safeTarget, formatWalletCaption({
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
    const safeTarget = assertPrivateTarget(target, whatsappId);
    const res = db.listUserTransactions(whatsappId, { page, limit: HISTORY_PER_PAGE, maxItems: 20 });
    setSession(whatsappId, {
      mode: 'history',
      page: res.page,
      totalPages: res.totalPages,
      items: res.items.map((t) => Number(t.id)),
      backScreen: { type: 'home' },
    });
    await replyText(safeTarget, formatHistoryCaption({
      items: res.items,
      page: res.page,
      totalPages: res.totalPages,
      hintText: runtimeSetting('BOT_HISTORY_TEMPLATE', ''),
      formatrupiah: formatRupiah,
      formatWIB,
    }));
  }

  async function showHistoryDetail(target, whatsappId, transactionId, { showStock = false } = {}) {
    const safeTarget = assertPrivateTarget(target, whatsappId);
    const detail = db.getUserTransactionDetail(whatsappId, transactionId);
    if (!detail) {
      await replyText(safeTarget, '⚠️ Transaksi tidak ditemukan.');
      return;
    }
    const prev = getSession(whatsappId);
    setSession(whatsappId, {
      mode: 'history_detail',
      selectedTransactionId: Number(detail.id),
      lastTransactionId: Number(detail.id),
      backScreen: { type: 'history', page: prev.mode === 'history' ? prev.page : 1 },
    });
    await replyText(safeTarget, formatHistoryDetailCaption({
      detail,
      showStock,
      formatrupiah: formatRupiah,
      formatWIB,
    }));
  }

  async function showPriceCalculator(target, kode, qtyRaw, { isGroup = false, quoted = null } = {}) {
    db.cleanupExpiredOrderReservations?.();
    const product = db.getProductByCode(kode, false);
    if (!product) {
      await replyText(target, `⚠️ Produk \`${sanitizeUserText(kode, 40)}\` tidak ditemukan.`, quoted ? { quoted } : {});
      return;
    }
    let qty = 1;
    if (qtyRaw !== undefined && qtyRaw !== null && String(qtyRaw).trim() !== '') {
      try {
        qty = validateOrderQuantity(qtyRaw);
      } catch {
        await replyText(target, '⚠️ Jumlah untuk kalkulator harga harus *1* sampai *50* pcs.', quoted ? { quoted } : {});
        return;
      }
    }
    const tiers = db.listBulkTiers(product.id);
    const calc = resolvePricing({ quantity: qty, normalPrice: Number(product.harga || 0), tiers });
    const unitPrice = Number(calc.unitPrice || product.harga || 0);
    await replyText(target, formatPriceCalculatorCaption({
      item: product,
      quantity: qty,
      normalPrice: Number(product.harga || 0),
      unitPrice,
      total: unitPrice * qty,
      isBulkTier: Boolean(calc.bulkTier),
      stock: Number(product.stok || 0),
      isGroup,
      formatrupiah: formatRupiah,
    }), quoted ? { quoted } : {});
  }

  async function navigateBack(target, whatsappId, buyerName, sess) {
    const back = sess?.backScreen;
    if (!back || back.type === 'home') {
      return showHome(target, whatsappId, buyerName, { withBanner: false });
    }
    if (back.type === 'categories') return showCategories(target, whatsappId, back.page || 0);
    if (back.type === 'products' && back.category) return showCategoryProducts(target, whatsappId, back.category, back.page || 0);
    if (back.type === 'ready') return showReadyStock(target, whatsappId, back.page || 0);
    if (back.type === 'popular') return showPopular(target, whatsappId, back.page || 1);
    if (back.type === 'flashsale') return showFlashSales(target, whatsappId, back.page || 0);
    if (back.type === 'search' && back.query) return showSearch(target, whatsappId, back.query);
    if (back.type === 'detail' && (back.kode || back.flashSaleItemId)) {
      return showProductDetail(target, whatsappId, back.kode || '', { flashSaleItemId: back.flashSaleItemId || null });
    }
    if (back.type === 'history') return showHistory(target, whatsappId, back.page || 1);
    return showHome(target, whatsappId, buyerName, { withBanner: false });
  }

  /* ======================== PAYMENT CREATION & FINALIZATION ======================== */

  async function executeSaldoPayment(target, whatsappId, buyerName, checkout) {
    const safeTarget = assertPrivateTarget(target, whatsappId);
    if (!isDatabaseReady()) {
      await replyText(safeTarget, '🛠️ Sistem sedang pemeliharaan singkat untuk melindungi data. Coba lagi sebentar ya.');
      return;
    }

    const isFlash = Boolean(checkout.flashSaleItemId);
    const item = isFlash
      ? db.getActiveFlashSaleItem(Number(checkout.flashSaleItemId))
      : db.getProductByCode(checkout.kode, false);

    if (!item) {
      resetSession(whatsappId);
      await replyText(safeTarget, formatError('Produk Tidak Tersedia', 'Produk sudah tidak tersedia atau flash sale berakhir.'));
      return;
    }

    const freshPricing = computeCheckoutPricing({
      item,
      quantity: checkout.quantity,
      voucherCode: isFlash ? '' : checkout.voucherCode,
      whatsappId,
      isFlashSale: isFlash,
    });

    const expectedTotal = Number(checkout.pricing?.total);
    if (
      !Number.isSafeInteger(expectedTotal)
      || freshPricing.total !== expectedTotal
      || (checkout.voucherCode && !freshPricing.voucherCode)
    ) {
      await replyText(
        safeTarget,
        `⚠️ *Harga atau promo baru berubah*\nTotal lama *${formatRupiah(expectedTotal || 0)}* → baru *${formatRupiah(freshPricing.total)}*.\nSaldo *tidak dipotong* — cek ringkasan baru ya.`
      );
      await showCheckout(safeTarget, whatsappId, {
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
      await deliverOrAskCredential(safeTarget, whatsappId, buyerName, buildDeliveryContext({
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
        voucherCode: freshPricing.voucherCode || '',
        fee: 0,
        total: freshPricing.total,
        payment: freshPricing.total === 0 ? 'VOUCHER (GRATIS)' : 'SALDO',
        title: freshPricing.total === 0 ? 'Pesanan Berhasil (Voucher)' : 'Pesanan Berhasil (Saldo)',
      }));

      const notifyGroup = resolveNotifyGroup(whatsappId, checkout.sourceGroupJid);
      if (notifyGroup) {
        const mJid = resolveMentionJid(whatsappId, checkout.mentionJid);
        const flashQuotaLeft = isFlash
          ? (db.getActiveFlashSaleItem(Number(checkout.flashSaleItemId))?.quota_remaining ?? null)
          : null;
        await sendGroupTagNotification(
          notifyGroup,
          formatGroupOrderSuccessNotice({
            mentionJid: mJid,
            displayName: buyerName,
            trxid,
            productName: sold.product.nama,
            quantity: checkout.quantity,
            botName: runtimeBotName(),
            flashQuotaLeft,
          }),
          mJid
        );
      }
    } catch (err) {
      if (reservationId) {
        try { db.releaseFlashSaleReservation(reservationId); } catch {}
      }
      const code = String(err?.message || '');
      if (code === 'INSUFFICIENT_BALANCE') {
        await replyText(safeTarget, formatError('Saldo Tidak Cukup', `Saldo belum cukup untuk *${formatRupiah(freshPricing.total)}*. Ketik \`topup\` atau pilih *1 (QRIS)*.`));
        return;
      }
      if (['VOUCHER_INVALID', 'VOUCHER_ALREADY_USED', 'VOUCHER_ALREADY_RESERVED', 'VOUCHER_LIMIT_EXHAUSTED'].includes(code)) {
        await replyText(safeTarget, `⚠️ ${runtimeSetting('BOT_VOUCHER_INVALID_TEXT', DEFAULT_BOT_SETTINGS.BOT_VOUCHER_INVALID_TEXT)}`);
        await showCheckout(safeTarget, whatsappId, { ...checkout, voucherCode: '' });
        return;
      }
      if (code === 'INSUFFICIENT_STOCK' || code === 'FLASH_SALE_SOLD_OUT') {
        await replyText(safeTarget, formatError('Stok Tidak Mencukupi', 'Stok atau kuota promo sudah berkurang. Cek stok terbaru ya.'));
        resetSession(whatsappId);
        return;
      }
      logger.error?.('[WhatsApp] Gagal checkout saldo:', err?.message || err);
      await replyText(safeTarget, BOT_COPY.temporaryError);
    }
  }

  async function startOrderQris(target, whatsappId, buyerName, checkout) {
    const safeTarget = assertPrivateTarget(target, whatsappId);
    if (!isDatabaseReady()) {
      await replyText(safeTarget, '🛠️ Sistem sedang pemeliharaan singkat untuk melindungi data. Coba lagi sebentar ya.');
      return;
    }
    if (typeof waClient?.isConnected === 'function' && !waClient.isConnected()) {
      return;
    }
    const existingPending = getActivePendingPayment(whatsappId);
    if (existingPending) {
      const totalPay = Number(existingPending.data?.payment?.totalAmount || existingPending.data?.total || 0);
      await replyText(
        safeTarget,
        `⏳ *Masih Ada Tagihan QRIS Aktif*\n\n├─ ID: \`${existingPending.data.trxid}\`\n└─ Total: *${formatRupiah(totalPay)}*\n\nKetik \`cek\` untuk cek status atau \`batal\` untuk membatalkan.`
      );
      return;
    }

    const isFlash = Boolean(checkout.flashSaleItemId);
    const item = isFlash
      ? db.getActiveFlashSaleItem(Number(checkout.flashSaleItemId))
      : db.getProductByCode(checkout.kode, false);

    if (!item) {
      resetSession(whatsappId);
      await replyText(safeTarget, formatError('Produk Tidak Tersedia', 'Produk atau promo flash sale sudah tidak tersedia.'));
      return;
    }

    const freshPricing = computeCheckoutPricing({
      item,
      quantity: checkout.quantity,
      voucherCode: isFlash ? '' : checkout.voucherCode,
      whatsappId,
      isFlashSale: isFlash,
    });

    const expectedTotal = Number(checkout.pricing?.total);
    if (
      Number.isSafeInteger(expectedTotal)
      && (freshPricing.total !== expectedTotal || (checkout.voucherCode && !freshPricing.voucherCode))
    ) {
      await replyText(
        safeTarget,
        `⚠️ *Harga atau promo baru berubah*\nTotal lama *${formatRupiah(expectedTotal)}* → baru *${formatRupiah(freshPricing.total)}*.\nCek ulang ringkasan di bawah ya.`
      );
      await showCheckout(safeTarget, whatsappId, {
        kode: checkout.kode,
        quantity: checkout.quantity,
        voucherCode: freshPricing.voucherCode,
        flashSaleItemId: checkout.flashSaleItemId,
      });
      return;
    }

    if (freshPricing.total === 0) {
      await showSaldoConfirmScreen(safeTarget, whatsappId, { ...checkout, pricing: freshPricing });
      return;
    }

    if (freshPricing.total < MIN_QRIS_AMOUNT) {
      await replyText(safeTarget, formatError(
        'Nominal QRIS Terlalu Kecil',
        `Minimal pembayaran QRIS *${formatRupiah(MIN_QRIS_AMOUNT)}*. Tambah jumlah atau pakai *Saldo*.`
      ));
      return;
    }

    const qrisAllowed = checkQrisCreationAllowed(whatsappId);
    if (!qrisAllowed.allowed) {
      await replyText(safeTarget, qrisAllowed.message);
      return;
    }

    const trxid = generateTrxId('ORD');
    const expiresIn = Number(settings.Shomerch?.QrExpiresIn || DEFAULT_QR_EXPIRES_SEC);
    const nowMs = now();
    const deadline = nowMs + expiresIn * 1000;
    const reserveTtlMs = (expiresIn + 180) * 1000;

    let flashReservationId = null;
    let stockReserved = false;
    let voucherReserved = false;
    let remoteCreated = false;
    let pendingSaved = false;
    let qrPath = '';

    try {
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
      remoteCreated = true;

      const totalAmount = Number(remoteTx?.total_amount || freshPricing.total);
      const fee = Math.max(0, totalAmount - freshPricing.total);
      qrPath = path.join(qrDir, `${whatsappId}-ORD-${trxid}.png`);
      await renderShomerchQr(remoteTx, qrPath, { totalAmount, refId: trxid });

      const notifyGroup = resolveNotifyGroup(whatsappId, checkout.sourceGroupJid);
      const mentionJid = resolveMentionJid(whatsappId, checkout.mentionJid);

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
        sourceGroupJid: notifyGroup || null,
        mentionJid: mentionJid || null,
        qrPath,
        qrisMessageKey: null,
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
      pendingSaved = true;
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

      const sent = await waClient.sendImage(safeTarget, qrPath, caption);
      if (sent?.key?.id) {
        pendingPayload.qrisMessageKey = {
          remoteJid: sent.key.remoteJid || safeTarget,
          fromMe: sent.key.fromMe !== false,
          id: String(sent.key.id),
          ...(sent.key.participant ? { participant: String(sent.key.participant) } : {}),
        };
        db.setPendingFlow('order', whatsappId, pendingPayload);
      }

      if (notifyGroup) {
        await sendGroupTagNotification(
          notifyGroup,
          formatGroupQrisSentNotice({
            mentionJid,
            displayName: pendingPayload.buyerName,
            productName: item.nama,
            expiresMinutes: Math.max(1, Math.round(expiresIn / 60)),
            isTopup: false,
          }),
          mentionJid
        );
      }
    } catch (err) {
      // Rollback PENUH bila ada kegagalan (termasuk jika kirim gambar QRIS gagal!)
      if (remoteCreated) {
        await cancelShomerchSilent(trxid);
      }
      if (pendingSaved) {
        try { db.deletePendingFlow('order', whatsappId); } catch {}
      }
      if (qrPath) safeUnlink(qrPath);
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
        await replyText(safeTarget, formatError('Stok Baru Saja Habis', `Maaf, stok *${item.nama}* baru dipesan pembeli lain. Coba kurangi qty atau cek nanti.`));
        resetSession(whatsappId);
        return;
      }
      if (['VOUCHER_NOT_FOUND', 'VOUCHER_PRODUCT_MISMATCH', 'VOUCHER_ALREADY_USED', 'VOUCHER_ALREADY_RESERVED', 'VOUCHER_LIMIT_EXHAUSTED'].includes(code)) {
        await replyText(safeTarget, `⚠️ ${runtimeSetting('BOT_VOUCHER_INVALID_TEXT', DEFAULT_BOT_SETTINGS.BOT_VOUCHER_INVALID_TEXT)}`);
        await showCheckout(safeTarget, whatsappId, { ...checkout, voucherCode: '' });
        return;
      }

      const mapped = formatShomerchUserError(err);
      if (mapped.notifyOwner) {
        await notifyOwnersPaymentAlert(err?.code || 'SHOMERCH_ERROR', mapped.ownerDetail || err?.message);
      }
      await replyText(safeTarget, mapped.text).catch(() => {});
    }
  }

  async function startTopupQris(target, whatsappId, buyerName, nominal, { sourceGroupJid = '', mentionJid = '' } = {}) {
    const safeTarget = assertPrivateTarget(target, whatsappId);
    if (!isDatabaseReady()) {
      await replyText(safeTarget, '🛠️ Sistem sedang pemeliharaan singkat untuk melindungi data. Coba lagi sebentar ya.');
      return;
    }
    if (typeof waClient?.isConnected === 'function' && !waClient.isConnected()) {
      return;
    }
    const existingPending = getActivePendingPayment(whatsappId);
    if (existingPending) {
      const totalPay = Number(existingPending.data?.payment?.totalAmount || existingPending.data?.total || 0);
      await replyText(
        safeTarget,
        `⏳ *Masih Ada Tagihan QRIS Aktif*\n\n├─ ID: \`${existingPending.data.trxid}\`\n└─ Total: *${formatRupiah(totalPay)}*\n\nKetik \`cek\` untuk cek status atau \`batal\` untuk membatalkan.`
      );
      return;
    }

    const amount = Math.round(Number(nominal || 0));
    if (!Number.isSafeInteger(amount) || amount < MIN_QRIS_AMOUNT || amount > MAX_TOPUP_AMOUNT) {
      await replyText(safeTarget, `⚠️ Nominal top up harus antara *${formatRupiah(MIN_QRIS_AMOUNT)}* sampai *${formatRupiah(MAX_TOPUP_AMOUNT)}*.`);
      return;
    }

    const qrisAllowed = checkQrisCreationAllowed(whatsappId);
    if (!qrisAllowed.allowed) {
      await replyText(safeTarget, qrisAllowed.message);
      return;
    }

    const trxid = generateTrxId('TOP');
    const expiresIn = Number(settings.Shomerch?.QrExpiresIn || DEFAULT_QR_EXPIRES_SEC);
    const nowMs = now();
    const deadline = nowMs + expiresIn * 1000;

    let remoteCreated = false;
    let pendingSaved = false;
    let qrPath = '';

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
      remoteCreated = true;

      const totalAmount = Number(remoteTx?.total_amount || amount);
      const fee = Math.max(0, totalAmount - amount);
      qrPath = path.join(qrDir, `${whatsappId}-TOP-${trxid}.png`);
      await renderShomerchQr(remoteTx, qrPath, { totalAmount, refId: trxid });

      const cleanSourceGroup = sourceGroupJid && isGroupJid(sourceGroupJid) ? sourceGroupJid : '';
      const resolvedMention = resolveMentionJid(whatsappId, mentionJid);

      const pendingPayload = {
        trxid,
        nominal: amount,
        total: totalAmount,
        fee,
        buyerName: sanitizeUserText(buyerName || 'Pelanggan', 60) || 'Pelanggan',
        sourceGroupJid: cleanSourceGroup || null,
        mentionJid: resolvedMention || null,
        qrPath,
        qrisMessageKey: null,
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
      pendingSaved = true;
      resetSession(whatsappId);

      const caption = formatQrisInvoiceCaption({
        title: 'TAGIHAN QRIS TOP UP',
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

      const sent = await waClient.sendImage(safeTarget, qrPath, caption);
      if (sent?.key?.id) {
        pendingPayload.qrisMessageKey = {
          remoteJid: sent.key.remoteJid || safeTarget,
          fromMe: sent.key.fromMe !== false,
          id: String(sent.key.id),
          ...(sent.key.participant ? { participant: String(sent.key.participant) } : {}),
        };
        db.setPendingFlow('topup', whatsappId, pendingPayload);
      }

      if (cleanSourceGroup) {
        await sendGroupTagNotification(
          cleanSourceGroup,
          formatGroupQrisSentNotice({
            mentionJid: resolvedMention,
            displayName: pendingPayload.buyerName,
            productName: 'Top Up Saldo',
            expiresMinutes: Math.max(1, Math.round(expiresIn / 60)),
            isTopup: true,
          }),
          resolvedMention
        );
      }
    } catch (err) {
      if (remoteCreated) await cancelShomerchSilent(trxid);
      if (pendingSaved) {
        try { db.deletePendingFlow('topup', whatsappId); } catch {}
      }
      if (qrPath) safeUnlink(qrPath);

      const mapped = formatShomerchUserError(err);
      if (mapped.notifyOwner) {
        await notifyOwnersPaymentAlert(err?.code || 'SHOMERCH_ERROR', mapped.ownerDetail || err?.message);
      }
      await replyText(safeTarget, mapped.text).catch(() => {});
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
      await revokeQrisMessage(whatsappId, data.qrisMessageKey);
      const dateText = formatWIB(new Date().toISOString());
      const topupFee = Math.max(0, Number(payment.fee || data.fee || 0));
      const msg = [
        `✅ *TOP UP SALDO BERHASIL*`,
        '',
        `├─ ID: \`${data.trxid}\``,
        `├─ Nominal: *${formatRupiah(data.nominal)}*`,
        topupFee > 0 ? `├─ Kode Unik: *+${formatRupiah(topupFee)}*` : '',
        `├─ Total: *${formatRupiah(payment.totalAmount || data.total || 0)}*`,
        `└─ Saldo Baru: *${formatRupiah(credited.saldo)}*`,
        '',
        `🛍️ _Ketik \`produk\` untuk belanja, atau \`menu\`._`,
      ].filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== '')).join('\n');

      await replyText(whatsappId, msg).catch(() => {});
      await notifyOwnersTransactionSuccess({
        whatsappId,
        buyerName,
        category: 'TOP UP SALDO',
        productName: 'Saldo Dompet',
        quantity: 1,
        unitPrice: Number(data.nominal || 0),
        subtotal: Number(data.nominal || 0),
        fee: topupFee,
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
      await revokeQrisMessage(whatsappId, data.qrisMessageKey);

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
        voucherCode: voucherCode || '',
        fee: Number(payment.fee || 0),
        total: Number(payment.totalAmount || 0),
        payment: 'QRIS',
        title: 'Pesanan Berhasil',
      }));

      const notifyGroup = resolveNotifyGroup(whatsappId, data.sourceGroupJid);
      if (notifyGroup) {
        const mJid = resolveMentionJid(whatsappId, data.mentionJid);
        const flashQuotaLeft = data.flash_sale_item_id
          ? (db.getActiveFlashSaleItem(Number(data.flash_sale_item_id))?.quota_remaining ?? null)
          : null;
        await sendGroupTagNotification(
          notifyGroup,
          formatGroupOrderSuccessNotice({
            mentionJid: mJid,
            displayName: buyerName,
            trxid: data.trxid,
            productName: sold.product.nama,
            quantity: Number(data.jumlah || 1),
            botName: runtimeBotName(),
            flashQuotaLeft,
          }),
          mJid
        );
      }
      return sold;
    } catch (err) {
      const code = String(err?.message || '');
      const reviewableErrors = [
        'INSUFFICIENT_STOCK',
        'PRODUCT_NOT_FOUND',
        'FLASH_SALE_RESERVATION_NOT_FOUND',
        'FLASH_SALE_RESERVATION_EXPIRED',
        'VOUCHER_INVALID',
        'VOUCHER_ALREADY_USED',
        'VOUCHER_LIMIT_EXHAUSTED',
      ];
      if (!reviewableErrors.includes(code)) throw err;

      // Kebijakan TANPA auto-refund: catat aman di manual_payment_reviews + klaim mutasi_used + alert Owner!
      const paidAmount = Number(payment.totalAmount || payment.orderAmount || 0);
      const review = db.recordManualPaymentReviewTx({
        flowType: 'order',
        whatsappId,
        trxid: data.trxid,
        providerRef,
        amount: paidAmount,
        reason: 'paid_fulfill_failed',
        data: { ...data, closedReason: code },
      });
      safeUnlink(data.qrPath);
      await revokeQrisMessage(whatsappId, data.qrisMessageKey);

      await replyText(whatsappId, [
        `⏳ *PEMBAYARAN DITERIMA — PROSES ADMIN*`,
        '',
        `Pembayaran QRIS kamu untuk *${data.nama || data.kode}* sudah tercatat masuk, namun stok/produk sedang perlu pengecekan manual.`,
        '',
        `├─ ID: \`${data.trxid}\``,
        `└─ Nominal: *${formatRupiah(paidAmount)}*`,
        '',
        `✅ _Dana kamu aman tercatat & Admin sudah diberi notifikasi. Jangan transfer ulang ya._`,
      ].join('\n')).catch(() => {});

      await notifyOwnersPaymentAlert(
        `MANUAL_REVIEW_${data.trxid}`,
        `QRIS PAID tetapi gagal fulfill (${code}). TIDAK ada auto-refund.\nWA: ${whatsappId} | Nominal: ${formatRupiah(paidAmount)} | Produk: ${data.kode} ×${data.jumlah}.\nKetik /review untuk cek antrean.`,
        { bypassCooldown: true }
      );
      return { manualReview: true, ...review };
    }
  }

  /**
   * Penanganan Late Payment (user bayar dari screenshot QRIS lama setelah batal/expired):
   * TIDAK mengirim produk & TIDAK auto-refund -> catat di manual_payment_reviews + alert Owner!
   */
  async function handleLatePayment(closedFlow, { providerRef, amount, source = 'webhook' } = {}) {
    const trxid = String(closedFlow?.trxid || closedFlow?.data?.trxid || '').trim();
    const whatsappId = String(closedFlow?.whatsappId || '').trim();
    const flowType = String(closedFlow?.flowType || 'order');
    const paidAmount = Number(amount || closedFlow?.expectedAmount || 0);
    const reason = closedFlow?.reason === 'expired' ? 'late_payment_expired' : 'late_payment_canceled';

    const review = db.recordManualPaymentReviewTx({
      flowType,
      whatsappId,
      trxid,
      providerRef,
      amount: paidAmount,
      reason,
      data: { ...(closedFlow?.data || {}), closedReason: closedFlow?.reason || 'canceled' },
    });

    await replyText(whatsappId, [
      `⚠️ *PEMBAYARAN TERLAMBAT TERDETEKSI*`,
      '',
      `Dana masuk terdeteksi pada tagihan QRIS yang sudah *${closedFlow?.reason === 'expired' ? 'kedaluwarsa' : 'dibatalkan'}*.`,
      '',
      `├─ ID: \`${trxid}\``,
      `└─ Nominal: *${formatRupiah(paidAmount)}*`,
      '',
      `🛡️ _Produk tidak dikirim otomatis. Dana kamu sudah dicatat & diteruskan ke Admin untuk pengecekan manual. Jangan transfer ulang ya._`,
    ].join('\n')).catch(() => {});

    await notifyOwnersPaymentAlert(
      `LATE_PAY_${trxid}`,
      `Late payment terdeteksi (${source}, status awal: ${closedFlow?.reason}). TIDAK kirim produk & TIDAK auto-refund.\nWA: ${whatsappId} | Nominal: ${formatRupiah(paidAmount)} | ID: ${trxid}.\nKetik /review untuk tinjau manual.`,
      { bypassCooldown: true }
    );

    return { manualReview: true, ...review };
  }

  async function expireVerifiedPayment(flow, meta = {}) {
    const { flowType, whatsappId, data } = flow;
    const reason = String(meta?.reason || 'expired').toLowerCase();

    // 1. Tarik gambar QRIS dari chat WhatsApp agar tidak bisa di-scan ulang!
    await revokeQrisMessage(whatsappId, data.qrisMessageKey);

    // 2. Arsipkan ke closed_payment_flows (24 jam) untuk deteksi late payment jika user sempat screenshot!
    try {
      db.archiveClosedPaymentFlow?.({ flowType, whatsappId, data, reason, ttlHours: 24 });
    } catch {}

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

    if (reason === 'canceled' && meta?.source === 'user') {
      const postCooldown = Number(qrisRateLimit?.postCancelCooldownMs ?? 20_000);
      if (postCooldown > 0) {
        cancelCooldownUntil.set(String(whatsappId), now() + postCooldown);
      }
    }
    const notice = reason === 'canceled'
      ? `❌ *Tagihan QRIS Dibatalkan*\nID \`${data.trxid || '-'}\` telah dibatalkan & gambar QRIS ditarik.\nKetik \`menu\` untuk membuat pesanan baru.`
      : reason === 'failed'
        ? `⚠️ *Pembayaran QRIS Gagal*\nID \`${data.trxid || '-'}\` gagal diproses.\nJika saldo terpotong, hubungi Admin dengan ID tersebut.`
        : `⏰ *QRIS Kedaluwarsa*\n${runtimeSetting('BOT_QRIS_EXPIRED_TEXT', DEFAULT_BOT_SETTINGS.BOT_QRIS_EXPIRED_TEXT)}\nJika sudah terlanjur transfer, jangan transfer ulang & hubungi Admin dengan ID \`${data.trxid || '-'}\`.`;
    await replyText(whatsappId, notice).catch(() => {});
  }

  /* ======================== OWNER COMMANDS ======================== */

  async function executeOwnerPrivateCommand({ target, whatsappId, text }) {
    const safeTarget = assertPrivateTarget(target, whatsappId);
    const lower = text.trim().toLowerCase();
    const [cmdRaw, ...restParts] = text.trim().split(/\s+/);
    const cmd = cmdRaw.toLowerCase();
    const argText = restParts.join(' ').trim();

    if (cmd === '/bc' || cmd === '/broadcast') {
      await replyText(safeTarget, 'ℹ️ Fitur broadcast dinonaktifkan pada bot WhatsApp ini agar nomor tetap aman dari blokir.');
      return true;
    }

    if (MOVED_ADMIN_COMMANDS.has(cmd)) {
      const webUrl = runtimeSetting('ADMIN_WEB_URL', settings.AdminWebUrl || 'http://localhost:3000');
      await replyText(
        safeTarget,
        `🌐 *Panel Admin Web*\nKelola produk, stok, kategori, user, voucher & flash sale lewat:\n${webUrl}\n\nPerintah Owner: \`/admin\`, \`/status\`, \`/rekap\`, \`/backup\`, \`/maintenance\`, \`/review\`, \`/resolve\`, \`/getid\`.`
      );
      return true;
    }

    if (cmd === '/admin') {
      const webUrl = runtimeSetting('ADMIN_WEB_URL', settings.AdminWebUrl || 'http://localhost:3000');
      await replyText(safeTarget, [
        `👑 *PANEL OWNER — ${runtimeBotName()}*`,
        '',
        `🌐 *Admin Web:*`,
        webUrl,
        '',
        `🛠️ *Perintah DM Owner:*`,
        `• \`/status\` — Status toko & SHOMERCH`,
        `• \`/rekap [YYYY-MM]\` — Rekap omzet`,
        `• \`/backup\` — Kirim backup SQLite`,
        `• \`/maintenance on|off\` — Pemeliharaan`,
        `• \`/review\` — Antrean tinjauan manual`,
        `• \`/resolve <TRXID>\` — Tutup review`,
        '',
        `👥 *Perintah Grup Owner:*`,
        `• \`/enablegroup\` · \`/disablegroup\``,
        `• \`/groupstatus\` · \`/pushstok\` · \`/getid\``,
      ].join('\n'));
      return true;
    }

    if (cmd === '/status') {
      const stats = db.getDashboardStats();
      const waStatus = waClient.getStatus ? waClient.getStatus() : { connected: true };
      const maintenance = isMaintenanceEnabled();
      const openReviews = typeof db.countOpenManualPaymentReviews === 'function'
        ? db.countOpenManualPaymentReviews()
        : 0;
      const allowedGroups = typeof db.listAllowedGroups === 'function' ? db.listAllowedGroups().length : 0;
      await replyText(safeTarget, [
        `📊 *STATUS SISTEM — ${runtimeBotName()}*`,
        '',
        `├─ WhatsApp: *${waStatus.connected ? 'Terhubung' : 'Terputus'}*`,
        `├─ Database: *${isDatabaseReady() ? 'Sehat' : 'Maintenance'}*`,
        `├─ Maintenance: *${maintenance ? 'AKTIF' : 'Nonaktif'}*`,
        `├─ SHOMERCH: *${shomerchClient.isConfigured() ? 'Aktif' : 'Belum Diset'}* (${shomerchClient.hasWebhookSecret() ? 'Webhook' : 'Polling'})`,
        `├─ Mode Grup: *${runtimeGroupMode()}* (${allowedGroups} aktif)`,
        `├─ Produk Aktif: *${stats.activeProductCount}/${stats.productCount}*`,
        `├─ Stok Ready: *${formatNumber(stats.stockCount)} pcs*`,
        `├─ Member: *${formatNumber(stats.userCount)}* (${formatNumber(stats.verifiedUserCount || 0)} terverifikasi)`,
        `├─ Pending QRIS: *${Number(stats.pendingOrdersCount || 0) + Number(stats.pendingTopupsCount || 0)}*`,
        `├─ Review Manual: *${openReviews}*`,
        `├─ Hari Ini: *${stats.todayTransactions} trx* (${formatRupiah(stats.todayOmzet)})`,
        `└─ Bulan Ini: *${stats.monthTransactions} trx* (${formatRupiah(stats.monthOmzet)})`,
      ].join('\n'));
      return true;
    }

    if (cmd === '/backup') {
      await replyText(safeTarget, '⏳ Membuat backup SQLite...');
      try {
        const backupFile = await db.backupDatabase();
        await waClient.sendDocument(safeTarget, backupFile, path.basename(backupFile), `🗄️ Backup SQLite (${formatWIB(new Date().toISOString())})`);
      } catch (err) {
        await replyText(safeTarget, `⚠️ Backup gagal: ${err?.message || err}`);
      }
      return true;
    }

    if (cmd === '/rekap') {
      const targetMonth = /^\d{4}-\d{2}$/.test(argText)
        ? argText
        : dayjs().tz('Asia/Jakarta').format('YYYY-MM');
      const res = db.listTransactions({ month: targetMonth, paginated: true, limit: 1 });
      const sum = res.summary || {};
      await replyText(safeTarget, [
        `📈 *REKAP TRANSAKSI (${targetMonth})*`,
        '',
        `├─ Total Trx: *${formatNumber(sum.count || 0)}*`,
        `├─ Total Omzet: *${formatRupiah(sum.totalOmzet || 0)}*`,
        `├─ Via QRIS: *${formatRupiah(sum.qrisOmzet || 0)}*`,
        `└─ Via Saldo: *${formatRupiah(sum.saldoOmzet || 0)}*`,
      ].join('\n'));
      return true;
    }

    if (cmd === '/maintenance') {
      if (lower.includes('on')) {
        db.setSetting('MAINTENANCE_MODE', 'true');
        await replyText(safeTarget, '🛡️ Mode Maintenance *DIAKTIFKAN*. Pembeli tidak bisa bertransaksi, Owner tetap bisa tes bot.');
      } else if (lower.includes('off')) {
        db.setSetting('MAINTENANCE_MODE', 'false');
        await replyText(safeTarget, '✅ Mode Maintenance *DINONAKTIFKAN*. Toko kembali dibuka untuk semua pembeli.');
      } else {
        await replyText(safeTarget, `Status Maintenance: *${isMaintenanceEnabled() ? 'AKTIF' : 'Nonaktif'}*.\nGunakan \`/maintenance on\` atau \`/maintenance off\`.`);
      }
      return true;
    }

    if (cmd === '/review') {
      const reviews = typeof db.listManualPaymentReviews === 'function'
        ? db.listManualPaymentReviews({ status: 'open', limit: 20 })
        : [];
      await replyText(safeTarget, formatManualReviewList(reviews, { formatrupiah: formatRupiah, formatWIB }));
      return true;
    }

    if (cmd === '/resolve') {
      if (!argText) {
        await replyText(safeTarget, 'ℹ️ Format: `/resolve <TRXID>`\nKetik `/review` untuk melihat daftar ID transaksi.');
        return true;
      }
      const res = typeof db.resolveManualPaymentReview === 'function'
        ? db.resolveManualPaymentReview(argText, whatsappId)
        : null;
      if (!res) {
        await replyText(safeTarget, `⚠️ Tinjauan manual untuk \`${sanitizeUserText(argText, 40)}\` tidak ditemukan.`);
        return true;
      }
      if (res.alreadyResolved) {
        await replyText(safeTarget, `ℹ️ Tinjauan \`${res.trxid}\` sudah ditandai selesai sebelumnya.`);
        return true;
      }
      await replyText(safeTarget, `✅ Tinjauan manual \`${res.trxid}\` (*${formatRupiah(res.amount)}*) ditandai *SELESAI*.`);
      return true;
    }

    return false;
  }

  /* ======================== GROUP ROUTER ======================== */

  async function postGroupStockBoard(groupJid, quoted = null) {
    db.cleanupExpiredOrderReservations?.();
    const rawItems = db.listReadyStockSummary();
    const grouped = new Map();
    for (const item of rawItems) {
      const cat = String(item.category || 'Lainnya').toUpperCase();
      if (!grouped.has(cat)) grouped.set(cat, []);
      grouped.get(cat).push(item);
    }
    const items = [];
    for (const list of grouped.values()) items.push(...list);

    const bulkMap = new Map();
    for (const item of items) {
      try {
        const tiers = db.listBulkTiers(item.id);
        if (tiers?.length) bulkMap.set(item.id, tiers);
      } catch {}
    }
    const text = formatGroupStockBoard({
      botName: runtimeBotName(),
      items,
      bulkMap,
      formatrupiah: formatRupiah,
      updatedText: formatWIB(new Date().toISOString()),
    });
    const sent = await replyText(groupJid, text, quoted ? { quoted } : {});
    if (items.length) {
      saveGroupSnapshot(sent, {
        type: 'products',
        items: items.map((p) => p.kode),
      });
    }
    return sent;
  }

  async function redirectGroupActionToDm(msg, actionLabel, dmTaskFn, prefillText = '') {
    const { chatJid, senderDmJid, whatsappId, pushName, botPhone, raw } = msg;
    const dmTarget = assertPrivateTarget(senderDmJid || whatsappId, whatsappId);
    const displayName = sanitizeUserText(pushName || db.getUserByWhatsappId(whatsappId)?.first_name || 'Kak', 40) || 'Kak';

    try {
      await dmTaskFn(dmTarget);
      await replyText(
        chatJid,
        formatGroupRedirectNotice({ displayName, actionLabel, dmFailed: false }),
        raw ? { quoted: raw } : {}
      );
    } catch (err) {
      logger.warn?.('[WhatsApp] Gagal alihkan aksi grup ke DM:', err?.message || err);
      const phone = getBotPhoneForLink(botPhone);
      const dmLink = phone
        ? `https://wa.me/${phone}${prefillText ? `?text=${encodeURIComponent(prefillText)}` : ''}`
        : '';
      await replyText(
        chatJid,
        formatGroupRedirectNotice({ displayName, actionLabel, dmFailed: true, dmLink }),
        raw ? { quoted: raw } : {}
      );
    }
  }

  async function handleGroupMessage(msg) {
    const {
      chatJid,
      senderDmJid,
      senderGroupMentionJid,
      whatsappId,
      pushName,
      text,
      lid,
      quotedMessageId,
      isReplyToBot,
      isMentioningBot,
      raw,
    } = msg;
    const owner = isOwner(whatsappId);
    const activeGroupMode = runtimeGroupMode();
    const cleanText = String(text || '').trim();
    if (!cleanText || cleanText.length > 2000) return;
    const lower = cleanText.toLowerCase();
    const [firstTokenRaw] = cleanText.split(/\s+/);
    const firstToken = firstTokenRaw.toLowerCase();

    // 1. Perintah Owner khusus grup (selalu diproses walau grup belum di-enable)
    if (owner) {
      if (firstToken === '/getid' || firstToken === '.getid') {
        const lines = [
          `🪪 *INFO ID WHATSAPP*`,
          `├─ Pengirim: \`${whatsappId}\``,
          `├─ Grup JID: \`${chatJid}\``,
          `└─ Status Grup Utama: *${db.isGroupAllowed?.(chatJid) ? 'AKTIF' : 'Nonaktif'}*`,
          '',
          `_Ketik \`/enablegroup\` di grup ini untuk mengaktifkannya sebagai Grup Utama Toko._`,
        ];
        await replyText(chatJid, lines.join('\n'), raw ? { quoted: raw } : {});
        return;
      }

      if (firstToken === '/enablegroup') {
        db.allowGroup?.(chatJid);
        await waClient.refreshGroupMembers?.(chatJid, { force: true, bypassForbiddenBackoff: true }).catch(() => {});
        const grpStats = waClient.getGroupMemberStats?.(chatJid);
        const syncedNote = grpStats?.participantCount
          ? `\n👥 *${grpStats.participantCount} member* berhasil disinkronkan.`
          : '';
        await replyText(
          chatJid,
          `✅ *Bot Belanja Diaktifkan di Grup Ini!*${syncedNote}\nMember kini bisa memanggil \`.menu\`, \`.stok\`, \`.harga\`, \`.flashsale\`, \`.ingatkan\`, & \`.beli\` (pembayaran & pengiriman akun tetap aman via CP/DM).`,
          raw ? { quoted: raw } : {}
        );
        return;
      }

      if (firstToken === '/disablegroup') {
        db.disallowGroup?.(chatJid);
        await replyText(chatJid, '🛑 Bot belanja *dinonaktifkan* di grup ini. Gunakan `/enablegroup` kapan saja untuk mengaktifkan kembali.', raw ? { quoted: raw } : {});
        return;
      }

      if (firstToken === '/syncgrup' || firstToken === '.syncgrup') {
        await waClient.refreshGroupMembers?.(chatJid, { force: true, bypassForbiddenBackoff: true }).catch(() => {});
        const grpStats = waClient.getGroupMemberStats?.(chatJid) || { participantCount: 0, tokenCount: 0 };
        await replyText(
          chatJid,
          `🔄 *Sinkronisasi Peserta Grup Selesai*\n├─ Peserta Grup: *${grpStats.participantCount} member*\n├─ Token ID/LID: *${grpStats.tokenCount}*\n└─ JID: \`${chatJid}\``,
          raw ? { quoted: raw } : {}
        );
        return;
      }

      if (firstToken === '/groupstatus') {
        const active = activeGroupMode === 'all' || (activeGroupMode === 'allowlist' && Boolean(db.isGroupAllowed?.(chatJid)));
        const grpStats = waClient.getGroupMemberStats?.(chatJid);
        const persistedCount = typeof db.countPersistedGroupMembers === 'function' ? db.countPersistedGroupMembers(chatJid) : 0;
        const memberCountText = grpStats?.participantCount
          ? `${grpStats.participantCount} member`
          : (persistedCount > 0 ? `${persistedCount} token tersimpan` : 'belum disinkronkan (ketik /syncgrup)');
        await replyText(
          chatJid,
          [
            `👥 *STATUS GRUP*`,
            `├─ Mode Global: *${activeGroupMode}*`,
            `├─ Status Grup Ini: *${active ? 'AKTIF' : 'Nonaktif'}*`,
            `├─ Peserta Terdata: *${memberCountText}*`,
            `├─ Wajib Member Grup: *${isGroupMemberRequired() ? 'YA' : 'Tidak'}*`,
            `├─ Wajib Verifikasi DM: *${isVerificationRequired() ? 'YA' : 'Tidak'}*`,
            `└─ JID: \`${chatJid}\``,
          ].join('\n'),
          raw ? { quoted: raw } : {}
        );
        return;
      }

      if (firstToken === '/pushstok') {
        await postGroupStockBoard(chatJid, raw);
        return;
      }

      // ANTI-ACCIDENTAL OWNER LEAK GUARD:
      // Jika Owner salah ketik /backup, /rekap, /admin, /status, /review di grup -> kirim ke DM Owner, JANGAN ke grup!
      if (SENSITIVE_OWNER_COMMANDS.has(firstToken)) {
        const dmTarget = assertPrivateTarget(senderDmJid || whatsappId, whatsappId);
        try {
          await executeOwnerPrivateCommand({ target: dmTarget, whatsappId, text: cleanText });
          await replyText(
            chatJid,
            '🔐 *Demi keamanan*, hasil perintah Owner dikirim ke chat pribadimu (DM) ya.',
            raw ? { quoted: raw } : {}
          );
        } catch {
          await replyText(
            chatJid,
            '🔐 Perintah sensitif Owner hanya dapat dijalankan melalui chat pribadi (DM) bot.',
            raw ? { quoted: raw } : {}
          );
        }
        return;
      }
    } else if (
      ['/getid', '/enablegroup', '/disablegroup', '/groupstatus', '/syncgrup', '/pushstok'].includes(firstToken)
      || SENSITIVE_OWNER_COMMANDS.has(firstToken)
    ) {
      // Non-owner mencoba perintah owner di grup -> silent ignore!
      return;
    }

    // 2. Cek izin grup (mode allowlist / all / off)
    if (activeGroupMode === 'off') return;
    if (activeGroupMode === 'allowlist' && !db.isGroupAllowed?.(chatJid)) return;

    // 3. Explicit Trigger Guard di grup (anti-spam obrolan biasa!)
    const hasPrefix = /^[.!/]/.test(cleanText);
    const snapshot = isReplyToBot && quotedMessageId ? getGroupSnapshot(quotedMessageId) : null;
    if (!hasPrefix && !isMentioningBot && !isReplyToBot) {
      return;
    }

    // 4. Anti-flood grup & per-user cooldown di grup
    const groupAllowed = groupFloodGuard.consume(chatJid, {
      capacity: Number(groupRateLimit?.groupCapacity ?? 10),
      windowMs: Number(groupRateLimit?.groupWindowMs ?? 30_000),
    });
    if (!groupAllowed.allowed) return;

    const userGroupAllowed = groupUserGuard.consume(`${chatJid}:${whatsappId}`, {
      capacity: Number(groupRateLimit?.userCapacity ?? 3),
      windowMs: Number(groupRateLimit?.userWindowMs ?? 9_000),
    });
    if (!userGroupAllowed.allowed) return;

    // Pastikan user tercatat (dengan JID DM pribadinya, bukan JID grup!)
    const dmJidForDb = senderDmJid && !isGroupJid(senderDmJid) ? senderDmJid : null;
    db.ensureUser(whatsappId, {
      first_name: sanitizeUserText(pushName || '', 80) || null,
      ...(dmJidForDb ? { jid: dmJidForDb } : {}),
      lid: lid || null,
    });

    if (!owner && isMaintenanceEnabled()) {
      await replyText(chatJid, formatMaintenanceNotice({
        message: runtimeSetting('MAINTENANCE_MESSAGE', DEFAULT_BOT_SETTINGS.MAINTENANCE_MESSAGE),
        contactText: runtimeContactText(),
      }), raw ? { quoted: raw } : {});
      return;
    }

    const buyerName = sanitizeUserText(pushName || db.getUserByWhatsappId(whatsappId)?.first_name || 'Pelanggan', 60) || 'Pelanggan';
    const mentionJid = senderGroupMentionJid || resolveMentionJid(whatsappId);

    // 4B. Gerbang Verifikasi Member di Grup (member baru wajib chat CP + jawab 1 soal matematika simpel dulu)
    if (!owner && isVerificationRequired() && !db.isUserVerified?.(whatsappId)) {
      const remindOk = groupVerifyRemindGuard.consume(`gv:${chatJid}:${whatsappId}`, {
        capacity: 1,
        windowMs: 60_000,
      });
      if (remindOk.allowed) {
        const phone = getBotPhoneForLink(msg.botPhone);
        const dmLink = phone ? `https://wa.me/${phone}?text=${encodeURIComponent('halo')}` : '';
        await replyText(
          chatJid,
          formatGroupVerifyNotice({
            mentionJid,
            displayName: buyerName,
            dmLink,
          }),
          {
            ...(raw ? { quoted: raw } : {}),
            ...(mentionJid ? { mentions: [mentionJid] } : {}),
          }
        );
      }
      return;
    }

    // 5. Multi-User Swipe-Reply Shopping pada pesan daftar bot di grup!
    if (snapshot) {
      const replyClean = cleanText.replace(/^[.!/]+/, '').trim();
      const quickOrderReply = /^(\d+)\s+(?:beli|order|buy)(?:\s+(\d+))?$/i.exec(replyClean);
      if (quickOrderReply) {
        const idx = Number(quickOrderReply[1]);
        const qty = quickOrderReply[2] ? Number(quickOrderReply[2]) : 1;
        if (snapshot.type === 'products' && snapshot.items[idx - 1]) {
          const kode = snapshot.items[idx - 1];
          await redirectGroupActionToDm(
            msg,
            `checkout *${kode}*`,
            (dmTarget) => withUserLock(whatsappId, () => showCheckout(dmTarget, whatsappId, {
              kode,
              quantity: qty,
              sourceGroupJid: chatJid,
              mentionJid,
            })),
            `beli ${kode} ${qty}`
          );
          return;
        }
        if (snapshot.type === 'flashsale' && snapshot.items[idx - 1]) {
          const flashId = snapshot.items[idx - 1];
          await redirectGroupActionToDm(
            msg,
            'checkout Flash Sale',
            (dmTarget) => withUserLock(whatsappId, () => showCheckout(dmTarget, whatsappId, {
              kode: '',
              quantity: qty,
              flashSaleItemId: flashId,
              sourceGroupJid: chatJid,
              mentionJid,
            })),
            'flashsale'
          );
          return;
        }
      }

      const idxOnly = parsePositiveInt(replyClean);
      if (idxOnly) {
        if (snapshot.type === 'categories' && snapshot.items[idxOnly - 1]) {
          const catName = snapshot.items[idxOnly - 1];
          const all = db.listProducts({ includeInactive: false, category: catName });
          const slice = all.slice(0, PER_PAGE);
          const sent = await replyText(chatJid, formatProductListCaption({
            category: catName,
            page: 0,
            totalPages: Math.max(1, Math.ceil(all.length / PER_PAGE)),
            slice,
            formatrupiah: formatRupiah,
            isGroup: true,
          }), raw ? { quoted: raw } : {});
          if (slice.length) {
            saveGroupSnapshot(sent, { type: 'products', items: slice.map((p) => p.kode) });
          }
          return;
        }
        if (snapshot.type === 'products' && snapshot.items[idxOnly - 1]) {
          const product = db.getProductByCode(snapshot.items[idxOnly - 1], false);
          if (product) {
            const bulkTiers = db.listBulkTiers(product.id);
            await replyText(chatJid, formatProductDetailCaption({
              item: product,
              bulkTiers,
              isGroup: true,
              formatrupiah: formatRupiah,
            }), raw ? { quoted: raw } : {});
          }
          return;
        }
        if (snapshot.type === 'flashsale' && snapshot.items[idxOnly - 1]) {
          const fsItem = db.getActiveFlashSaleItem(Number(snapshot.items[idxOnly - 1]));
          if (fsItem) {
            await replyText(chatJid, formatProductDetailCaption({
              item: fsItem,
              isFlashSale: true,
              isGroup: true,
              formatrupiah: formatRupiah,
            }), raw ? { quoted: raw } : {});
          }
          return;
        }
      }
    }

    // 6. Normalisasi perintah grup (hapus prefix ./!/ atau mention @nomor di awal)
    let stripped = cleanText;
    if (isMentioningBot) {
      stripped = stripped.replace(/^@\S+\s*/i, '').trim();
    }
    const hadCmdPrefix = /^[.!/]/.test(stripped);
    if (hadCmdPrefix) {
      stripped = stripped.slice(1).trim();
    }
    if (!stripped) {
      if (isMentioningBot) {
        const pubStats = db.getStorePublicStats();
        await replyText(chatJid, formatGroupMenuCaption({
          botName: runtimeBotName(),
          isOwner: owner,
          activeFlashSales: pubStats.activeFlashSales,
        }), raw ? { quoted: raw } : {});
      }
      return;
    }

    const strippedLower = stripped.toLowerCase();

    if (['menu', 'start', 'help', 'bantuan'].includes(strippedLower)) {
      const pubStats = db.getStorePublicStats();
      await replyText(chatJid, formatGroupMenuCaption({
        botName: runtimeBotName(),
        isOwner: owner,
        activeFlashSales: pubStats.activeFlashSales,
      }), raw ? { quoted: raw } : {});
      return;
    }

    if (['stok', 'stock', 'board', 'ready', 'papanstok'].includes(strippedLower)) {
      await postGroupStockBoard(chatJid, raw);
      return;
    }

    if (['produk', 'products', 'katalog', 'kategori', 'belanja'].includes(strippedLower)) {
      const categories = db.listProductCategories({ includeInactive: false, includeFallback: false });
      const slice = categories.slice(0, PER_PAGE);
      const sent = await replyText(chatJid, formatCategoryCaption({
        categories,
        page: 0,
        totalPages: Math.max(1, Math.ceil(categories.length / PER_PAGE)),
        perPage: PER_PAGE,
        isGroup: true,
      }), raw ? { quoted: raw } : {});
      if (slice.length) {
        saveGroupSnapshot(sent, { type: 'categories', items: slice.map((c) => c.category) });
      }
      return;
    }

    if (['flashsale', 'flash', 'promo'].includes(strippedLower)) {
      const res = db.listActiveFlashSaleItems({ page: 1, limit: PER_PAGE });
      const items = res.items || [];
      const sent = await replyText(chatJid, formatFlashSaleCaption({
        items,
        page: 0,
        totalPages: Number(res.totalPages || 1),
        caption: runtimeSetting('BOT_FLASHSALE_CAPTION', ''),
        emptyText: runtimeSetting('BOT_FLASHSALE_EMPTY_TEXT', ''),
        formatrupiah: formatRupiah,
        isGroup: true,
        nowMs: now(),
      }), raw ? { quoted: raw } : {});
      if (items.length) {
        saveGroupSnapshot(sent, { type: 'flashsale', items: items.map((i) => Number(i.id)) });
      }
      return;
    }

    if (['populer', 'popular', 'terlaris'].includes(strippedLower)) {
      db.cleanupExpiredOrderReservations?.();
      const res = db.listPopularProducts({ page: 1, limit: POPULAR_PER_PAGE });
      const sent = await replyText(chatJid, formatPopularCaption({
        items: res.items,
        page: res.page,
        totalPages: res.totalPages,
        formatrupiah: formatRupiah,
        isGroup: true,
      }), raw ? { quoted: raw } : {});
      if (res.items.length) {
        saveGroupSnapshot(sent, { type: 'products', items: res.items.map((p) => p.kode) });
      }
      return;
    }

    if (['caraorder', 'cara order', 'faq'].includes(strippedLower)) {
      await replyText(chatJid, orderGuide(runtimeBotName()), raw ? { quoted: raw } : {});
      return;
    }

    if (['cs', 'kontak', 'admin'].includes(strippedLower)) {
      await replyText(chatJid, `💬 *HUBUNGI ADMIN / CS*\n\n${runtimeContactText()}`, raw ? { quoted: raw } : {});
      return;
    }

    const searchMatch = /^(?:cari|search)\s+(.+)$/i.exec(stripped);
    if (searchMatch) {
      db.cleanupExpiredOrderReservations?.();
      const safeQuery = sanitizeUserText(searchMatch[1], 60);
      const items = db.searchProducts(safeQuery, { limit: PER_PAGE });
      const sent = await replyText(chatJid, formatSearchCaption({
        query: safeQuery,
        items,
        formatrupiah: formatRupiah,
        isGroup: true,
      }), raw ? { quoted: raw } : {});
      if (items.length) {
        saveGroupSnapshot(sent, { type: 'products', items: items.map((p) => p.kode) });
      }
      return;
    }

    const detailMatch = /^(?:detail|cekstok|info)\s+([a-zA-Z0-9._-]+)$/i.exec(stripped);
    if (detailMatch) {
      const product = db.getProductByCode(detailMatch[1].trim(), false);
      if (!product) {
        await replyText(chatJid, `⚠️ Produk \`${sanitizeUserText(detailMatch[1], 40)}\` tidak ditemukan.`, raw ? { quoted: raw } : {});
        return;
      }
      const bulkTiers = db.listBulkTiers(product.id);
      await replyText(chatJid, formatProductDetailCaption({
        item: product,
        bulkTiers,
        isGroup: true,
        formatrupiah: formatRupiah,
      }), raw ? { quoted: raw } : {});
      return;
    }

    const calcMatch = /^(?:harga|hitung|grosir|cek)\s+([a-zA-Z0-9._-]+)(?:\s+(\d+))?$/i.exec(stripped);
    if (calcMatch) {
      await showPriceCalculator(chatJid, calcMatch[1].trim(), calcMatch[2] || 1, { isGroup: true, quoted: raw });
      return;
    }

    const snkMatch = /^(?:snk|garansi)\s+([a-zA-Z0-9._-]+)$/i.exec(stripped);
    if (snkMatch) {
      const product = db.getProductByCode(snkMatch[1].trim(), false);
      if (!product) {
        await replyText(chatJid, `⚠️ Produk \`${sanitizeUserText(snkMatch[1], 40)}\` tidak ditemukan.`, raw ? { quoted: raw } : {});
        return;
      }
      await replyText(chatJid, formatGroupSnkCaption({ item: product }), raw ? { quoted: raw } : {});
      return;
    }

    const waitlistMatch = /^(?:ingatkan|waitlist|notify)\s+([a-zA-Z0-9._-]+)$/i.exec(stripped);
    if (waitlistMatch) {
      const product = db.getProductByCode(waitlistMatch[1].trim(), false);
      if (!product) {
        await replyText(chatJid, `⚠️ Produk \`${sanitizeUserText(waitlistMatch[1], 40)}\` tidak ditemukan.`, raw ? { quoted: raw } : {});
        return;
      }
      const tag = formatMentionTag(mentionJid, buyerName);
      const opts = { ...(raw ? { quoted: raw } : {}), ...(mentionJid ? { mentions: [mentionJid] } : {}) };
      if (db.hasStockAlert(whatsappId, product.id)) {
        db.unsubscribeStockAlert(whatsappId, product.id);
        await replyText(chatJid, `🔕 ${tag}, pengingat restock untuk *${product.nama}* (\`${product.kode}\`) dimatikan.`, opts);
      } else {
        db.subscribeStockAlert(whatsappId, product.id);
        await replyText(chatJid, `🔔 ${tag} masuk daftar tunggu *${product.nama}* (\`${product.kode}\`)!\nBot akan kabari di *Grup & CP* begitu stok masuk.`, opts);
      }
      return;
    }

    // 7. Aksi Privat dari Grup -> WAJIB dialihkan ke DM Pribadi Pembeli!
    const buyMatch = /^(?:beli|order|buy)\s+([a-zA-Z0-9._-]+)(?:\s+(\d+))?$/i.exec(stripped);
    if (buyMatch) {
      const kode = buyMatch[1].trim();
      const qtyArg = buyMatch[2] ? Number(buyMatch[2]) : null;
      await redirectGroupActionToDm(
        msg,
        `order *${kode}*`,
        (dmTarget) => withUserLock(whatsappId, () => (
          qtyArg
            ? showCheckout(dmTarget, whatsappId, { kode, quantity: qtyArg, sourceGroupJid: chatJid, mentionJid })
            : showProductDetail(dmTarget, whatsappId, kode, { sourceGroupJid: chatJid, mentionJid })
        )),
        qtyArg ? `beli ${kode} ${qtyArg}` : `beli ${kode}`
      );
      return;
    }

    const topupInline = /^(?:topup|isi saldo)\s+(.+)$/i.exec(stripped);
    if (topupInline) {
      const amt = parseTopupAmountInput(topupInline[1]);
      await redirectGroupActionToDm(
        msg,
        'top up saldo',
        (dmTarget) => withUserLock(whatsappId, () => (
          amt
            ? showTopupConfirmScreen(dmTarget, whatsappId, amt, { sourceGroupJid: chatJid, mentionJid })
            : showWallet(dmTarget, whatsappId, buyerName)
        )),
        amt ? `topup ${amt}` : 'topup'
      );
      return;
    }

    if (['saldo', 'dompet', 'wallet', 'topup', 'isi saldo'].includes(strippedLower)) {
      await redirectGroupActionToDm(
        msg,
        'info dompet & saldo',
        (dmTarget) => withUserLock(whatsappId, () => showWallet(dmTarget, whatsappId, buyerName)),
        'saldo'
      );
      return;
    }

    if (['riwayat', 'history'].includes(strippedLower)) {
      await redirectGroupActionToDm(
        msg,
        'riwayat transaksimu',
        (dmTarget) => withUserLock(whatsappId, () => showHistory(dmTarget, whatsappId, 1)),
        'riwayat'
      );
      return;
    }

    if (['garansi', 'kendala'].includes(strippedLower)) {
      await redirectGroupActionToDm(
        msg,
        'klaim garansi',
        (dmTarget) => withUserLock(whatsappId, () => showHistory(dmTarget, whatsappId, 1)),
        'riwayat'
      );
      return;
    }

    // Perintah lain tidak dikenali di grup -> silent ignore agar tidak spam!
  }

  function buildContextHint(mode) {
    switch (mode) {
      case 'categories':
        return '💡 Balas *angka kategori*, `n`/`p` halaman, atau `0` Menu Utama.';
      case 'products':
      case 'ready':
      case 'popular':
      case 'flashsale':
      case 'search':
        return '💡 Balas *angka produk* untuk lihat detail, `b` kembali, atau `0` Menu.';
      case 'detail':
        return '💡 Balas *angka qty* (mis. `1`), cepat `1 qris` / `1 saldo`, `b` kembali, atau `0` Menu.';
      case 'checkout':
        return '💡 Pilih aksi: *1* (QRIS), *2* (Saldo), *3* (Voucher), *4* (Qty), `b` Detail, atau `0` Batal.';
      case 'wallet':
        return '💡 Balas *1–5*, ketik nominal (mis. `15k`), atau `0` Menu Utama.';
      case 'history':
        return '💡 Balas *angka transaksi* untuk detail & akun, atau `0` Menu.';
      case 'history_detail':
        return '💡 Balas *1* (Akun), *2* (Beli Lagi), *3* (Garansi), `rate 5`, `b` Riwayat, atau `0` Menu.';
      default:
        return BOT_COPY.unknown;
    }
  }

  /* ======================== DM MESSAGE ROUTER ======================== */

  async function handleIncomingMessage(msg) {
    if (!msg || !msg.whatsappId || !msg.text) return;
    if (msg.isGroup || isGroupJid(msg.chatJid)) {
      await handleGroupMessage(msg);
      return;
    }

    const { chatJid, replyJid, whatsappId, pushName, text, lid } = msg;
    const safeReplyJid = assertPrivateTarget(replyJid || chatJid, whatsappId);
    const owner = isOwner(whatsappId);

    const rate = rateGuard.consume(whatsappId, { capacity: 20, windowMs: 10_000 });
    if (!rate.allowed) return;

    await withUserLock(whatsappId, async () => {
      db.ensureUser(whatsappId, {
        first_name: sanitizeUserText(pushName || '', 80) || null,
        jid: safeReplyJid,
        lid: lid || null,
      });

      const cleanText = text.trim();
      if (cleanText.length > 4096) {
        await replyText(safeReplyJid, '⚠️ Pesan terlalu panjang (maks. 4.096 karakter).');
        return;
      }

      if (owner && cleanText.startsWith('/')) {
        if (cleanText.toLowerCase().startsWith('/getid')) {
          await replyText(safeReplyJid, [
            `🪪 *INFO ID WHATSAPP*`,
            `├─ WA ID: \`${whatsappId}\``,
            `├─ Chat JID: \`${safeReplyJid}\``,
            `└─ Tipe: *Chat Pribadi (Owner)*`,
          ].join('\n'));
          return;
        }
        const handled = await executeOwnerPrivateCommand({ target: safeReplyJid, whatsappId, text: cleanText });
        if (handled) return;
      } else if (!owner && cleanText.startsWith('/')) {
        const cmd = cleanText.split(/\s+/)[0].toLowerCase();
        if (
          ['/getid', '/enablegroup', '/disablegroup', '/groupstatus', '/syncgrup', '/pushstok'].includes(cmd)
          || SENSITIVE_OWNER_COMMANDS.has(cmd)
        ) {
          await replyText(safeReplyJid, BOT_COPY.ownerOnly);
          return;
        }
      }

      if (!owner && isMaintenanceEnabled()) {
        await replyText(safeReplyJid, formatMaintenanceNotice({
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
          await replyText(safeReplyJid, '⏰ Sesi input data akun sudah lewat. Hubungi Admin jika pesanan belum terkirim.');
          return;
        }
        if (['bantuan', 'help', 'contoh'].includes(lower)) {
          await replyText(safeReplyJid, credentialPrompt(pendingCred.requirement, pendingCred.deliveryPayload?.productName || 'Produk'));
          return;
        }
        if (['cs', 'admin', 'kontak'].includes(lower)) {
          await replyText(safeReplyJid, `💬 *HUBUNGI ADMIN / CS*\n\n${runtimeContactText()}\n\n_Setelah siap, kirim data akun yang diminta di atas ya._`);
          return;
        }
        const parsed = parseCredentialInput(pendingCred.requirement, cleanText);
        if (!parsed) {
          await replyText(
            safeReplyJid,
            pendingCred.requirement === 'email_password'
              ? '⚠️ Format belum sesuai. Kirim:\n`email@mail.com|password`'
              : '⚠️ Email belum valid. Contoh:\n`email@mail.com`'
          );
          return;
        }
        try {
          db.setTransactionCredential(pendingCred.transactionId, parsed);
        } catch {}
        db.deletePendingCredential(whatsappId);
        if (pendingCred.logPayload) pendingCred.logPayload.email = parsed.email;
        resetSession(whatsappId, { lastTransactionId: pendingCred.transactionId });
        await sendProductDelivery(safeReplyJid, whatsappId, pendingCred.deliveryPayload);
        if (pendingCred.logPayload) await notifyOwnersTransactionSuccess(pendingCred.logPayload);
        return;
      }

      // 2. Cek apakah ada tagihan QRIS aktif (terkunci sampai dibayar / konfirmasi 2-langkah batal)
      const activePayment = getActivePendingPayment(whatsappId);
      if (activePayment) {
        const isManualCheckIntent = [
          'cek', '/cek', 'status', 'check',
          'sudah bayar', 'udah bayar', 'sdh bayar', 'sudah tf', 'udah tf', 'sudah transfer', 'udah transfer', 'done', 'lunas',
        ].includes(lower);

        if (isManualCheckIntent) {
          if (!activeVerifier) {
            await replyText(safeReplyJid, '⏳ Pembayaran sedang dicek otomatis. Tunggu beberapa detik ya.');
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
              await replyText(safeReplyJid, '⏳ Tunggu beberapa detik sebelum cek lagi ya. Verifikasi otomatis terus berjalan.');
              return;
            }
            if (res.status === 'pending') {
              await replyText(safeReplyJid, `⏳ Pembayaran \`${activePayment.data.trxid}\` belum terdeteksi masuk.\nJika baru transfer, tunggu 10–20 detik lalu ketik \`cek\` lagi.`);
              return;
            }
          } catch (err) {
            logger.error?.('[WhatsApp] Cek manual SHOMERCH error:', err?.message || err);
            await replyText(safeReplyJid, '⚠️ Gagal cek status sementara. Coba ketik `cek` beberapa detik lagi ya.');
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
          await replyText(safeReplyJid, [
            `⚠️ *KONFIRMASI BATAL QRIS*`,
            '',
            `├─ ID: \`${activePayment.data.trxid}\``,
            `└─ Total: *${formatRupiah(activePayment.data?.payment?.totalAmount || activePayment.data?.total || 0)}*`,
            '',
            `❗ *Jika SUDAH transfer, JANGAN batal!*`,
            `Ketik \`cek\` untuk verifikasi.`,
            `Jika *BELUM* transfer, ketik: *yakin batal*`,
          ].join('\n'));
          return;
        }

        // Langkah 2 batal: WAJIB cek live + cancel strict ke SHOMERCH sebelum membatalkan lokal!
        if (['yakin batal', 'konfirmasi batal', 'ya batal'].includes(lower)) {
          const abuseCheck = checkCancelAbuseAllowed(whatsappId);
          if (!abuseCheck.allowed) {
            await replyText(safeReplyJid, abuseCheck.message);
            return;
          }

          if (activeVerifier) {
            try {
              const live = await activeVerifier.verifyFlow({
                flowType: activePayment.flowType,
                whatsappId,
                source: 'manual',
                bypassCooldown: true,
              });
              if (live.status === 'paid' || live.status === 'already_processed') {
                return;
              }
              if (['expired', 'canceled', 'failed'].includes(live.status)) {
                return;
              }
            } catch (err) {
              logger.warn?.('[WhatsApp] Gagal verifikasi pre-cancel ke SHOMERCH:', err?.message || err);
              await replyText(safeReplyJid, '⚠️ Tidak dapat memastikan status ke server saat ini.\nJika belum transfer, coba ketik `yakin batal` beberapa detik lagi ya.');
              return;
            }
          }

          // Cancel strict ke SHOMERCH (ignoreAlreadyFinal: false) agar race condition tertangkap!
          if (shomerchClient?.isConfigured?.()) {
            try {
              await shomerchClient.cancelTransaction(activePayment.data.trxid, { ignoreAlreadyFinal: false });
            } catch (err) {
              const errCode = String(err?.code || '').toUpperCase();
              if (errCode === 'TRANSACTION_NOT_PENDING') {
                // Status berubah tepat di detik yang sama -> wajib verifikasi ulang!
                if (activeVerifier) {
                  try {
                    const recheck = await activeVerifier.verifyFlow({
                      flowType: activePayment.flowType,
                      whatsappId,
                      source: 'manual',
                      bypassCooldown: true,
                    });
                    if (['paid', 'already_processed', 'expired', 'canceled', 'failed'].includes(recheck.status)) {
                      return;
                    }
                  } catch {}
                }
              } else if (errCode !== 'TRANSACTION_NOT_FOUND') {
                logger.warn?.('[WhatsApp] Gagal cancel SHOMERCH (strict):', err?.code || err?.message || err);
                await replyText(
                  safeReplyJid,
                  '⚠️ Belum dapat membatalkan ke server pembayaran saat ini (gangguan sementara).\nQRIS masih aktif — coba ketik `yakin batal` beberapa detik lagi ya.'
                );
                return;
              }
            }
          }

          await expireVerifiedPayment(
            { flowType: activePayment.flowType, whatsappId, data: activePayment.data },
            { reason: 'canceled', source: 'user' }
          );
          resetSession(whatsappId);
          return;
        }

        const totalPay = Number(activePayment.data?.payment?.totalAmount || activePayment.data?.total || 0);
        await replyText(
          safeReplyJid,
          `⏳ *Tagihan QRIS Masih Aktif*\n\n├─ ID: \`${activePayment.data.trxid}\`\n└─ Total Pas: *${formatRupiah(totalPay)}*\n\n• Ketik \`cek\` / \`udah bayar\` — cek status\n• Ketik \`batal\` — batalkan tagihan`
        );
        return;
      }

      // 3. Cek apakah sesi konfirmasi sudah kedaluwarsa (cegah user ketik "ya" dari sesi lama!)
      let currentSession = getSession(whatsappId);
      if (isSessionExpired(currentSession)) {
        const wasConfirm = ['saldo_confirm', 'topup_confirm'].includes(currentSession.mode);
        resetSession(whatsappId);
        currentSession = getSession(whatsappId);
        if (wasConfirm && CONFIRM_PAYMENT_WORDS.has(lower)) {
          await replyText(safeReplyJid, '⏰ *Sesi konfirmasi sebelumnya sudah lewat* demi keamanan akunmu.\n\nKetik `menu` untuk memulai lagi ya.');
          return;
        }
      }

      // 3A. Gerbang Wajib Member Grup Resmi (Owner dikecualikan; user dengan pending QRIS / credential sudah lolos di atas)
      if (!owner) {
        const memberCheck = await checkUserGroupMembership({
          whatsappId,
          lid,
          jid: safeReplyJid,
        });
        if (!memberCheck.allowed) {
          // Anti-ban link-spam guard: balas link undangan grup maks. 1x per 10 menit per nomor asing agar bot tidak membanjiri non-kontak.
          const noticeQuota = nonMemberReplyGuard.consume(`nm:${whatsappId}`, {
            capacity: 1,
            windowMs: 10 * 60 * 1000,
          });
          if (!noticeQuota.allowed) return;
          await replyText(safeReplyJid, formatNotGroupMemberNotice({
            botName: runtimeBotName(),
            groupInviteUrl: runtimeGroupInviteUrl(),
          }));
          return;
        }
      }

      // 3B. Gerbang Verifikasi Member (pendataan + 1 soal matematika simpel sekali seumur hidup)
      if (!owner && isVerificationRequired() && !db.isUserVerified?.(whatsappId)) {
        await handleDmVerification(safeReplyJid, whatsappId, buyerName, cleanText);
        return;
      }

      const groupOnlyShop = isGroupOnlyShopEnforced(whatsappId);

      // 4. Perintah global DM
      if (HOME_GREETINGS.has(lower)) {
        await showHome(safeReplyJid, whatsappId, buyerName, { withBanner: true });
        return;
      }

      if (['/batal', 'batal', '/cancel', 'cancel', 'stop'].includes(lower)) {
        resetSession(whatsappId);
        await replyText(safeReplyJid, BOT_COPY.cancelled);
        return;
      }

      if (['/produk', 'produk', 'products', 'katalog', 'belanja'].includes(lower)) {
        if (groupOnlyShop) {
          await replyText(safeReplyJid, formatGroupOnlyShopNotice({ groupInviteUrl: runtimeGroupInviteUrl() }));
          return;
        }
        await showCategories(safeReplyJid, whatsappId, 0);
        return;
      }

      if (['/stok', '/stock', 'stok', 'stock', 'ready'].includes(lower)) {
        if (groupOnlyShop) {
          await replyText(safeReplyJid, formatGroupOnlyShopNotice({ groupInviteUrl: runtimeGroupInviteUrl() }));
          return;
        }
        await showReadyStock(safeReplyJid, whatsappId, 0);
        return;
      }

      if (['/flashsale', 'flashsale', 'flash', 'promo'].includes(lower)) {
        if (groupOnlyShop) {
          await replyText(safeReplyJid, formatGroupOnlyShopNotice({ groupInviteUrl: runtimeGroupInviteUrl() }));
          return;
        }
        await showFlashSales(safeReplyJid, whatsappId, 0);
        return;
      }

      if (['/populer', '/popular', 'populer', 'popular', 'terlaris'].includes(lower)) {
        if (groupOnlyShop) {
          await replyText(safeReplyJid, formatGroupOnlyShopNotice({ groupInviteUrl: runtimeGroupInviteUrl() }));
          return;
        }
        await showPopular(safeReplyJid, whatsappId, 1);
        return;
      }

      const topupInlineMatch = /^\/?(?:topup|isi saldo)\s+(.+)$/i.exec(cleanText);
      if (topupInlineMatch) {
        const parsedAmt = parseTopupAmountInput(topupInlineMatch[1]);
        if (parsedAmt) {
          await showTopupConfirmScreen(safeReplyJid, whatsappId, parsedAmt);
        } else {
          await showWallet(safeReplyJid, whatsappId, buyerName);
        }
        return;
      }

      if (['/saldo', '/dompet', '/wallet', '/topup', 'saldo', 'dompet', 'wallet', 'topup', 'isi saldo'].includes(lower)) {
        await showWallet(safeReplyJid, whatsappId, buyerName);
        return;
      }

      if (['/riwayat', '/history', 'riwayat', 'history'].includes(lower)) {
        await showHistory(safeReplyJid, whatsappId, 1);
        return;
      }

      if (['/help', '/caraorder', 'help', 'bantuan', 'cara order', 'caraorder', 'faq'].includes(lower)) {
        await replyText(safeReplyJid, orderGuide(runtimeBotName()));
        return;
      }

      if (['cs', 'kontak', 'admin', 'hubungi admin'].includes(lower)) {
        await replyText(safeReplyJid, `💬 *HUBUNGI ADMIN / CS*\n\n${runtimeContactText()}\n\n🧭 Ketik \`menu\` untuk Menu Utama.`);
        return;
      }

      const searchMatch = /^\/?(?:cari|search)\s+(.+)$/i.exec(cleanText);
      if (searchMatch) {
        if (groupOnlyShop) {
          await replyText(safeReplyJid, formatGroupOnlyShopNotice({ groupInviteUrl: runtimeGroupInviteUrl() }));
          return;
        }
        await showSearch(safeReplyJid, whatsappId, searchMatch[1].trim());
        return;
      }

      const calcMatch = /^\/?(?:harga|hitung|grosir)\s+([a-zA-Z0-9._-]+)(?:\s+(\d+))?$/i.exec(cleanText);
      if (calcMatch) {
        if (groupOnlyShop) {
          await replyText(safeReplyJid, formatGroupOnlyShopNotice({ groupInviteUrl: runtimeGroupInviteUrl() }));
          return;
        }
        await showPriceCalculator(safeReplyJid, calcMatch[1].trim(), calcMatch[2] || 1, { isGroup: false });
        return;
      }

      const snkMatch = /^\/?snk\s+([a-zA-Z0-9._-]+)$/i.exec(cleanText);
      if (snkMatch) {
        if (groupOnlyShop) {
          await replyText(safeReplyJid, formatGroupOnlyShopNotice({ groupInviteUrl: runtimeGroupInviteUrl() }));
          return;
        }
        const prod = db.getProductByCode(snkMatch[1].trim(), false);
        if (!prod) {
          await replyText(safeReplyJid, `⚠️ Produk \`${sanitizeUserText(snkMatch[1], 40)}\` tidak ditemukan.`);
          return;
        }
        await replyText(safeReplyJid, formatGroupSnkCaption({ item: prod }));
        return;
      }

      const buyMatch = /^\/?(?:beli|order|buy)\s+([a-zA-Z0-9._-]+)(?:\s+(\d+))?(?:\s+(qris|saldo))?$/i.exec(cleanText);
      if (buyMatch) {
        if (groupOnlyShop) {
          await replyText(safeReplyJid, formatGroupOnlyShopNotice({ groupInviteUrl: runtimeGroupInviteUrl() }));
          return;
        }
        const kode = buyMatch[1].trim();
        const qtyArg = buyMatch[2] ? Number(buyMatch[2]) : null;
        const payMethod = buyMatch[3] ? buyMatch[3].toLowerCase() : '';
        if (qtyArg && payMethod) {
          const co = await showCheckout(safeReplyJid, whatsappId, { kode, quantity: qtyArg, autoPay: payMethod });
          if (co) {
            if (payMethod === 'qris') await startOrderQris(safeReplyJid, whatsappId, buyerName, co);
            else await showSaldoConfirmScreen(safeReplyJid, whatsappId, co);
          }
        } else if (qtyArg) {
          await showCheckout(safeReplyJid, whatsappId, { kode, quantity: qtyArg });
        } else {
          await showProductDetail(safeReplyJid, whatsappId, kode);
        }
        return;
      }

      const rateMatch = /^\/?rate\s+([1-5])$/i.exec(cleanText);
      if (rateMatch) {
        const trxDbId = currentSession.selectedTransactionId || currentSession.lastTransactionId;
        if (!trxDbId) {
          await replyText(safeReplyJid, 'ℹ️ Buka `riwayat` lalu pilih transaksi dulu sebelum memberi rating ya.');
          return;
        }
        const ratingVal = Number(rateMatch[1]);
        const saved = db.saveOrderRating({ transactionId: trxDbId, whatsappId, rating: ratingVal });
        if (!saved.saved) {
          await replyText(safeReplyJid, saved.alreadyRated ? '⭐ Kamu sudah memberi rating untuk transaksi ini. Terima kasih!' : '⚠️ Transaksi tidak ditemukan.');
          return;
        }
        await replyText(safeReplyJid, `⭐ Terima kasih atas rating *${ratingVal}/5* untuk *${saved.transaction.nama}*!`);
        const testiTarget = getOfficialShopGroups()[0] || '';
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
          await replyText(safeReplyJid, `💬 Untuk bantuan / kendala, hubungi Admin:\n${runtimeContactText()}\n\nAtau buka \`riwayat\` lalu pilih transaksi terkait.`);
          return;
        }
        await replyText(safeReplyJid, formatWarrantyReport({
          detail,
          contactText: runtimeContactText(),
          formatWIB,
        }));
        return;
      }

      // 5. Navigasi cepat: '0' -> Menu Utama, 'b'/'kembali'/'back' -> layar sebelumnya
      if (lower === '0') {
        await showHome(safeReplyJid, whatsappId, buyerName, { withBanner: false });
        return;
      }

      const mode = currentSession.mode || 'home';
      if (['b', 'back', 'kembali'].includes(lower) && mode !== 'home') {
        await navigateBack(safeReplyJid, whatsappId, buyerName, currentSession);
        return;
      }

      // 6. Routing kontekstual sesuai mode sesi aktif
      if (mode === 'home') {
        if (groupOnlyShop) {
          if (lower === '1') return showWallet(safeReplyJid, whatsappId, buyerName);
          if (lower === '2') return showHistory(safeReplyJid, whatsappId, 1);
          if (lower === '3') return replyText(safeReplyJid, orderGuide(runtimeBotName()));
          if (lower === '4') return replyText(safeReplyJid, `💬 *HUBUNGI ADMIN / CS*\n\n${runtimeContactText()}`);

          // Jika user langsung ketik kode / nama produk di CP padahal wajib di grup -> arahkan sopan ke grup!
          if (/^[a-zA-Z0-9._-]{2,40}$/.test(cleanText) && !/^\d+$/.test(cleanText)) {
            const directProduct = db.getProductByCode(cleanText, false);
            if (directProduct) {
              await replyText(safeReplyJid, formatGroupOnlyShopNotice({ groupInviteUrl: runtimeGroupInviteUrl() }));
              return;
            }
          }
          if (cleanText.length >= 2 && cleanText.length <= 40 && !/^\d+$/.test(cleanText) && !['ya', 'ok', 'tidak', 'nggak'].includes(lower)) {
            const found = db.searchProducts(sanitizeUserText(cleanText, 40), { limit: 1 });
            if (found.length) {
              await replyText(safeReplyJid, formatGroupOnlyShopNotice({ groupInviteUrl: runtimeGroupInviteUrl() }));
              return;
            }
          }
        } else {
          if (lower === '1') return showCategories(safeReplyJid, whatsappId, 0);
          if (lower === '2') return showReadyStock(safeReplyJid, whatsappId, 0);
          if (lower === '3') return showFlashSales(safeReplyJid, whatsappId, 0);
          if (lower === '4') return showPopular(safeReplyJid, whatsappId, 1);
          if (lower === '5') return showWallet(safeReplyJid, whatsappId, buyerName);
          if (lower === '6') return showHistory(safeReplyJid, whatsappId, 1);
          if (lower === '7') return replyText(safeReplyJid, orderGuide(runtimeBotName()));
          if (lower === '8') return replyText(safeReplyJid, `💬 *HUBUNGI ADMIN / CS*\n\n${runtimeContactText()}`);

          // Shortcut eksklusif Owner (9-14) - pembeli biasa TIDAK bisa mengakses!
          if (owner) {
            if (lower === '9') return executeOwnerPrivateCommand({ target: safeReplyJid, whatsappId, text: '/status' });
            if (lower === '10') return executeOwnerPrivateCommand({ target: safeReplyJid, whatsappId, text: '/rekap' });
            if (lower === '11') return executeOwnerPrivateCommand({ target: safeReplyJid, whatsappId, text: '/backup' });
            if (lower === '12') {
              const nextCmd = isMaintenanceEnabled() ? '/maintenance off' : '/maintenance on';
              return executeOwnerPrivateCommand({ target: safeReplyJid, whatsappId, text: nextCmd });
            }
            if (lower === '13') return executeOwnerPrivateCommand({ target: safeReplyJid, whatsappId, text: '/admin' });
            if (lower === '14') return executeOwnerPrivateCommand({ target: safeReplyJid, whatsappId, text: '/review' });
          }

          // Smart Direct Input di mode home: ketik langsung kode atau nama produk!
          if (/^[a-zA-Z0-9._-]{2,40}$/.test(cleanText) && !/^\d+$/.test(cleanText)) {
            const directProduct = db.getProductByCode(cleanText, false);
            if (directProduct) {
              return showProductDetail(safeReplyJid, whatsappId, directProduct.kode);
            }
          }
          if (cleanText.length >= 2 && cleanText.length <= 40 && !/^\d+$/.test(cleanText) && !['ya', 'ok', 'tidak', 'nggak'].includes(lower)) {
            const found = db.searchProducts(sanitizeUserText(cleanText, 40), { limit: PER_PAGE });
            if (found.length) {
              return showSearch(safeReplyJid, whatsappId, cleanText);
            }
          }
        }
      }

      if (mode === 'categories') {
        if (lower === 'n' && currentSession.page + 1 < currentSession.totalPages) {
          return showCategories(safeReplyJid, whatsappId, currentSession.page + 1);
        }
        if (lower === 'p' && currentSession.page > 0) {
          return showCategories(safeReplyJid, whatsappId, currentSession.page - 1);
        }
        const idx = parsePositiveInt(cleanText);
        if (idx && Array.isArray(currentSession.items) && currentSession.items[idx - 1]) {
          return showCategoryProducts(safeReplyJid, whatsappId, currentSession.items[idx - 1], 0);
        }
      }

      if (mode === 'products') {
        if (lower === 'k') return showCategories(safeReplyJid, whatsappId, 0);
        if (lower === 'n' && currentSession.page + 1 < currentSession.totalPages) {
          return showCategoryProducts(safeReplyJid, whatsappId, currentSession.category, currentSession.page + 1);
        }
        if (lower === 'p' && currentSession.page > 0) {
          return showCategoryProducts(safeReplyJid, whatsappId, currentSession.category, currentSession.page - 1);
        }
        const idx = parsePositiveInt(cleanText);
        if (idx && Array.isArray(currentSession.items) && currentSession.items[idx - 1]) {
          return showProductDetail(safeReplyJid, whatsappId, currentSession.items[idx - 1]);
        }
      }

      if (mode === 'ready') {
        if (lower === 'n' && currentSession.page + 1 < currentSession.totalPages) {
          return showReadyStock(safeReplyJid, whatsappId, currentSession.page + 1);
        }
        if (lower === 'p' && currentSession.page > 0) {
          return showReadyStock(safeReplyJid, whatsappId, currentSession.page - 1);
        }
        const idx = parsePositiveInt(cleanText);
        if (idx && Array.isArray(currentSession.items) && currentSession.items[idx - 1]) {
          return showProductDetail(safeReplyJid, whatsappId, currentSession.items[idx - 1]);
        }
      }

      if (mode === 'popular') {
        if (lower === 'n' && currentSession.page < currentSession.totalPages) {
          return showPopular(safeReplyJid, whatsappId, currentSession.page + 1);
        }
        if (lower === 'p' && currentSession.page > 1) {
          return showPopular(safeReplyJid, whatsappId, currentSession.page - 1);
        }
        const idx = parsePositiveInt(cleanText);
        if (idx && Array.isArray(currentSession.items) && currentSession.items[idx - 1]) {
          return showProductDetail(safeReplyJid, whatsappId, currentSession.items[idx - 1]);
        }
      }

      if (mode === 'flashsale') {
        if (lower === 'n' && currentSession.page + 1 < currentSession.totalPages) {
          return showFlashSales(safeReplyJid, whatsappId, currentSession.page + 1);
        }
        if (lower === 'p' && currentSession.page > 0) {
          return showFlashSales(safeReplyJid, whatsappId, currentSession.page - 1);
        }
        const idx = parsePositiveInt(cleanText);
        if (idx && Array.isArray(currentSession.items) && currentSession.items[idx - 1]) {
          return showProductDetail(safeReplyJid, whatsappId, '', { flashSaleItemId: currentSession.items[idx - 1] });
        }
      }

      if (mode === 'search') {
        const idx = parsePositiveInt(cleanText);
        if (idx && Array.isArray(currentSession.items) && currentSession.items[idx - 1]) {
          return showProductDetail(safeReplyJid, whatsappId, currentSession.items[idx - 1]);
        }
      }

      if (mode === 'detail') {
        const isFlash = Boolean(currentSession.flashSaleItemId);
        const item = isFlash
          ? db.getActiveFlashSaleItem(Number(currentSession.flashSaleItemId))
          : db.getProductByCode(currentSession.kode, false);
        if (!item) {
          resetSession(whatsappId);
          await replyText(safeReplyJid, BOT_COPY.missingFlow);
          return;
        }
        const stok = isFlash
          ? Math.min(Number(item.quota_remaining || 0), Number(item.stock || 0))
          : Number(item.stok || 0);

        if (stok <= 0) {
          if (['1', 'ingatkan', 'notify', 'waitlist'].includes(lower)) {
            if (!isFlash) {
              if (db.hasStockAlert(whatsappId, item.id)) {
                db.unsubscribeStockAlert(whatsappId, item.id);
                await replyText(safeReplyJid, `🔕 Pengingat restock *${item.nama}* dimatikan.`);
              } else {
                db.subscribeStockAlert(whatsappId, item.id);
                await replyText(safeReplyJid, `🔔 Berhasil! Bot akan otomatis kabari di *Grup & CP* saat *${item.nama}* restock.`);
              }
            }
            return;
          }
        } else {
          // Quick-buy 1 langkah dari detail: "qris", "saldo", "1 qris", "2 saldo"
          const quickPayMatch = /^(?:(\d+)\s+)?(qris|saldo)$/i.exec(cleanText);
          if (quickPayMatch) {
            const qty = quickPayMatch[1] ? Number(quickPayMatch[1]) : 1;
            const method = quickPayMatch[2].toLowerCase();
            const co = await showCheckout(safeReplyJid, whatsappId, {
              kode: item.kode,
              quantity: qty,
              flashSaleItemId: isFlash ? Number(item.id) : null,
              autoPay: method,
            });
            if (co) {
              if (method === 'qris') return startOrderQris(safeReplyJid, whatsappId, buyerName, co);
              return showSaldoConfirmScreen(safeReplyJid, whatsappId, co);
            }
            return;
          }

          const qty = parsePositiveInt(cleanText);
          if (qty) {
            return showCheckout(safeReplyJid, whatsappId, {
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
          return startOrderQris(safeReplyJid, whatsappId, buyerName, co);
        }
        if (lower === '2' || lower === 'saldo') {
          return showSaldoConfirmScreen(safeReplyJid, whatsappId, co);
        }
        if (!co.flashSaleItemId && (lower === '3' || lower === 'voucher')) {
          setSession(whatsappId, { mode: 'voucher_input' });
          await replyText(safeReplyJid, `🎟️ ${runtimeSetting('BOT_VOUCHER_PROMPT_TEXT', DEFAULT_BOT_SETTINGS.BOT_VOUCHER_PROMPT_TEXT)}\n_(Ketik \`hapus\` untuk melepas voucher)_`);
          return;
        }
        const voucherInline = /^voucher\s+(.+)$/i.exec(cleanText);
        if (!co.flashSaleItemId && voucherInline) {
          const code = voucherInline[1].trim();
          if (code.toLowerCase() === 'hapus' || code.toLowerCase() === 'clear') {
            return showCheckout(safeReplyJid, whatsappId, { ...co, voucherCode: '' });
          }
          const check = findValidVoucher(code, co.kode, whatsappId);
          if (!check.valid) {
            await replyText(safeReplyJid, `⚠️ ${runtimeSetting('BOT_VOUCHER_INVALID_TEXT', DEFAULT_BOT_SETTINGS.BOT_VOUCHER_INVALID_TEXT)}`);
            return;
          }
          return showCheckout(safeReplyJid, whatsappId, { ...co, voucherCode: check.voucher.kode });
        }
        if (lower === '4' || lower === 'qty' || lower === 'ubah') {
          setSession(whatsappId, { mode: 'qty_input' });
          await replyText(safeReplyJid, '🔢 Ketik jumlah baru (contoh: `2` atau `5`):');
          return;
        }
        const qtyInline = /^qty\s+(\d+)$/i.exec(cleanText);
        if (qtyInline) {
          return showCheckout(safeReplyJid, whatsappId, { ...co, quantity: Number(qtyInline[1]) });
        }
      }

      if (mode === 'voucher_input' && currentSession.checkout) {
        const co = currentSession.checkout;
        if (lower === 'hapus' || lower === 'clear') {
          return showCheckout(safeReplyJid, whatsappId, { ...co, voucherCode: '' });
        }
        const check = findValidVoucher(cleanText, co.kode, whatsappId);
        if (!check.valid) {
          await replyText(safeReplyJid, `⚠️ ${runtimeSetting('BOT_VOUCHER_INVALID_TEXT', DEFAULT_BOT_SETTINGS.BOT_VOUCHER_INVALID_TEXT)}`);
          return showCheckout(safeReplyJid, whatsappId, co);
        }
        await replyText(safeReplyJid, `✅ Voucher \`${check.voucher.kode}\` dipasang! Diskon *${formatRupiah(check.voucher.potongan)}*.`);
        return showCheckout(safeReplyJid, whatsappId, { ...co, voucherCode: check.voucher.kode });
      }

      if (mode === 'qty_input' && currentSession.checkout) {
        const qty = parsePositiveInt(cleanText);
        if (!qty) {
          await replyText(safeReplyJid, '⚠️ Kirim angka jumlah yang valid ya (contoh: `2`).');
          return;
        }
        return showCheckout(safeReplyJid, whatsappId, { ...currentSession.checkout, quantity: qty });
      }

      if (mode === 'saldo_confirm' && currentSession.checkout) {
        if (CONFIRM_PAYMENT_WORDS.has(lower)) {
          return executeSaldoPayment(safeReplyJid, whatsappId, buyerName, currentSession.checkout);
        }
        await replyText(safeReplyJid, 'Balas *YA* untuk konfirmasi pembayaran, atau *BATAL* untuk membatalkan.');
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
            await replyText(safeReplyJid, `⚠️ Minimal top up QRIS *${formatRupiah(MIN_QRIS_AMOUNT)}*.\nContoh: \`15000\` atau \`15k\`.`);
            return;
          }
        }
        if (chosenNominal) {
          return showTopupConfirmScreen(safeReplyJid, whatsappId, chosenNominal);
        }
      }

      if (mode === 'topup_confirm' && currentSession.topupNominal) {
        if (CONFIRM_PAYMENT_WORDS.has(lower)) {
          return startTopupQris(safeReplyJid, whatsappId, buyerName, currentSession.topupNominal, {
            sourceGroupJid: currentSession.sourceGroupJid || '',
            mentionJid: currentSession.mentionJid || '',
          });
        }
        await replyText(safeReplyJid, 'Balas *YA* untuk membuat QRIS Top Up, atau *BATAL* untuk membatalkan.');
        return;
      }

      if (mode === 'history') {
        if (lower === 'n' && currentSession.page < currentSession.totalPages) {
          return showHistory(safeReplyJid, whatsappId, currentSession.page + 1);
        }
        if (lower === 'p' && currentSession.page > 1) {
          return showHistory(safeReplyJid, whatsappId, currentSession.page - 1);
        }
        const idx = parsePositiveInt(cleanText);
        if (idx && Array.isArray(currentSession.items) && currentSession.items[idx - 1]) {
          return showHistoryDetail(safeReplyJid, whatsappId, currentSession.items[idx - 1], { showStock: false });
        }
      }

      if (mode === 'history_detail' && currentSession.selectedTransactionId) {
        if (['1', 'akun', 'data', 'lihat akun'].includes(lower)) {
          return showHistoryDetail(safeReplyJid, whatsappId, currentSession.selectedTransactionId, { showStock: true });
        }
        if (['2', 'beli', 'order', 'beli lagi'].includes(lower)) {
          const detail = db.getUserTransactionDetail(whatsappId, currentSession.selectedTransactionId);
          if (detail?.kode && detail.kode !== 'TOPUP') {
            if (groupOnlyShop) {
              const linkLine = runtimeGroupInviteUrl() ? `\n👉 Grup Resmi: ${runtimeGroupInviteUrl()}` : '';
              await replyText(safeReplyJid, `🛍️ Untuk beli lagi *${detail.nama}*, ketik \`.beli ${detail.kode}\` di *Grup Resmi* ya!${linkLine}`);
              return;
            }
            return showProductDetail(safeReplyJid, whatsappId, detail.kode);
          }
        }
        if (lower === '3') {
          const detail = db.getUserTransactionDetail(whatsappId, currentSession.selectedTransactionId);
          if (detail) {
            await replyText(safeReplyJid, formatWarrantyReport({
              detail,
              contactText: runtimeContactText(),
              formatWIB,
            }));
            return;
          }
        }
      }

      // Smart Direct Code / Search dari mode browsing mana pun (bukan hanya home)
      if (!groupOnlyShop && ['categories', 'products', 'ready', 'popular', 'flashsale', 'search'].includes(mode)) {
        if (/^[a-zA-Z0-9._-]{2,40}$/.test(cleanText) && !/^\d+$/.test(cleanText)) {
          const directProduct = db.getProductByCode(cleanText, false);
          if (directProduct) {
            return showProductDetail(safeReplyJid, whatsappId, directProduct.kode);
          }
        }
        if (cleanText.length >= 2 && cleanText.length <= 40 && !/^\d+$/.test(cleanText) && !['ya', 'ok', 'tidak', 'nggak'].includes(lower)) {
          const found = db.searchProducts(sanitizeUserText(cleanText, 40), { limit: PER_PAGE });
          if (found.length) {
            return showSearch(safeReplyJid, whatsappId, cleanText);
          }
        }
      }

      if (mode === 'home' && groupOnlyShop) {
        await replyText(safeReplyJid, '💡 Ketik `menu` untuk Menu Pribadi (Saldo/Riwayat), atau ketik `.stok` / `.menu` di *Grup Resmi* untuk belanja ya!');
        return;
      }

      await replyText(safeReplyJid, buildContextHint(mode));
    });
  }

  function stop() {
    clearInterval(sessionGcTimer);
    rateGuard.stop();
    qrisRateGuard.stop();
    cancelAbuseGuard.stop();
    groupFloodGuard.stop();
    groupUserGuard.stop();
    verifyGenGuard.stop();
    groupVerifyRemindGuard.stop();
    nonMemberReplyGuard.stop();
  }

  return {
    handleIncomingMessage,
    listPendingPaymentFlows,
    finalizeVerifiedPayment,
    handleLatePayment,
    expireVerifiedPayment,
    setPaymentVerifier,
    registerGroupSnapshot: saveGroupSnapshot,
    sendScheduledBackupToOwners,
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
