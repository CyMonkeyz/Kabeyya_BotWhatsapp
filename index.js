'use strict';

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const cron = require('node-cron');
const settings = require('./settings');
const AdminDb = require('./lib/db');
const { createShomerchClient } = require('./lib/shomerchClient');
const { createPaymentVerificationService } = require('./lib/paymentVerification');
const { createWhatsAppClient } = require('./lib/whatsappClient');
const { createWhatsAppBotEngine } = require('./lib/waBotEngine');
const { startAdminServer } = require('./admin/server');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'Database');
const BACKUP_DIR = path.join(DATA_DIR, 'Backups');
const QR_DIR = path.join(DATA_DIR, 'QR');
const LOCK_FILE = path.join(DATA_DIR, '.kabeyya.lock');
const WA_AUTH_DIR = path.isAbsolute(settings.WaAuthDir)
  ? settings.WaAuthDir
  : path.resolve(ROOT, settings.WaAuthDir || './Database/wa_auth');

function ensureDir(dir, mode = undefined) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, ...(mode ? { mode } : {}) });
  if (mode) {
    try { fs.chmodSync(dir, mode); } catch {}
  }
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function acquireInstanceLock() {
  ensureDir(DATA_DIR);
  const payload = JSON.stringify({
    pid: process.pid,
    startedAt: new Date().toISOString(),
  });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(LOCK_FILE, 'wx', 0o600);
      fs.writeSync(fd, payload);
      fs.closeSync(fd);
      return;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let existing = null;
      try {
        existing = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
      } catch {}
      if (existing && isProcessAlive(Number(existing.pid))) {
        throw new Error(
          `Instance Kabeyya Bot WhatsApp lain masih berjalan (PID ${existing.pid}). Hentikan proses lama terlebih dahulu.`
        );
      }
      try { fs.unlinkSync(LOCK_FILE); } catch {}
    }
  }
}

