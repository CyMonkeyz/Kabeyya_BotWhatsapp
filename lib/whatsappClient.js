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

function cleanStaleAuthIfNeeded(authDir, logger = console) {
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
  resolveSavedJid = () => null,
  resolveLidToWhatsappId = () => null,
  onLidMapped = () => {},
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
  let qrCount = 0;
  let pairingRequested = false;
  let baileysModule = null;
  const lidCache = new Map();
  const groupParticipantsCache = new Map(); // groupJid -> { members: Set<string>, fetchedAt: number }
  const GROUP_CACHE_TTL_MS = 5 * 60 * 1000;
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
      targetSock.ev?.removeAllListeners?.('group-participants.update');
      targetSock.ev?.removeAllListeners?.('connection.update');
      targetSock.ev?.removeAllListeners?.('messages.upsert');
    } catch {}
    try {
      targetSock.end?.(undefined);
    } catch {}
  }

  function rememberLidMapping(lidRaw, pnRaw) {
    const cleanLid = String(lidRaw || '').trim().split(':')[0].replace(/@lid$/i, '');
    const waId = normalizeWhatsappId(pnRaw);
    if (!cleanLid || !waId || waId.startsWith('lid:')) return;
    lidCache.set(cleanLid, waId);
    try { onLidMapped(waId, cleanLid); } catch {}
  }

  function lookupLidMapping(lidRaw) {
    const cleanLid = String(lidRaw || '').trim().split(':')[0].replace(/@lid$/i, '');
    if (!cleanLid) return null;
    if (lidCache.has(cleanLid)) return lidCache.get(cleanLid);
    try {
      const found = resolveLidToWhatsappId(cleanLid);
      if (found) {
        lidCache.set(cleanLid, found);
        return found;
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
      delayMs = 300;
    } else {
      reconnectAttempts += 1;
      delayMs = Math.min(30_000, 2_000 * Math.min(reconnectAttempts, 8));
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
      connectSocket().catch((err) => {
        logger.error('[WhatsApp] Gagal menyambung ulang:', err?.message || err);
        scheduleReconnect('retry_error');
      });
    }, delayMs);
    reconnectTimer.unref?.();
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
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
    });

    sock = socket;
    socket.ev.on('creds.update', saveCreds);

    // Tangkap pemetaan LID <-> PN dari sinkronisasi kontak Baileys v7
    socket.ev.on('contacts.upsert', (contacts) => {
      for (const c of Array.isArray(contacts) ? contacts : []) {
        if (c?.lid && c?.id && isPnJid(c.id)) {
          rememberLidMapping(c.lid, c.id);
        } else if (c?.phoneNumber && c?.id && isLidJid(c.id)) {
          rememberLidMapping(c.id, c.phoneNumber);
        }
      }
    });

    // Sinkronkan cache member grup real-time saat ada anggota masuk/keluar/dikick
    socket.ev.on('group-participants.update', ({ id, participants, action } = {}) => {
      const groupJid = stripJidDevice(id || '');
      if (!groupJid || !groupParticipantsCache.has(groupJid)) return;
      const entry = groupParticipantsCache.get(groupJid);
      const list = Array.isArray(participants) ? participants : [];
      for (const p of list) {
        const tokens = extractParticipantMemberTokens(p, rememberLidMapping);
        for (const tok of tokens) {
          if (action === 'add') entry.members.add(tok);
          else if (action === 'remove') entry.members.delete(tok);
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
        qrCount = 0;
        pairingRequested = false;
        removeQrImageFile();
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

        const statusCode =
          lastDisconnect?.error?.output?.statusCode ??
          lastDisconnect?.error?.statusCode ??
          null;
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
            '[WhatsApp] Sesi WhatsApp rusak (kode 500 / badSession). Jalankan "npm run wa:reset" lalu "npm start" untuk login ulang.'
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
            scheduleReconnect(401, { delayMs: 1_500 });
            return;
          }
          logger.error(
            `[WhatsApp] Sesi WhatsApp telah logout (kode 401). Jalankan "npm run wa:reset" (atau hapus folder "${authDir}") lalu jalankan "npm start" untuk login kembali.`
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
            const mapped = lookupLidMapping(canonicalWhatsappId.slice(4));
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

  async function refreshGroupMembers(groupJid, { force = false } = {}) {
    const cleanGroup = stripJidDevice(groupJid || '');
    if (!cleanGroup || !cleanGroup.endsWith('@g.us')) return null;
    const cached = groupParticipantsCache.get(cleanGroup);
    if (!force && cached && Date.now() - cached.fetchedAt < GROUP_CACHE_TTL_MS) {
      return cached.members;
    }
    if (!sock || !connected || typeof sock.groupMetadata !== 'function') {
      return cached?.members || null;
    }
    try {
      const meta = await sock.groupMetadata(cleanGroup);
      const members = new Set();
      for (const p of Array.isArray(meta?.participants) ? meta.participants : []) {
        const tokens = extractParticipantMemberTokens(p, rememberLidMapping);
        for (const tok of tokens) members.add(tok);
      }
      groupParticipantsCache.set(cleanGroup, { members, fetchedAt: Date.now() });
      return members;
    } catch (err) {
      debugLog('Gagal memuat groupMetadata:', cleanGroup, err?.message || err);
      return cached?.members || null;
    }
  }

  async function isGroupMember(groupJids, { whatsappId = '', lid = '', jid = '' } = {}) {
    const groups = (Array.isArray(groupJids) ? groupJids : [groupJids])
      .map((g) => stripJidDevice(g || ''))
      .filter((g) => g.endsWith('@g.us'));
    if (!groups.length) return false;

    const candidates = new Set();
    const normWa = normalizeWhatsappId(whatsappId);
    if (normWa) candidates.add(normWa);
    const cleanLid = String(lid || '').trim().replace(/^lid:/i, '').split(':')[0].replace(/@lid$/i, '');
    if (cleanLid) candidates.add(`lid:${cleanLid}`);
    const normJid = normalizeWhatsappId(stripJidDevice(jid || ''));
    if (normJid) candidates.add(normJid);
    if (!candidates.size) return false;

    for (const groupJid of groups) {
      const members = await refreshGroupMembers(groupJid, { force: false });
      if (!members) continue;
      for (const tok of candidates) {
        if (members.has(tok)) return true;
      }
    }
    return false;
  }

  async function sendPayload(target, payload, sendOptions = {}) {
    const jid = resolveJid(target);
    if (!jid) throw new Error('TARGET_JID_EMPTY');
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
    try {
      await sock.sendMessage(jid, { delete: cleanKey });
      return { deleted: true };
    } catch (err) {
      debugLog('Gagal menarik pesan WA:', err?.message || err);
      return { deleted: false, reason: err?.message || 'DELETE_FAILED' };
    }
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
  createMessageDeduper,
  createSentMessageStore,
  generateBotMessageId,
  isSelfChatMessage,
  resolveBrowserTuple,
  createWhatsAppClient,
};
