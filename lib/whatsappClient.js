'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pino = require('pino');
const QRCode = require('qrcode');
const {
  extractSenderIdentity,
  isGroupJid,
  isLidJid,
  isPnJid,
  isStatusOrBroadcastJid,
  normalizeWhatsappId,
  stripJidDevice,
  toTargetJid,
} = require('./waJid');

function unwrapMessageContent(message) {
  if (!message || typeof message !== 'object') return null;
  let current = message;
  for (let depth = 0; depth < 8; depth += 1) {
    if (current.ephemeralMessage?.message) {
      current = current.ephemeralMessage.message;
      continue;
    }
    if (current.viewOnceMessage?.message) {
      current = current.viewOnceMessage.message;
      continue;
    }
    if (current.viewOnceMessageV2?.message) {
      current = current.viewOnceMessageV2.message;
      continue;
    }
    if (current.viewOnceMessageV2Extension?.message) {
      current = current.viewOnceMessageV2Extension.message;
      continue;
    }
    if (current.documentWithCaptionMessage?.message) {
      current = current.documentWithCaptionMessage.message;
      continue;
    }
    if (current.editedMessage?.message?.protocolMessage?.editedMessage) {
      current = current.editedMessage.message.protocolMessage.editedMessage;
      continue;
    }
    if (current.editedMessage?.message) {
      current = current.editedMessage.message;
      continue;
    }
    if (current.associatedChildMessage?.message) {
      current = current.associatedChildMessage.message;
      continue;
    }
    if (current.deviceSentMessage?.message) {
      current = current.deviceSentMessage.message;
      continue;
    }
    break;
  }
  return current;
}

function extractMessageText(waMsg, normalizeFn = null) {
  const rawMessage = waMsg?.message;
  if (!rawMessage || typeof rawMessage !== 'object') return '';
  let content = null;
  if (typeof normalizeFn === 'function') {
    try {
      content = normalizeFn(rawMessage);
    } catch {
      content = null;
    }
  }
  content = unwrapMessageContent(content || rawMessage);
  if (!content) return '';
  if (typeof content.conversation === 'string') return content.conversation;
  if (typeof content.extendedTextMessage?.text === 'string') return content.extendedTextMessage.text;
  if (typeof content.imageMessage?.caption === 'string') return content.imageMessage.caption;
  if (typeof content.videoMessage?.caption === 'string') return content.videoMessage.caption;
  if (typeof content.documentMessage?.caption === 'string') return content.documentMessage.caption;
  if (typeof content.buttonsResponseMessage?.selectedDisplayText === 'string') {
    return content.buttonsResponseMessage.selectedDisplayText;
  }
  if (typeof content.buttonsResponseMessage?.selectedButtonId === 'string') {
    return content.buttonsResponseMessage.selectedButtonId;
  }
  if (typeof content.listResponseMessage?.singleSelectReply?.selectedRowId === 'string') {
    return content.listResponseMessage.singleSelectReply.selectedRowId;
  }
  if (typeof content.listResponseMessage?.title === 'string') {
    return content.listResponseMessage.title;
  }
  if (typeof content.templateButtonReplyMessage?.selectedDisplayText === 'string') {
    return content.templateButtonReplyMessage.selectedDisplayText;
  }
  return '';
}

function parseMessageTimestamp(rawTs) {
  if (rawTs === null || rawTs === undefined) return 0;
  if (typeof rawTs === 'number') {
    return Number.isFinite(rawTs) && rawTs > 0 ? Math.floor(rawTs) : 0;
  }
  if (typeof rawTs === 'bigint') {
    const num = Number(rawTs);
    return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
  }
  if (typeof rawTs === 'object') {
    if (typeof rawTs.toNumber === 'function') {
      const num = rawTs.toNumber();
      return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
    }
    if (typeof rawTs.low === 'number') {
      const low = rawTs.low >>> 0;
      const high = Number(rawTs.high || 0);
      const num = high * 4294967296 + low;
      return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
    }
  }
  const num = Number(rawTs);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
}

function formatPairingCode(code = '') {
  const clean = String(code || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  if (clean.length === 8) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return clean || String(code || '').trim();
}

function validatePairingPhone(rawPhone = '') {
  const digits = String(rawPhone || '').replace(/[^0-9]/g, '');
  if (!digits) return { valid: false, phone: '', reason: 'EMPTY' };
  const normalized = digits.startsWith('0') ? `62${digits.slice(1)}` : digits;
  if (normalized.length < 10 || normalized.length > 15) {
    return { valid: false, phone: normalized, reason: 'INVALID_LENGTH' };
  }
  return { valid: true, phone: normalized, reason: null };
}

function isStaleUnregisteredCreds(creds) {
  if (!creds || typeof creds !== 'object') return false;
  if (creds.registered === true) return false;
  return Boolean(creds.me || creds.pairingCode);
}

function cleanAuthDirectoryContents(authDir) {
  if (!authDir || !fs.existsSync(authDir)) return;
  for (const entry of fs.readdirSync(authDir)) {
    const fullPath = path.join(authDir, entry);
    try {
      fs.rmSync(fullPath, { recursive: true, force: true });
    } catch {}
  }
}

function backupCredsFile(authDir) {
  if (!authDir) return false;
  const credsPath = path.join(authDir, 'creds.json');
  const backupPath = path.join(authDir, 'creds.json.bak');
  const tmpPath = path.join(authDir, 'creds.json.bak.tmp');
  try {
    if (!fs.existsSync(credsPath)) return false;
    const raw = fs.readFileSync(credsPath, 'utf8');
    if (!raw || raw.trim().length < 20) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.registered !== true) return false;
    fs.writeFileSync(tmpPath, raw, { mode: 0o600 });
    fs.renameSync(tmpPath, backupPath);
    return true;
  } catch {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    return false;
  }
}

function restoreCredsBackupIfNeeded(authDir, logger = console) {
  if (!authDir) return false;
  const credsPath = path.join(authDir, 'creds.json');
  const backupPath = path.join(authDir, 'creds.json.bak');
  if (!fs.existsSync(backupPath)) return false;

  let credsValid = false;
  if (fs.existsSync(credsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
      credsValid = Boolean(parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0);
    } catch {
      credsValid = false;
    }
  }
  if (credsValid) return false;

  try {
    const bakRaw = fs.readFileSync(backupPath, 'utf8');
    const bakParsed = JSON.parse(bakRaw);
    if (bakParsed && typeof bakParsed === 'object' && bakParsed.registered === true) {
      fs.writeFileSync(credsPath, bakRaw, { mode: 0o600 });
      logger?.warn?.('[WhatsApp] creds.json rusak/kosong — berhasil dipulihkan otomatis dari creds.json.bak!');
      return true;
    }
  } catch {}
  return false;
}

function extractDisconnectDetail(lastDisconnect) {
  const err = lastDisconnect?.error || null;
  const statusCode = err?.output?.statusCode ?? err?.statusCode ?? null;
  const message = String(err?.message || '').trim();
  const data = err?.data || null;
  const dataTag = String(data?.tag || '').toLowerCase();
  const dataType = String(data?.attrs?.type || data?.type || '').toLowerCase();
  const dataReason = String(data?.attrs?.reason || data?.reason || '').toLowerCase();
  const combined = `${message} ${dataTag} ${dataType} ${dataReason}`.toLowerCase();
  const isDeviceRemoved = combined.includes('device_removed') || dataType === 'device_removed';
  return {
    statusCode,
    message,
    dataType,
    dataReason,
    isDeviceRemoved,
  };
}