function releaseInstanceLock() {
  try {
    if (!fs.existsSync(LOCK_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
    if (Number(raw?.pid) === process.pid) {
      fs.unlinkSync(LOCK_FILE);
    }
  } catch {}
}

function cleanupOldBackups() {
  const retentionDays = Math.max(1, Number(process.env.BACKUP_RETENTION_DAYS || 14));
  const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  if (!fs.existsSync(BACKUP_DIR)) return;
  for (const name of fs.readdirSync(BACKUP_DIR)) {
    const full = path.join(BACKUP_DIR, name);
    try {
      const stat = fs.statSync(full);
      if (stat.isFile() && stat.mtimeMs < cutoffMs) {
        fs.unlinkSync(full);
      }
    } catch {}
  }
}

function cleanupStaleQrFiles(maxAgeMs = 2 * 60 * 60 * 1000) {
  if (!fs.existsSync(QR_DIR)) return;
  const cutoff = Date.now() - maxAgeMs;
  for (const name of fs.readdirSync(QR_DIR)) {
    const full = path.join(QR_DIR, name);
    try {
      const stat = fs.statSync(full);
      if (stat.isFile() && stat.mtimeMs < cutoff) {
        fs.unlinkSync(full);
      }
    } catch {}
  }
}

async function main() {
  acquireInstanceLock();
  ensureDir(DATA_DIR);
  ensureDir(BACKUP_DIR, 0o700);
  ensureDir(QR_DIR, 0o700);
  ensureDir(WA_AUTH_DIR, 0o700);
  cleanupStaleQrFiles();

  const shomerchClient = createShomerchClient({
    baseUrl: settings.Shomerch.BaseUrl,
    apiKey: settings.Shomerch.ApiKey,
    webhookSecret: settings.Shomerch.WebhookSecret,
    qrExpiresIn: settings.Shomerch.QrExpiresIn,
  });

  let engine = null;
  let adminServer = null;
  let sweepPaymentsFn = null;
  let groupWarmupTimer = null;

  const waClient = createWhatsAppClient({
    authDir: WA_AUTH_DIR,
    qrImagePath: path.join(DATA_DIR, 'wa_qr.png'),
    pairingPhone: settings.WaPairingPhone,
    logLevel: settings.WaLogLevel,
    botName: settings.NamaBot,
    allowSelfChat: settings.WaAllowSelfChat,
    debug: settings.WaDebug,
    humanPace: settings.WaHumanPace,
    resolveSavedJid: (whatsappId) => AdminDb.getUserJid(whatsappId),
    resolveLidToWhatsappId: (lid) => AdminDb.findWhatsappIdByLid(lid),
    resolveUserRecord: (whatsappId) => AdminDb.getUserByWhatsappId(whatsappId),
    onLidMapped: (whatsappId, lid) => AdminDb.linkUserLid(whatsappId, lid),
    onGroupMembersSynced: (groupJid, tokens) => AdminDb.replaceGroupMembers(groupJid, tokens),
    onGroupMembersDelta: ({ groupJid, action, tokens }) => {
      if (action === 'remove') AdminDb.removeGroupMemberTokens(groupJid, tokens);
      else AdminDb.addGroupMemberTokens(groupJid, tokens);
    },
    isPersistedGroupMember: (groupJids, tokens) => AdminDb.isPersistedGroupMember(groupJids, tokens),
    onMessage: async (msg) => {
      if (engine) await engine.handleIncomingMessage(msg);
    },
    onConnectionChange: ({ connected }) => {
      if (groupWarmupTimer) {
        clearTimeout(groupWarmupTimer);
        groupWarmupTimer = null;
      }
      if (connected) {
        // Begitu WhatsApp tersambung, sweep pembayaran pending & jadwalkan warmup grup setelah 5 detik (beri waktu Signal sync selesai).
        if (typeof sweepPaymentsFn === 'function') {
          sweepPaymentsFn().catch(() => {});
        }
        groupWarmupTimer = setTimeout(async () => {
          groupWarmupTimer = null;
          const allowedGroups = AdminDb.listAllowedGroups();
          for (const gJid of allowedGroups) {
            if (!waClient.isConnected()) break;
            await waClient.refreshGroupMembers(gJid, { force: true }).catch(() => {});
          }
        }, 5_000);
        groupWarmupTimer.unref?.();
      }
    },
    logger: console,
  });

  engine = createWhatsAppBotEngine({
    db: AdminDb,
    waClient,
    shomerchClient,
    settings,
    dataDir: DATA_DIR,
    rootDir: ROOT,
    isDatabaseReady: () => !(adminServer?.databaseHealth?.isMaintenance?.()),
    logger: console,
  });

  const paymentVerifier = createPaymentVerificationService({
    shomerchClient,
    listPendingFlows: () => engine.listPendingPaymentFlows(),
    getPendingFlow: (flowType, whatsappId) => AdminDb.getPendingFlow(flowType, whatsappId),
    finalizeFlow: (flow, meta) => engine.finalizeVerifiedPayment(flow, meta),
    expireFlow: (flow, meta) => engine.expireVerifiedPayment(flow, meta),
    findClosedFlow: (refId) => AdminDb.findClosedPaymentFlow(refId),
    handleLatePayment: (closedFlow, meta) => engine.handleLatePayment(closedFlow, meta),
    claimWebhookEventId: (eventId, meta) => AdminDb.claimWebhookEventId(eventId, meta),
    isProviderUsed: (providerRef) => Boolean(
      AdminDb.db.prepare('SELECT 1 FROM mutasi_used WHERE key = ?').get(String(providerRef || ''))
    ),
    manualCooldownMs: 3_000,
    graceMs: 180_000,
    logger: console,
  });

  engine.setPaymentVerifier(paymentVerifier);

  adminServer = startAdminServer({
    bot: waClient,
    shomerchClient,
    onShomerchWebhook: (payload, meta) => paymentVerifier.handleWebhookEvent(payload, meta),
    onGroupRestockPosted: (sent, snapshot) => engine.registerGroupSnapshot(sent, snapshot),
  });

  let isShuttingDown = false;
  let paymentPollRunning = false;

  async function sweepPayments() {
    if (paymentPollRunning || isShuttingDown) return;
    paymentPollRunning = true;
    try {
      AdminDb.cleanupExpiredOrderReservations();
      AdminDb.cleanupExpiredVoucherReservations();
      AdminDb.cleanupExpiredFlashSaleReservations();
      await paymentVerifier.sweepPending();
    } catch (err) {
      console.error('[SHOMERCH] Sweep error:', err?.message || err);
    } finally {
      paymentPollRunning = false;
    }
  }
  sweepPaymentsFn = sweepPayments;

  const pollIntervalMs = shomerchClient.hasWebhookSecret()
    ? settings.Shomerch.WebhookBackupPollMs
    : settings.Shomerch.PollIntervalMs;
  const paymentTimer = setInterval(() => { sweepPayments().catch(() => {}); }, pollIntervalMs);
  paymentTimer.unref?.();

  const qrCleanupTimer = setInterval(() => {
    try { cleanupStaleQrFiles(); } catch {}
  }, 60 * 60 * 1000);
  qrCleanupTimer.unref?.();

  const backupHours = Math.max(1, Math.min(24, Number(settings.JamBackup || 6)));
  const backupCronExpr = backupHours >= 24 ? '0 3 * * *' : `0 */${backupHours} * * *`;
  const backupTask = cron.schedule(backupCronExpr, async () => {
    if (isShuttingDown) return;
    try {
      const file = await AdminDb.backupDatabase(BACKUP_DIR);
      cleanupOldBackups();
      console.log(`[Backup] SQLite tersimpan: ${path.basename(file)}`);
      const dmRes = await engine?.sendScheduledBackupToOwners?.(file).catch((err) => {
        console.warn('[Backup] Gagal kirim backup ke DM Owner:', err?.message || err);
        return null;
      });
      if (dmRes && dmRes.sent > 0) {
        console.log(`[Backup] Terkirim ke DM ${dmRes.sent}/${dmRes.totalOwners} Owner.`);
      }
    } catch (err) {
      console.error('[Backup] Gagal membuat backup otomatis:', err?.message || err);
    }
  });

  let shutdownPromise = null;
  async function gracefulShutdown(signal, exitCode = 0) {
    if (shutdownPromise) return shutdownPromise;
    isShuttingDown = true;
    console.log(`[Shutdown] Menerima ${signal}, menutup layanan dengan aman...`);
    shutdownPromise = (async () => {
      if (groupWarmupTimer) clearTimeout(groupWarmupTimer);
      clearInterval(paymentTimer);
      clearInterval(qrCleanupTimer);
      try { backupTask.stop(); } catch {}
      try { engine?.stop?.(); } catch {}
      try { await waClient.stop(); } catch {}
      try { await adminServer.close(); } catch {}
      try { AdminDb.db.close(); } catch {}
      releaseInstanceLock();
      process.exit(exitCode);
    })();
    setTimeout(() => {
      releaseInstanceLock();
      process.exit(exitCode || 1);
    }, 15_000).unref?.();
    return shutdownPromise;
  }

  process.on('SIGINT', () => gracefulShutdown('SIGINT', 0));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM', 0));
  process.on('unhandledRejection', (err) => {
    console.error('[Process] Unhandled rejection:', err?.stack || err);
  });
  process.on('uncaughtException', (err) => {
    console.error('[Process] Uncaught exception:', err?.stack || err);
    gracefulShutdown('uncaughtException', 1);
  });

  console.log(`[Startup] ${settings.NamaBot} (WhatsApp Baileys) dimulai...`);
  if (!settings.OwnerPhones.length) {
    console.warn('[Startup] Peringatan: OWNER_PHONES belum diisi di .env.');
  }
  if (!shomerchClient.isConfigured()) {
    console.warn('[Startup] Peringatan: SHOMERCH_API_KEY belum diisi di .env (pembayaran QRIS belum aktif).');
  }
  if (process.env.NODE_ENV === 'production') {
    if (!process.env.CREDENTIAL_ENCRYPTION_KEY) {
      console.warn('[Startup] Peringatan: CREDENTIAL_ENCRYPTION_KEY belum diset di .env (disarankan diset terpisah dari ADMIN_SESSION_SECRET).');
    }
    if (process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.length < 8) {
      console.warn('[Startup] Peringatan: ADMIN_PASSWORD terlalu pendek (< 8 karakter). Gunakan password yang kuat!');
    }
  }

  await waClient.start();
}

main().catch((err) => {
  console.error('[Startup] Fatal error:', err?.message || err);
  releaseInstanceLock();
  process.exit(1);
});
