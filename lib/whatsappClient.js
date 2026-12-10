'use strict';

const fs = require('fs');
const path = require('path');
const pino = require('pino');
const QRCode = require('qrcode');
const {
  extractSenderIdentity,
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
  for (let depth = 0; depth < 6; depth += 1) {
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
    if (current.documentWithCaptionMessage?.message) {
      current = current.documentWithCaptionMessage.message;
      continue;
    }
    break;
  }
  return current;
}

function extractMessageText(waMsg) {
  const content = unwrapMessageContent(waMsg?.message);
  if (!content) return '';
  if (typeof content.conversation === 'string') return content.conversation;
  if (typeof content.extendedTextMessage?.text === 'string') return content.extendedTextMessage.text;
  if (typeof content.imageMessage?.caption === 'string') return content.imageMessage.caption;
  if (typeof content.videoMessage?.caption === 'string') return content.videoMessage.caption;
  if (typeof content.buttonsResponseMessage?.selectedDisplayText === 'string') {
    return content.buttonsResponseMessage.selectedDisplayText;
  }
  if (typeof content.listResponseMessage?.singleSelectReply?.selectedRowId === 'string') {
    return content.listResponseMessage.singleSelectReply.selectedRowId;
  }
  if (typeof content.listResponseMessage?.title === 'string') {
    return content.listResponseMessage.title;
  }
  return '';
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

function createWhatsAppClient({
  authDir = path.resolve(process.cwd(), 'Database', 'wa_auth'),
  pairingPhone = '',
  logLevel = 'silent',
  botName = 'Kabeyya Auto Order',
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
  let reconnectAttempts = 0;
  let pairingRequested = false;
  let baileysModule = null;
  const lidCache = new Map();
  const deduper = createMessageDeduper(2000);
  const startedAtSec = Math.floor(Date.now() / 1000);

  function ensureAuthDir() {
    if (!fs.existsSync(authDir)) fs.mkdirSync(authDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(authDir, 0o700); } catch {}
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

  async function printTerminalQr(qr) {
    try {
      const rendered = await QRCode.toString(qr, {
        type: 'terminal',
        small: true,
        errorCorrectionLevel: 'L',
      });
      const compact = `${rendered.replace(/(?:\r?\n(?:\x1b\[[0-9;]*m)*)+$/, '')}\x1b[0m`;
      logger.log('[WhatsApp] Scan QR (Perangkat Tertaut -> Tautkan Perangkat):');
      logger.log(compact);
    } catch {
      logger.log(`[WhatsApp] QR ready (panjang ${String(qr || '').length} karakter).`);
    }
  }

  function scheduleReconnect(reasonCode) {
    if (stopping || reconnectTimer) return;
    reconnectAttempts += 1;
    const delayMs = Math.min(30_000, 2_000 * Math.min(reconnectAttempts, 8));
    logger.warn(`[WhatsApp] Terputus (kode=${reasonCode ?? 'unknown'}). Menyambung ulang dalam ${Math.round(delayMs / 1000)} detik...`);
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
    const baileys = await loadBaileys();
    const makeWASocket = baileys.makeWASocket || baileys.default;
    const {
      useMultiFileAuthState,
      DisconnectReason,
      fetchLatestBaileysVersion,
      makeCacheableSignalKeyStore,
      Browsers,
    } = baileys;

    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    let version;
    try {
      const latest = await fetchLatestBaileysVersion();
      version = latest?.version;
    } catch (err) {
      logger.warn('[WhatsApp] Gagal mengambil versi WA Web terbaru, memakai default Baileys:', err?.message || err);
    }

    const pinoLogger = pino({ level: logLevel || 'silent' });
    pairingRequested = false;

    const socket = makeWASocket({
      ...(version ? { version } : {}),
      logger: pinoLogger,
      printQRInTerminal: false,
      browser: Browsers?.ubuntu ? Browsers.ubuntu(botName) : [botName, 'Chrome', '1.0.0'],
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, pinoLogger),
      },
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

    socket.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update || {};

      if (qr) {
        if (pairingPhone && !socket.authState?.creds?.registered) {
          if (!pairingRequested) {
            pairingRequested = true;
            try {
              const code = await socket.requestPairingCode(pairingPhone);
              logger.log('\n==================================================');
              logger.log(`Pairing Code WhatsApp untuk +${pairingPhone}: ${code}`);
              logger.log('Buka WhatsApp HP -> Perangkat Tertaut -> Tautkan dengan nomor telepon');
              logger.log('==================================================\n');
            } catch (err) {
              logger.error('[WhatsApp] Gagal meminta Pairing Code, menampilkan QR sebagai fallback:', err?.message || err);
              await printTerminalQr(qr);
            }
          }
        } else {
          await printTerminalQr(qr);
        }
      }

      if (connection === 'open') {
        connected = true;
        reconnectAttempts = 0;
        const meId = socket.user?.id || '';
        logger.log(`[WhatsApp] Terhubung sebagai ${meId || 'WhatsApp Bot'}.`);
        onConnectionChange?.({ connected: true, user: socket.user || null });
      } else if (connection === 'close') {
        connected = false;
        onConnectionChange?.({ connected: false, user: null });
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason?.loggedOut || statusCode === 401;
        if (stopping) return;
        if (loggedOut) {
          logger.error(
            `[WhatsApp] Sesi WhatsApp telah logout (kode 401). Hapus folder "${authDir}" lalu jalankan ulang bot untuk login kembali.`
          );
          return;
        }
        scheduleReconnect(statusCode);
      }
    });

    socket.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify' || !Array.isArray(messages) || typeof onMessage !== 'function') return;
      for (const waMsg of messages) {
        try {
          if (!waMsg || !waMsg.key) continue;
          if (waMsg.key.fromMe) continue;
          if (isStatusOrBroadcastJid(waMsg.key.remoteJid)) continue;
          if (waMsg.key.id && deduper.isDuplicate(`${waMsg.key.remoteJid}:${waMsg.key.id}`)) continue;

          const msgTs = Number(waMsg.messageTimestamp || 0);
          if (msgTs > 0 && msgTs < startedAtSec - 300) continue;

          const text = extractMessageText(waMsg).trim();
          if (!text) continue;

          const identity = extractSenderIdentity(waMsg);
          if (!identity.whatsappId) continue;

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

          await onMessage({
            ...identity,
            whatsappId: canonicalWhatsappId,
            lid: lidClean,
            text,
            messageId: waMsg.key.id || '',
            timestamp: msgTs || Math.floor(Date.now() / 1000),
            raw: waMsg,
          });
        } catch (err) {
          logger.error('[WhatsApp] Error menangani pesan masuk:', err?.message || err);
        }
      }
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
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (sock) {
      try { sock.end(undefined); } catch {}
      sock = null;
    }
  }

  async function sendText(target, text) {
    const jid = resolveJid(target);
    if (!jid) throw new Error('TARGET_JID_EMPTY');
    if (!sock || !connected) throw new Error('WHATSAPP_NOT_CONNECTED');
    return sock.sendMessage(jid, { text: String(text || '') });
  }

  async function sendImage(target, imageSource, caption = '') {
    const jid = resolveJid(target);
    if (!jid) throw new Error('TARGET_JID_EMPTY');
    if (!sock || !connected) throw new Error('WHATSAPP_NOT_CONNECTED');
    const image = Buffer.isBuffer(imageSource)
      ? imageSource
      : fs.readFileSync(String(imageSource));
    return sock.sendMessage(jid, {
      image,
      caption: String(caption || ''),
    });
  }

  async function sendDocument(target, filePath, filename, caption = '') {
    const jid = resolveJid(target);
    if (!jid) throw new Error('TARGET_JID_EMPTY');
    if (!sock || !connected) throw new Error('WHATSAPP_NOT_CONNECTED');
    const document = Buffer.isBuffer(filePath)
      ? filePath
      : fs.readFileSync(String(filePath));
    const safeName = filename || (typeof filePath === 'string' ? path.basename(filePath) : 'file.bin');
    return sock.sendMessage(jid, {
      document,
      fileName: safeName,
      mimetype: safeName.endsWith('.sqlite') ? 'application/x-sqlite3' : 'application/octet-stream',
      caption: String(caption || ''),
    });
  }

  return {
    start,
    stop,
    sendText,
    sendImage,
    sendDocument,
    isConnected: () => connected,
    getStatus: () => ({
      connected,
      user: sock?.user ? { id: sock.user.id, name: sock.user.name || '' } : null,
    }),
  };
}

module.exports = {
  unwrapMessageContent,
  extractMessageText,
  createMessageDeduper,
  createWhatsAppClient,
};