function cleanStaleAuthIfNeeded(authDir, logger = console) {
  restoreCredsBackupIfNeeded(authDir, logger);
  const credsPath = path.join(authDir, 'creds.json');
  if (!fs.existsSync(credsPath)) {
    return { cleaned: false, reason: 'missing' };
  }
  try {
    const raw = fs.readFileSync(credsPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (isStaleUnregisteredCreds(parsed)) {
      cleanAuthDirectoryContents(authDir);
      logger?.warn?.(
        '[WhatsApp] Ditemukan sesi pairing setengah jadi (belum selesai ditautkan). Membersihkan sesi lama secara otomatis agar QR/Pairing Code dapat dimulai dari awal...'
      );
      return { cleaned: true, reason: 'unregistered_stale' };
    }
    return { cleaned: false, reason: 'ok' };
  } catch {
    if (restoreCredsBackupIfNeeded(authDir, logger)) {
      return { cleaned: false, reason: 'restored_from_backup' };
    }
    cleanAuthDirectoryContents(authDir);
    logger?.warn?.(
      '[WhatsApp] File creds.json rusak/tidak terbaca. Membersihkan folder sesi otomatis untuk pairing ulang...'
    );
    return { cleaned: true, reason: 'corrupt_creds' };
  }
}

function createMessageDeduper(maxSize = 2000) {
  const seen = new Set();
  return {
    isDuplicate(id) {
      const key = String(id || '').trim();
      if (!key) return false;
      if (seen.has(key)) return true;
      seen.add(key);
      if (seen.size > maxSize) {
        const oldest = seen.values().next().value;
        seen.delete(oldest);
      }
      return false;
    },
  };
}

function createSentMessageStore(maxMessages = 500, maxIds = 2000) {
  const byFullKey = new Map();
  const byId = new Map();
  const sentIds = new Set();

  function rememberId(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return;
    sentIds.add(cleanId);
    if (sentIds.size > maxIds) {
      const oldest = sentIds.values().next().value;
      sentIds.delete(oldest);
    }
  }

  function saveMessage(key, message) {
    const id = String(key?.id || '').trim();
    if (!id) return;
    rememberId(id);
    if (!message || typeof message !== 'object') return;
    const remoteJid = stripJidDevice(key?.remoteJid || '');
    const fullKey = remoteJid ? `${remoteJid}:${id}` : id;
    if (byFullKey.has(fullKey)) byFullKey.delete(fullKey);
    byFullKey.set(fullKey, message);
    if (byId.has(id)) byId.delete(id);
    byId.set(id, message);

    if (byFullKey.size > maxMessages) {
      const oldestKey = byFullKey.keys().next().value;
      byFullKey.delete(oldestKey);
    }
    if (byId.size > maxMessages) {
      const oldestId = byId.keys().next().value;
      byId.delete(oldestId);
    }
  }

  function getMessage(key) {
    const id = String(key?.id || '').trim();
    if (!id) return undefined;
    const remoteJid = stripJidDevice(key?.remoteJid || '');
    if (remoteJid) {
      const found = byFullKey.get(`${remoteJid}:${id}`);
      if (found) return found;
    }
    return byId.get(id);
  }

  function hasSentId(id) {
    const cleanId = String(id || '').trim();
    return Boolean(cleanId && sentIds.has(cleanId));
  }

  return {
    rememberId,
    saveMessage,
    getMessage,
    hasSentId,
  };
}

function createOutgoingPacer({
  enabled = true,
  minGapMs = 900,
  jitterMs = 600,
  typingDelayMs = 350,
  typingJitterMs = 250,
  sleepFn = null,
} = {}) {
  const sleep = typeof sleepFn === 'function'
    ? sleepFn
    : (ms) => new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
    });
  let queue = Promise.resolve();
  let lastSentAt = 0;

  function randomExtra(maxMs) {
    const cap = Math.max(0, Math.floor(Number(maxMs || 0)));
    if (cap <= 0) return 0;
    return crypto.randomInt(0, cap + 1);
  }

  function schedule(taskFn, { typingJid = '', sendPresence = null, skipTyping = false } = {}) {
    if (!enabled) {
      return Promise.resolve().then(taskFn);
    }
    const run = queue.then(async () => {
      const gap = Math.max(0, Number(minGapMs || 0)) + randomExtra(jitterMs);
      if (lastSentAt > 0 && gap > 0) {
        const elapsed = Date.now() - lastSentAt;
        if (elapsed < gap) {
          await sleep(gap - elapsed);
        }
      }

      const useTyping = Boolean(
        !skipTyping
        && typingJid
        && typeof sendPresence === 'function'
        && Number(typingDelayMs || 0) > 0
      );
      if (useTyping) {
        try { await sendPresence('composing', typingJid); } catch {}
        await sleep(Math.max(0, Number(typingDelayMs || 0)) + randomExtra(typingJitterMs));
      }

      try {
        const res = await taskFn();
        lastSentAt = Date.now();
        return res;
      } finally {
        if (useTyping) {
          Promise.resolve(sendPresence('paused', typingJid)).catch(() => {});
        }
      }
    });

    queue = run.then(() => {}, () => {});
    return run;
  }

  return { schedule };
}

function generateBotMessageId() {
  return `3EB0${crypto.randomBytes(9).toString('hex').toUpperCase()}`;
}

function isSelfChatMessage(waMsg, sockUser) {
  const key = waMsg?.key || {};
  const remoteJid = stripJidDevice(key.remoteJid || '');
  if (!remoteJid || isGroupJid(remoteJid)) return false;

  const ownCandidates = [sockUser?.id, sockUser?.lid]
    .map((j) => normalizeWhatsappId(stripJidDevice(j || '')))
    .filter(Boolean);
  if (!ownCandidates.length) return false;
  const ownSet = new Set(ownCandidates);

  const remoteCandidates = [key.remoteJid, key.remoteJidAlt]
    .map((j) => normalizeWhatsappId(stripJidDevice(j || '')))
    .filter(Boolean);

  return remoteCandidates.some((id) => ownSet.has(id));
}

function resolveBrowserTuple(Browsers) {
  if (Browsers && typeof Browsers.ubuntu === 'function') {
    return Browsers.ubuntu('Chrome');
  }
  return ['Ubuntu', 'Chrome', '22.04.4'];
}

function createWhatsAppClient({
  authDir = path.resolve(process.cwd(), 'Database', 'wa_auth'),
  qrImagePath = path.resolve(path.dirname(authDir), 'wa_qr.png'),
  pairingPhone = '',
  logLevel = 'silent',
  botName = 'Kabeyya Auto Order',
  allowSelfChat = false,
  debug = false,
  humanPace = true,
  minSendGapMs = 900,
  sendJitterMs = 600,
  typingDelayMs = 350,
  resolveSavedJid = () => null,
  resolveLidToWhatsappId = () => null,
  resolveUserRecord = () => null,
  onLidMapped = () => {},
  onGroupMembersSynced = () => {},
  onGroupMembersDelta = () => {},
  isPersistedGroupMember = () => false,
  onMessage = null,
  onConnectionChange = null,
  logger = console,
} = {}) {
  let sock = null;
  let started = false;
  let stopping = false;
  let connected = false;
  let reconnectTimer = null;
  let pairingTimer = null;
  let reconnectAttempts = 0;
  let unregisteredResetCount = 0;
  let transient401Count = 0;
  let qrCount = 0;
  let pairingRequested = false;
  let baileysModule = null;
  let credsWriteQueue = Promise.resolve();
  const outgoingPacer = createOutgoingPacer({
    enabled: Boolean(humanPace),
    minGapMs: minSendGapMs,
    jitterMs: sendJitterMs,
    typingDelayMs,
  });
  const lidCache = new Map(); // cleanLid -> pnDigits
  const pnToLidCache = new Map(); // pnDigits -> cleanLid
  const groupParticipantsCache = new Map(); // groupJid -> { members: Set<string>, participantCount: number, fetchedAt: number, lastForceAt: number }
  const groupMetadataStore = new Map(); // groupJid -> { meta, fetchedAt }
  const groupForbiddenBackoff = new Map(); // groupJid -> untilMs
  const GROUP_CACHE_TTL_MS = 5 * 60 * 1000;
  const GROUP_FORCE_REFRESH_COOLDOWN_MS = 8_000;
  const GROUP_FORBIDDEN_BACKOFF_MS = 10 * 60 * 1000;
  const deduper = createMessageDeduper(2000);
  const sentStore = createSentMessageStore(500, 2000);
  const startedAtSec = Math.floor(Date.now() / 1000);

  function debugLog(...args) {
    if (debug) logger.log('[WhatsApp:Debug]', ...args);
  }

  function ensureAuthDir() {
    if (!fs.existsSync(authDir)) fs.mkdirSync(authDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(authDir, 0o700); } catch {}
  }

  function removeQrImageFile() {
    if (!qrImagePath) return;
    try {
      if (fs.existsSync(qrImagePath)) fs.unlinkSync(qrImagePath);
    } catch {}
  }

  function clearPairingTimer() {
    if (pairingTimer) {
      clearTimeout(pairingTimer);
      pairingTimer = null;
    }
  }

  function detachSocket(targetSock) {
    if (!targetSock) return;
    try {
      targetSock.ev?.removeAllListeners?.('creds.update');
      targetSock.ev?.removeAllListeners?.('contacts.upsert');
      targetSock.ev?.removeAllListeners?.('contacts.update');
      targetSock.ev?.removeAllListeners?.('lid-mapping.update');
      targetSock.ev?.removeAllListeners?.('groups.upsert');
      targetSock.ev?.removeAllListeners?.('group-participants.update');
      targetSock.ev?.removeAllListeners?.('connection.update');
      targetSock.ev?.removeAllListeners?.('messages.upsert');
    } catch {}
    try {
      targetSock.end?.(undefined);
    } catch {}
  }

  function rememberLidMapping(lidRaw, pnRaw) {
    const cleanLid = String(lidRaw || '').trim().replace(/^lid:/i, '').split(':')[0].replace(/@lid$/i, '');
    const waId = normalizeWhatsappId(pnRaw);
    if (!cleanLid || !waId || waId.startsWith('lid:')) return;
    lidCache.set(cleanLid, waId);
    pnToLidCache.set(waId, cleanLid);
    try { onLidMapped(waId, cleanLid); } catch {}
  }

  function lookupLidMapping(lidRaw) {
    const cleanLid = String(lidRaw || '').trim().replace(/^lid:/i, '').split(':')[0].replace(/@lid$/i, '');
    if (!cleanLid) return null;
    if (lidCache.has(cleanLid)) return lidCache.get(cleanLid);
    try {
      const found = resolveLidToWhatsappId(cleanLid);
      if (found) {
        lidCache.set(cleanLid, found);
        pnToLidCache.set(found, cleanLid);
        return found;
      }
    } catch {}
    return null;
  }

  function lookupPnToLid(pnRaw) {
    const waId = normalizeWhatsappId(pnRaw);
    if (!waId || waId.startsWith('lid:')) return null;
    if (pnToLidCache.has(waId)) return pnToLidCache.get(waId);
    try {
      const rec = resolveUserRecord(waId);
      const savedLid = String(rec?.lid || '').trim().replace(/^lid:/i, '').split(':')[0].replace(/@lid$/i, '');
      if (savedLid) {
        pnToLidCache.set(waId, savedLid);
        lidCache.set(savedLid, waId);
        return savedLid;
      }
    } catch {}
    return null;
  }

  async function loadBaileys() {
    if (!baileysModule) {
      baileysModule = await import('@whiskeysockets/baileys');
    }
    return baileysModule;
  }

  function resolveJid(target) {
    const raw = String(target || '').trim();
    if (!raw) return '';
    if (raw.includes('@')) return raw;
    const saved = typeof resolveSavedJid === 'function' ? resolveSavedJid(raw) : null;
    return toTargetJid(raw, saved || '');
  }

  async function saveQrImageFile(qr) {
    if (!qrImagePath || !qr) return false;
    try {
      const parentDir = path.dirname(qrImagePath);
      if (!fs.existsSync(parentDir)) fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
      await QRCode.toFile(qrImagePath, qr, {
        type: 'png',
        width: 360,
        margin: 4,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#000000',
          light: '#FFFFFF',
        },
      });
      try { fs.chmodSync(qrImagePath, 0o600); } catch {}
      return true;
    } catch (err) {
      debugLog('Gagal menyimpan file QR PNG:', err?.message || err);
      return false;
    }
  }

  async function printTerminalQr(qr) {
    qrCount += 1;
    const savedPng = await saveQrImageFile(qr);
    try {
      const rendered = await QRCode.toString(qr, {
        type: 'terminal',
        small: true,
        errorCorrectionLevel: 'M',
      });
      const compact = `${rendered.replace(/(?:\r?\n(?:\x1b\[[0-9;]*m)*)+$/, '')}\x1b[0m`;
      logger.log(`[WhatsApp] Scan QR #${qrCount} (WhatsApp HP -> Perangkat Tertaut -> Tautkan Perangkat):`);
      logger.log(compact);
    } catch {
      logger.log(`[WhatsApp] QR #${qrCount} siap (panjang ${String(qr || '').length} karakter).`);
    }
    if (savedPng) {
      logger.log(`[WhatsApp] Jika QR di terminal susah di-scan, klik & buka file gambar: ${qrImagePath}`);
    }
  }

  function scheduleReconnect(reasonCode, { immediate = false, delayMs: explicitDelayMs = null } = {}) {
    if (stopping || reconnectTimer) return;
    let delayMs;
    if (explicitDelayMs !== null) {
      delayMs = explicitDelayMs;
    } else if (immediate) {
      reconnectAttempts = 0;
      delayMs = 1_200;
    } else {
      reconnectAttempts += 1;
      delayMs = Math.min(30_000, 2_500 * Math.min(reconnectAttempts, 8));
    }
    if (immediate) {
      logger.log(`[WhatsApp] Pairing diterima (kode=${reasonCode}). Menyambung ulang otomatis...`);
    } else {
      logger.warn(
        `[WhatsApp] Terputus (kode=${reasonCode ?? 'unknown'}). Menyambung ulang dalam ${Math.max(1, Math.round(delayMs / 1000))} detik...`
      );
    }
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      credsWriteQueue
        .catch(() => {})
        .then(() => connectSocket())
        .catch((err) => {
          logger.error('[WhatsApp] Gagal menyambung ulang:', err?.message || err);
          scheduleReconnect('retry_error');
        });
    }, delayMs);
    reconnectTimer.unref?.();
  }

  async function getCachedGroupMetadata(jid) {
    const cleanGroup = stripJidDevice(jid || '');
    if (!cleanGroup || !cleanGroup.endsWith('@g.us')) return undefined;
    const cached = groupMetadataStore.get(cleanGroup);
    if (cached && Date.now() - cached.fetchedAt < GROUP_CACHE_TTL_MS) {
      return cached.meta;
    }
    return undefined;
  }

  async function connectSocket() {
    if (stopping) return;
    ensureAuthDir();
    cleanStaleAuthIfNeeded(authDir, logger);

    const baileys = await loadBaileys();
    const makeWASocket = baileys.makeWASocket || baileys.default;
    const {
      useMultiFileAuthState,
      DisconnectReason,
      fetchLatestWaWebVersion,
      fetchLatestBaileysVersion,
      makeCacheableSignalKeyStore,
      normalizeMessageContent,
      Browsers,
    } = baileys;

    const { state, saveCreds } = await useMultiFileAuthState(authDir);

    let version;
    try {
      const fetchOptions = typeof AbortSignal?.timeout === 'function'
        ? { signal: AbortSignal.timeout(5_000) }
        : {};
      if (typeof fetchLatestWaWebVersion === 'function') {
        const latest = await fetchLatestWaWebVersion(fetchOptions);
        version = latest?.version;
        debugLog('WA Web version:', JSON.stringify(version), 'isLatest=', latest?.isLatest);
      } else if (typeof fetchLatestBaileysVersion === 'function') {
        const latest = await fetchLatestBaileysVersion();
        version = latest?.version;
      }
    } catch (err) {
      logger.warn('[WhatsApp] Gagal mengambil versi WA Web terbaru, memakai default Baileys:', err?.message || err);
    }

    if (sock) {
      detachSocket(sock);
      sock = null;
    }

    clearPairingTimer();
    const pinoLogger = pino({ level: logLevel || 'silent' });
    pairingRequested = false;
    qrCount = 0;

    const browserTuple = resolveBrowserTuple(Browsers);
    debugLog('Inisialisasi socket dengan browser:', JSON.stringify(browserTuple), 'botName:', botName);

    const socket = makeWASocket({
      ...(version ? { version } : {}),
      logger: pinoLogger,
      printQRInTerminal: false,
      browser: browserTuple,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, pinoLogger),
      },
      getMessage: async (key) => sentStore.getMessage(key),
      cachedGroupMetadata: getCachedGroupMetadata,
      keepAliveIntervalMs: 25_000,
      connectTimeoutMs: 30_000,
      defaultQueryTimeoutMs: 30_000,
      retryRequestDelayMs: 500,
      emitOwnEvents: false,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
    });

    sock = socket;
    const saveCredsSerialized = () => {
      credsWriteQueue = credsWriteQueue
        .catch(() => {})
        .then(async () => {
          await saveCreds();
          if (state.creds?.registered === true) {
            backupCredsFile(authDir);
          }
        })
        .catch((err) => {
          logger.warn?.('[WhatsApp] Gagal menyimpan creds.json:', err?.message || err);
        });
    };
    socket.ev.on('creds.update', saveCredsSerialized);

    const ingestContactLid = (c) => {
      if (!c) return;
      if (c.lid && c.id && isPnJid(c.id)) {
        rememberLidMapping(c.lid, c.id);
      } else if (c.phoneNumber && c.id && isLidJid(c.id)) {
        rememberLidMapping(c.id, c.phoneNumber);
      } else if (c.lid && c.phoneNumber) {
        rememberLidMapping(c.lid, c.phoneNumber);
      }
    };

    // Tangkap pemetaan LID <-> PN dari sinkronisasi kontak & LID mapping Baileys v7
    socket.ev.on('contacts.upsert', (contacts) => {
      for (const c of Array.isArray(contacts) ? contacts : []) ingestContactLid(c);
    });
    socket.ev.on('contacts.update', (contacts) => {
      for (const c of Array.isArray(contacts) ? contacts : []) ingestContactLid(c);
    });
    socket.ev.on('lid-mapping.update', (mapping) => {
      if (!mapping) return;
      const entries = Array.isArray(mapping) ? mapping : [mapping];
      for (const item of entries) {
        if (item?.lid && item?.pn) rememberLidMapping(item.lid, item.pn);
      }
    });

    // Saat bot baru masuk ke grup, langsung simpan peserta & metadata grupnya
    socket.ev.on('groups.upsert', (groups) => {
      for (const meta of Array.isArray(groups) ? groups : []) {
        const gJid = stripJidDevice(meta?.id || '');
        if (!gJid || !gJid.endsWith('@g.us') || !Array.isArray(meta?.participants)) continue;
        const nowMs = Date.now();
        groupMetadataStore.set(gJid, { meta, fetchedAt: nowMs });
        groupForbiddenBackoff.delete(gJid);
        const members = new Set();
        for (const p of meta.participants) {
          for (const tok of collectParticipantTokens(p)) members.add(tok);
        }
        groupParticipantsCache.set(gJid, {
          members,
          participantCount: meta.participants.length,
          fetchedAt: nowMs,
          lastForceAt: nowMs,
        });
        try { onGroupMembersSynced(gJid, Array.from(members)); } catch {}
      }
    });

    // Sinkronkan cache & SQLite member grup real-time saat ada anggota masuk/keluar/dikick
    socket.ev.on('group-participants.update', ({ id, participants, action } = {}) => {
      const groupJid = stripJidDevice(id || '');
      if (!groupJid || !groupJid.endsWith('@g.us')) return;
      const list = Array.isArray(participants) ? participants : [];
      const deltaTokens = new Set();
      for (const p of list) {
        for (const tok of collectParticipantTokens(p)) deltaTokens.add(tok);
      }
      const entry = groupParticipantsCache.get(groupJid);
      if (action === 'add') {
        if (entry) {
          for (const tok of deltaTokens) entry.members.add(tok);
          entry.participantCount = Math.max(Number(entry.participantCount || 0) + list.length, entry.members.size);
        } else {
          // Cache belum hangat -> segera tarik metadata penuh agar tidak terlewat!
          refreshGroupMembers(groupJid, { force: true }).catch(() => {});
        }
        if (deltaTokens.size) {
          try { onGroupMembersDelta({ groupJid, action: 'add', tokens: Array.from(deltaTokens) }); } catch {}
        }
      } else if (action === 'remove') {
        if (entry) {
          for (const tok of deltaTokens) entry.members.delete(tok);
          entry.participantCount = Math.max(0, Number(entry.participantCount || 0) - list.length);
        }
        if (deltaTokens.size) {
          try { onGroupMembersDelta({ groupJid, action: 'remove', tokens: Array.from(deltaTokens) }); } catch {}
        }
      }
    });

    socket.ev.on('connection.update', async (update) => {
      if (socket !== sock) return;
      const { connection, lastDisconnect, qr } = update || {};
      debugLog('connection.update:', {
        connection: connection || null,
        hasQr: Boolean(qr),
        registered: Boolean(socket.authState?.creds?.registered),
        statusCode: lastDisconnect?.error?.output?.statusCode ?? null,
      });

      if (qr) {
        const cleanPairingInput = String(pairingPhone || '').trim();
        if (cleanPairingInput && !socket.authState?.creds?.registered) {
          const check = validatePairingPhone(cleanPairingInput);
          if (!check.valid) {
            logger.error(
              `[WhatsApp] WA_PAIRING_PHONE ("${cleanPairingInput}") tidak valid. Gunakan format internasional 10-15 digit (contoh: 6281234567890). Menampilkan QR sebagai fallback...`
            );
            await printTerminalQr(qr);
          } else if (!pairingRequested) {
            pairingRequested = true;
            clearPairingTimer();
            logger.log(`[WhatsApp] Meminta Pairing Code 8 karakter untuk +${check.phone}...`);
            pairingTimer = setTimeout(async () => {
              pairingTimer = null;
              if (stopping || connected || socket !== sock) return;
              try {
                const rawCode = await socket.requestPairingCode(check.phone);
                const formatted = formatPairingCode(rawCode);
                logger.log('\n==================================================');
                logger.log(`Pairing Code WhatsApp (8 karakter) untuk +${check.phone}: ${formatted}`);
                logger.log('Langkah di HP:');
                logger.log('1. Buka WhatsApp -> Perangkat Tertaut -> Tautkan Perangkat');
                logger.log('2. Pilih "Tautkan dengan nomor telepon saja"');
                logger.log(`3. Masukkan kode: ${formatted}`);
                logger.log('==================================================\n');
              } catch (err) {
                pairingRequested = false;
                logger.error(
                  '[WhatsApp] Gagal meminta Pairing Code, menampilkan QR sebagai fallback:',
                  err?.message || err
                );
                await printTerminalQr(qr);
              }
            }, 1_200);
            pairingTimer.unref?.();
          }
        } else {
          await printTerminalQr(qr);
        }
      }

      if (connection === 'open') {
        clearPairingTimer();
        connected = true;
        reconnectAttempts = 0;
        unregisteredResetCount = 0;
        transient401Count = 0;
        qrCount = 0;
        pairingRequested = false;
        removeQrImageFile();
        if (socket.authState?.creds?.registered === true) {
          backupCredsFile(authDir);
        }
        const meId = socket.user?.id || '';
        logger.log(`[WhatsApp] Terhubung sebagai ${meId || 'WhatsApp Bot'}.`);
        if (allowSelfChat) {
          logger.log('[WhatsApp] Mode uji coba 1 HP (WA_ALLOW_SELF_CHAT=true) aktif: chat ke "Diri Sendiri" akan dibalas.');
        }
        onConnectionChange?.({ connected: true, user: socket.user || null });
      } else if (connection === 'close') {
        clearPairingTimer();
        connected = false;
        onConnectionChange?.({ connected: false, user: null });
        if (stopping) return;

        const detail = extractDisconnectDetail(lastDisconnect);
        const statusCode = detail.statusCode;
        const isRegistered = Boolean(socket.authState?.creds?.registered);

        if (statusCode === DisconnectReason?.restartRequired || statusCode === 515) {
          scheduleReconnect(515, { immediate: true });
          return;
        }

        if (statusCode === DisconnectReason?.connectionReplaced || statusCode === 440) {
          removeQrImageFile();
          logger.error(
            '[WhatsApp] Koneksi digantikan oleh sesi lain (kode 440 / connectionReplaced). Pastikan tidak ada bot/terminal lain yang menjalankan akun WhatsApp ini secara bersamaan.'
          );
          return;
        }

        if (statusCode === DisconnectReason?.badSession || statusCode === 500) {
          removeQrImageFile();
          logger.error(
            `[WhatsApp] Sesi WhatsApp rusak (kode 500 / badSession${detail.message ? `: ${detail.message}` : ''}). Jalankan "npm run wa:reset" lalu "npm start" untuk login ulang.`
          );
          return;
        }

        if (statusCode === DisconnectReason?.loggedOut || statusCode === 401) {
          removeQrImageFile();
          if (!isRegistered && unregisteredResetCount < 2) {
            unregisteredResetCount += 1;
            logger.warn(
              `[WhatsApp] Pairing gagal / kedaluwarsa (kode 401 sebelum terdaftar). Membersihkan sesi dan mencoba ulang (${unregisteredResetCount}/2)...`
            );
            cleanAuthDirectoryContents(authDir);
            scheduleReconnect(401, { delayMs: 2_000 });
            return;
          }
          // Jika bukan pencabutan perangkat eksplisit (device_removed) dan baru 1x terjadi,
          // coba pulihkan dari creds.json.bak (bila korup) dan 1x reconnect aman setelah jeda 5 detik.
          if (isRegistered && !detail.isDeviceRemoved && transient401Count < 1) {
            transient401Count += 1;
            restoreCredsBackupIfNeeded(authDir, logger);
            logger.warn(
              `[WhatsApp] Terputus kode 401 (${detail.message || 'transient'}). Mencoba 1x sambung ulang aman dalam 5 detik...`
            );
            scheduleReconnect(401, { delayMs: 5_000 });
            return;
          }
          const reasonHint = detail.isDeviceRemoved
            ? 'perangkat dicabut dari HP atau ditolak server WhatsApp (device_removed)'
            : (detail.message || 'sesi ditolak server WhatsApp');
          logger.error(
            `[WhatsApp] Sesi WhatsApp telah logout (kode 401 — ${reasonHint}). Jalankan "npm run wa:reset" lalu "npm start" untuk menautkan ulang.`
          );
          return;
        }

        scheduleReconnect(statusCode);
      }
    });

    socket.ev.on('messages.upsert', async ({ messages, type }) => {
      if (socket !== sock) return;
      if (type !== 'notify' || !Array.isArray(messages) || typeof onMessage !== 'function') {
        debugLog('messages.upsert dilewati:', { type, count: Array.isArray(messages) ? messages.length : 0 });
        return;
      }
      for (const waMsg of messages) {
        try {
          if (!waMsg || !waMsg.key) continue;
          if (isStatusOrBroadcastJid(waMsg.key.remoteJid)) continue;

          if (waMsg.key.fromMe) {
            if (!allowSelfChat) {
              debugLog('Pesan dilewati: fromMe=true (jika tes pakai 1 HP, set WA_ALLOW_SELF_CHAT=true di .env).');
              continue;
            }
            const msgId = String(waMsg.key.id || '').trim();
            if (sentStore.hasSentId(msgId) || msgId.startsWith('3EB0')) {
              debugLog('Pesan self-chat dilewati: berasal dari balasan bot sendiri.', msgId);
              continue;
            }
            if (!isSelfChatMessage(waMsg, socket.user)) {
              debugLog('Pesan fromMe dilewati: bukan chat ke diri sendiri.', waMsg.key.remoteJid);
              continue;
            }
          }

          if (waMsg.key.id && deduper.isDuplicate(`${waMsg.key.remoteJid}:${waMsg.key.id}`)) continue;

          // Passive live tracking: siapa pun yang mengirim pesan apa pun di grup (teks, stiker, media)
          // langsung dicatat token PN + LID-nya sebagai anggota aktif grup tersebut!
          const rawRemoteJid = stripJidDevice(waMsg.key.remoteJid || '');
          if (rawRemoteJid.endsWith('@g.us') && !waMsg.key.fromMe) {
            const seenTokens = collectParticipantTokens({
              id: waMsg.key.participant || '',
              lid: isLidJid(waMsg.key.participant || '') ? waMsg.key.participant : (isLidJid(waMsg.key.participantAlt || '') ? waMsg.key.participantAlt : ''),
              phoneNumber: isPnJid(waMsg.key.participant || '') ? waMsg.key.participant : (isPnJid(waMsg.key.participantAlt || '') ? waMsg.key.participantAlt : ''),
            });
            if (seenTokens.size) {
              const cachedGrp = groupParticipantsCache.get(rawRemoteJid);
              if (cachedGrp) {
                for (const tok of seenTokens) cachedGrp.members.add(tok);
              }
              try { onGroupMembersDelta({ groupJid: rawRemoteJid, action: 'seen', tokens: Array.from(seenTokens) }); } catch {}
            }
          }

          const msgTs = parseMessageTimestamp(waMsg.messageTimestamp);
          if (msgTs > 0 && msgTs < startedAtSec - 300) {
            debugLog('Pesan lama dilewati:', { msgTs, startedAtSec });
            continue;
          }

          const text = extractMessageText(waMsg, normalizeMessageContent).trim();
          if (!text) {
            debugLog('Pesan tanpa teks dilewati dari:', waMsg.key.remoteJid);
            continue;
          }

          const identity = extractSenderIdentity(waMsg);
          if (!identity.whatsappId) {
            debugLog('Identitas pengirim kosong, pesan dilewati:', waMsg.key);
            continue;
          }

          // Identifikasi & satukan LID <-> PN agar 1 orang tidak terpecah menjadi 2 akun
          const rawKey = waMsg.key;
          const lidCandidates = [rawKey.remoteJid, rawKey.remoteJidAlt, rawKey.participant, rawKey.participantAlt]
            .map((j) => stripJidDevice(j || ''))
            .filter((j) => isLidJid(j));
          const lidClean = lidCandidates.length ? lidCandidates[0].replace(/@lid$/i, '') : null;

          let canonicalWhatsappId = identity.whatsappId;
          if (!canonicalWhatsappId.startsWith('lid:') && lidClean) {
            rememberLidMapping(lidClean, canonicalWhatsappId);
          } else if (canonicalWhatsappId.startsWith('lid:')) {
            let mapped = lookupLidMapping(canonicalWhatsappId.slice(4));
            if (!mapped && sock?.signalRepository?.lidMapping?.getPNForLID) {
              try {
                const pnRes = await sock.signalRepository.lidMapping.getPNForLID(`${canonicalWhatsappId.slice(4)}@lid`);
                const normPn = normalizeWhatsappId(stripJidDevice(pnRes || ''));
                if (normPn && !normPn.startsWith('lid:')) {
                  rememberLidMapping(canonicalWhatsappId.slice(4), normPn);
                  mapped = normPn;
                }
              } catch {}
            }
            if (mapped) canonicalWhatsappId = mapped;
          }

          const ctxMeta = extractContextMetadata(waMsg, socket.user, sentStore, normalizeMessageContent);

          logger.log(
            `[WhatsApp] Pesan masuk dari ${canonicalWhatsappId}${identity.isGroup ? ' [grup]' : ''} (${text.length} karakter)`
          );
          if (debug && !text.includes('|')) {
            debugLog('Detail pesan:', {
              replyJid: identity.replyJid,
              senderDmJid: identity.senderDmJid,
              lid: lidClean,
              isReplyToBot: ctxMeta.isReplyToBot,
              isMentioningBot: ctxMeta.isMentioningBot,
              preview: text.slice(0, 60),
            });
          }

          const senderGroupMentionJid = identity.isGroup
            ? stripJidDevice(waMsg.key.participant || waMsg.key.participantAlt || identity.senderJid || '')
            : stripJidDevice(identity.senderJid || '');

          await onMessage({
            ...identity,
            whatsappId: canonicalWhatsappId,
            lid: lidClean,
            senderGroupMentionJid,
            text,
            messageId: waMsg.key.id || '',
            quotedMessageId: ctxMeta.quotedMessageId,
            isReplyToBot: ctxMeta.isReplyToBot,
            isMentioningBot: ctxMeta.isMentioningBot,
            botPhone: ctxMeta.botPhone,
            timestamp: msgTs || Math.floor(Date.now() / 1000),
            raw: waMsg,
          });
        } catch (err) {
          logger.error('[WhatsApp] Error menangani pesan masuk:', err?.message || err);
        }
      }
    });
  }

  function collectParticipantTokens(participant) {
    const tokens = extractParticipantMemberTokens(participant, rememberLidMapping);
    // Perluas dengan pemetaan LID <-> PN dua arah yang sudah diketahui di memori/DB
    for (const tok of Array.from(tokens)) {
      if (tok.startsWith('lid:')) {
        const pn = lookupLidMapping(tok.slice(4));
        if (pn) tokens.add(pn);
      } else {
        const lidVal = lookupPnToLid(tok);
        if (lidVal) tokens.add(`lid:${lidVal}`);
      }
    }
    return tokens;
  }

  async function expandIdentityTokens({ whatsappId = '', lid = '', jid = '' } = {}, { allowUsync = false } = {}) {
    const tokens = new Set();
    const normWa = normalizeWhatsappId(whatsappId);
    if (normWa) tokens.add(normWa);
    const cleanLid = String(lid || '').trim().replace(/^lid:/i, '').split(':')[0].replace(/@lid$/i, '');
    if (cleanLid) tokens.add(`lid:${cleanLid}`);
    const normJid = normalizeWhatsappId(stripJidDevice(jid || ''));
    if (normJid) tokens.add(normJid);

    // 1. Perluas dari data tersimpan di SQLite & cache lokal dua arah
    for (const tok of Array.from(tokens)) {
      if (tok.startsWith('lid:')) {
        const pn = lookupLidMapping(tok.slice(4));
        if (pn) tokens.add(pn);
      } else {
        const savedLid = lookupPnToLid(tok);
        if (savedLid) tokens.add(`lid:${savedLid}`);
      }
    }

    // 2. Perluas dari Baileys v7 signalRepository.lidMapping (termasuk WhatsApp USYNC bila allowUsync=true!)
    const lidMapper = sock?.signalRepository?.lidMapping;
    if (lidMapper) {
      for (const tok of Array.from(tokens)) {
        if (tok.startsWith('lid:') && typeof lidMapper.getPNForLID === 'function') {
          try {
            const pnRes = await lidMapper.getPNForLID(`${tok.slice(4)}@lid`);
            const normPn = normalizeWhatsappId(stripJidDevice(pnRes || ''));
            if (normPn && !normPn.startsWith('lid:')) {
              tokens.add(normPn);
              rememberLidMapping(tok.slice(4), normPn);
            }
          } catch {}
        } else if (!tok.startsWith('lid:') && allowUsync && typeof lidMapper.getLIDForPN === 'function') {
          try {
            const lidRes = await lidMapper.getLIDForPN(`${tok}@s.whatsapp.net`);
            const resolvedLid = String(stripJidDevice(lidRes || '')).replace(/@lid$/i, '');
            if (resolvedLid) {
              tokens.add(`lid:${resolvedLid}`);
              rememberLidMapping(resolvedLid, tok);
            }
          } catch {}
        }
      }
    }
    return tokens;
  }

  async function refreshGroupMembers(groupJid, { force = false, bypassForbiddenBackoff = false } = {}) {
    const cleanGroup = stripJidDevice(groupJid || '');
    if (!cleanGroup || !cleanGroup.endsWith('@g.us')) return null;
    const cached = groupParticipantsCache.get(cleanGroup);
    const nowMs = Date.now();
    if (!force && cached && nowMs - cached.fetchedAt < GROUP_CACHE_TTL_MS) {
      return cached.members;
    }
    const backoffUntil = Number(groupForbiddenBackoff.get(cleanGroup) || 0);
    if (!bypassForbiddenBackoff && backoffUntil > nowMs) {
      return cached?.members || null;
    }
    if (!sock || !connected || typeof sock.groupMetadata !== 'function') {
      return cached?.members || null;
    }
    try {
      const meta = await sock.groupMetadata(cleanGroup);
      groupForbiddenBackoff.delete(cleanGroup);
      groupMetadataStore.set(cleanGroup, { meta, fetchedAt: nowMs });
      const participants = Array.isArray(meta?.participants) ? meta.participants : [];
      const members = new Set();
      const lidMapper = sock?.signalRepository?.lidMapping;
      for (const p of participants) {
        const tokens = collectParticipantTokens(p);
        for (const tok of tokens) members.add(tok);
        // Jika peserta hanya punya LID tanpa phoneNumber, coba cocokkan dari store LID lokal Baileys (tanpa network)
        if (lidMapper && typeof lidMapper.getPNForLID === 'function') {
          const hasPn = Array.from(tokens).some((t) => !t.startsWith('lid:'));
          const lidTok = Array.from(tokens).find((t) => t.startsWith('lid:'));
          if (!hasPn && lidTok) {
            try {
              const pnRes = await lidMapper.getPNForLID(`${lidTok.slice(4)}@lid`);
              const normPn = normalizeWhatsappId(stripJidDevice(pnRes || ''));
              if (normPn && !normPn.startsWith('lid:')) {
                members.add(normPn);
                rememberLidMapping(lidTok.slice(4), normPn);
              }
            } catch {}
          }
        }
      }
      groupParticipantsCache.set(cleanGroup, {
        members,
        participantCount: participants.length,
        fetchedAt: nowMs,
        lastForceAt: force ? nowMs : (cached?.lastForceAt || 0),
      });
      try { onGroupMembersSynced(cleanGroup, Array.from(members)); } catch {}
      debugLog('Sinkronisasi member grup:', cleanGroup, 'peserta=', participants.length, 'token=', members.size);
      return members;
    } catch (err) {
      const errMsg = String(err?.message || err || '');
      const statusCode = err?.data || err?.output?.statusCode || null;
      if (/forbidden|not-authorized|403/i.test(errMsg) || Number(statusCode) === 403) {
        groupForbiddenBackoff.set(cleanGroup, nowMs + GROUP_FORBIDDEN_BACKOFF_MS);
        logger.warn?.(
          `[WhatsApp] Gagal memuat groupMetadata ${cleanGroup} (403 forbidden — bot mungkin bukan anggota/admin grup ini). Menjeda percobaan selama 10 menit agar sesi aman.`
        );
      } else {
        logger.warn?.('[WhatsApp] Gagal memuat groupMetadata:', cleanGroup, errMsg);
      }
      return cached?.members || null;
    }
  }

  function hasAnyToken(memberSet, candidateTokens) {
    if (!memberSet || !candidateTokens) return false;
    for (const tok of candidateTokens) {
      if (memberSet.has(tok)) return true;
    }
    return false;
  }

  async function isGroupMember(groupJids, { whatsappId = '', lid = '', jid = '' } = {}) {
    const groups = (Array.isArray(groupJids) ? groupJids : [groupJids])
      .map((g) => stripJidDevice(g || ''))
      .filter((g) => g.endsWith('@g.us'));
    if (!groups.length) return false;

    // 1. Cek cepat memakai cache memori & token lokal (0 network call jika sudah di cache!)
    let candidates = await expandIdentityTokens({ whatsappId, lid, jid }, { allowUsync: false });
    if (!candidates.size) return false;

    let anyLiveFetched = false;
    for (const groupJid of groups) {
      const members = await refreshGroupMembers(groupJid, { force: false });
      if (members) {
        anyLiveFetched = true;
        if (hasAnyToken(members, candidates)) return true;
      }
    }

    // 2. Cache miss -> segera force-refresh metadata grup (dengan throttle 8 detik/grup) agar member yang baru join langsung terdeteksi!
    const nowMs = Date.now();
    for (const groupJid of groups) {
      const cached = groupParticipantsCache.get(groupJid);
      const canForce = !cached || (nowMs - Number(cached.lastForceAt || 0) >= GROUP_FORCE_REFRESH_COOLDOWN_MS);
      const members = canForce
        ? await refreshGroupMembers(groupJid, { force: true })
        : (cached?.members || null);
      if (members) {
        anyLiveFetched = true;
        if (hasAnyToken(members, candidates)) return true;
      }
    }

    // 3. Masih belum ketemu -> jalankan Baileys v7 LID <-> PN USYNC (kritis untuk grup LID-addressed!)
    const expandedWithUsync = await expandIdentityTokens({ whatsappId, lid, jid }, { allowUsync: true });
    if (expandedWithUsync.size > candidates.size) {
      candidates = expandedWithUsync;
      for (const groupJid of groups) {
        const cached = groupParticipantsCache.get(groupJid);
        if (cached?.members && hasAnyToken(cached.members, candidates)) return true;
      }
    }

    // 4. Fallback SQLite persisten jika metadata live gagal dimuat (atau peserta baru terlihat aktif di grup)
    try {
      if (isPersistedGroupMember(groups, Array.from(candidates))) {
        if (!anyLiveFetched) return true;
      }
    } catch {}

    debugLog('isGroupMember=false:', {
      groups,
      candidates: Array.from(candidates),
      cacheSizes: groups.map((g) => groupParticipantsCache.get(g)?.participantCount ?? 0),
    });
    return false;
  }

  function getGroupMemberStats(groupJid) {
    const cleanGroup = stripJidDevice(groupJid || '');
    const entry = groupParticipantsCache.get(cleanGroup);
    if (!entry) return { participantCount: 0, tokenCount: 0, fetchedAt: 0 };
    return {
      participantCount: Number(entry.participantCount || 0),
      tokenCount: entry.members.size,
      fetchedAt: Number(entry.fetchedAt || 0),
    };
  }

  async function sendPayload(target, payload, sendOptions = {}) {
    const jid = resolveJid(target);
    if (!jid) throw new Error('TARGET_JID_EMPTY');
    if (!sock || !connected) throw new Error('WHATSAPP_NOT_CONNECTED');

    const skipTyping = Boolean(sendOptions?.skipTyping || payload?.document);
    return outgoingPacer.schedule(async () => {
      if (!sock || !connected) throw new Error('WHATSAPP_NOT_CONNECTED');
      const messageId = generateBotMessageId();
      sentStore.rememberId(messageId);
      const opts = { messageId };
      if (sendOptions?.quoted) opts.quoted = sendOptions.quoted;
      const sent = await sock.sendMessage(jid, payload, opts);
      if (sent?.key) {
        sentStore.saveMessage(sent.key, sent.message);
      }
      return sent;
    }, {
      typingJid: jid,
      sendPresence: (presenceState, targetJid) => sock?.sendPresenceUpdate?.(presenceState, targetJid),
      skipTyping,
    });
  }

  async function start() {
    if (started) return;
    started = true;
    stopping = false;
    await connectSocket();
  }

  async function stop() {
    stopping = true;
    connected = false;
    clearPairingTimer();
    removeQrImageFile();
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (sock) {
      detachSocket(sock);
      sock = null;
    }
  }

  async function sendText(target, text, options = {}) {
    const payload = { text: String(text || '') };
    if (Array.isArray(options?.mentions) && options.mentions.length) {
      payload.mentions = options.mentions.filter(Boolean);
    }
    return sendPayload(target, payload, options);
  }

  async function sendImage(target, imageSource, caption = '', options = {}) {
    const image = Buffer.isBuffer(imageSource)
      ? imageSource
      : fs.readFileSync(String(imageSource));
    return sendPayload(target, {
      image,
      caption: String(caption || ''),
    }, options);
  }

  async function sendDocument(target, filePath, filename, caption = '', options = {}) {
    const document = Buffer.isBuffer(filePath)
      ? filePath
      : fs.readFileSync(String(filePath));
    const safeName = filename || (typeof filePath === 'string' ? path.basename(filePath) : 'file.bin');
    return sendPayload(target, {
      document,
      fileName: safeName,
      mimetype: safeName.endsWith('.sqlite') ? 'application/x-sqlite3' : 'application/octet-stream',
      caption: String(caption || ''),
    }, options);
  }

  async function deleteMessage(target, messageKey) {
    if (!messageKey || !messageKey.id) return { deleted: false, reason: 'MISSING_KEY' };
    if (!sock || !connected) return { deleted: false, reason: 'WHATSAPP_NOT_CONNECTED' };
    const jid = resolveJid(messageKey.remoteJid || target);
    if (!jid) return { deleted: false, reason: 'TARGET_JID_EMPTY' };
    const cleanKey = {
      remoteJid: jid,
      fromMe: messageKey.fromMe !== false,
      id: String(messageKey.id),
      ...(messageKey.participant ? { participant: String(messageKey.participant) } : {}),
    };
    return outgoingPacer.schedule(async () => {
      if (!sock || !connected) return { deleted: false, reason: 'WHATSAPP_NOT_CONNECTED' };
      try {
        await sock.sendMessage(jid, { delete: cleanKey });
        return { deleted: true };
      } catch (err) {
        debugLog('Gagal menarik pesan WA:', err?.message || err);
        return { deleted: false, reason: err?.message || 'DELETE_FAILED' };
      }
    }, { skipTyping: true });
  }

  return {
    start,
    stop,
    sendText,
    sendImage,
    sendDocument,
    deleteMessage,
    refreshGroupMembers,
    isGroupMember,
    getGroupMemberStats,
    isConnected: () => connected,
    getStatus: () => ({
      connected,
      user: sock?.user ? { id: sock.user.id, name: sock.user.name || '' } : null,
    }),
  };
}

function extractParticipantMemberTokens(participant, onLidMapped = null) {
  const tokens = new Set();
  if (!participant) return tokens;
  if (typeof participant === 'string') {
    const tok = normalizeWhatsappId(stripJidDevice(participant));
    if (tok) tokens.add(tok);
    return tokens;
  }
  const rawId = stripJidDevice(participant.id || '');
  const rawLid = stripJidDevice(participant.lid || '');
  const rawPn = stripJidDevice(participant.phoneNumber || participant.pn || '');

  for (const val of [rawId, rawLid, rawPn]) {
    if (!val) continue;
    const norm = normalizeWhatsappId(val);
    if (norm) tokens.add(norm);
  }

  if (typeof onLidMapped === 'function') {
    const lidVal = rawLid || (isLidJid(rawId) ? rawId : '');
    const pnVal = rawPn || (isPnJid(rawId) ? rawId : '');
    if (lidVal && pnVal) {
      try { onLidMapped(lidVal, pnVal); } catch {}
    }
  }
  return tokens;
}

function extractContextMetadata(waMsg, sockUser = null, sentStore = null, normalizeFn = null) {
  const rawMessage = waMsg?.message;
  let content = null;
  if (rawMessage && typeof rawMessage === 'object') {
    if (typeof normalizeFn === 'function') {
      try { content = normalizeFn(rawMessage); } catch { content = null; }
    }
    content = unwrapMessageContent(content || rawMessage);
  }

  const contextInfo =
    content?.extendedTextMessage?.contextInfo
    || content?.imageMessage?.contextInfo
    || content?.videoMessage?.contextInfo
    || content?.documentMessage?.contextInfo
    || content?.buttonsResponseMessage?.contextInfo
    || content?.listResponseMessage?.contextInfo
    || null;

  const quotedMessageId = String(contextInfo?.stanzaId || '').trim();
  const quotedParticipant = stripJidDevice(contextInfo?.participant || '');
  const mentionedJids = Array.isArray(contextInfo?.mentionedJid)
    ? contextInfo.mentionedJid.map((j) => stripJidDevice(j || '')).filter(Boolean)
    : [];

  const botIds = new Set(
    [sockUser?.id, sockUser?.lid]
      .map((j) => normalizeWhatsappId(stripJidDevice(j || '')))
      .filter(Boolean)
  );
  const botPhone = normalizeWhatsappId(stripJidDevice(sockUser?.id || ''));

  const isMentioningBot = mentionedJids.some((j) => botIds.has(normalizeWhatsappId(j)));
  const isReplyToBot = Boolean(
    quotedMessageId
    && (
      (sentStore && typeof sentStore.hasSentId === 'function' && sentStore.hasSentId(quotedMessageId))
      || (quotedParticipant && botIds.has(normalizeWhatsappId(quotedParticipant)))
    )
  );

  return {
    quotedMessageId,
    mentionedJids,
    isMentioningBot,
    isReplyToBot,
    botPhone: botPhone && !botPhone.startsWith('lid:') ? botPhone : '',
  };
}

module.exports = {
  unwrapMessageContent,
  extractMessageText,
  extractContextMetadata,
  extractParticipantMemberTokens,
  parseMessageTimestamp,
  formatPairingCode,
  validatePairingPhone,
  isStaleUnregisteredCreds,
  cleanStaleAuthIfNeeded,
  backupCredsFile,
  restoreCredsBackupIfNeeded,
  extractDisconnectDetail,
  createMessageDeduper,
  createSentMessageStore,
  createOutgoingPacer,
  generateBotMessageId,
  isSelfChatMessage,
  resolveBrowserTuple,
  createWhatsAppClient,
};
