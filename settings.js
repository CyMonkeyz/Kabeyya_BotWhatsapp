'use strict';

require('dotenv').config();

function normalizePhoneDigits(value) {
  const digits = String(value || '').replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  return digits;
}

function parseOwnerPhones(value) {
  return Array.from(
    new Set(
      String(value || '')
        .split(',')
        .map((entry) => normalizePhoneDigits(entry))
        .filter((digits) => digits.length >= 8 && digits.length <= 16)
    )
  );
}

function pick(envKeys, fallback = '') {
  for (const key of envKeys) {
    const value = process.env[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value).trim();
    }
  }
  return fallback;
}

function normalizeHttpUrl(value, fallback = '') {
  const raw = String(value || '').trim();
  if (!raw) return fallback;
  if (/^https?:\/\//i.test(raw)) return raw;
  if (/^(?:wa\.me|chat\.whatsapp\.com|whatsapp\.com|t\.me|x\.com|twitter\.com|instagram\.com)\//i.test(raw)) {
    return `https://${raw}`;
  }
  return fallback;
}

const NamaBot = pick(['BOT_NAME', 'NAMA_BOT'], 'Kabeyya Auto Order');
const OwnerPhones = parseOwnerPhones(pick(['OWNER_PHONES', 'OWNER_IDS'], ''));
const ImagePath = pick(['BOT_IMAGE_PATH', 'IMAGE_PATH'], './KabeyyaImage.jpg');

function parseBool(value, fallback = false) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  return fallback;
}

const WaAuthDir = pick(['WA_AUTH_DIR'], './Database/wa_auth');
const WaPairingPhone = normalizePhoneDigits(pick(['WA_PAIRING_PHONE'], ''));
const WaLogLevel = pick(['WA_LOG_LEVEL'], 'silent');
const WaAllowSelfChat = parseBool(pick(['WA_ALLOW_SELF_CHAT'], 'false'), false);
const WaDebug = parseBool(pick(['WA_DEBUG'], 'false'), false);
const rawGroupMode = pick(['WA_GROUP_MODE'], 'allowlist').toLowerCase();
const WaGroupMode = ['allowlist', 'all', 'off'].includes(rawGroupMode) ? rawGroupMode : 'allowlist';
const WaGroupInviteUrl = normalizeHttpUrl(pick(['WA_GROUP_INVITE_URL'], ''), '');
const WaRequireGroupMember = parseBool(pick(['WA_REQUIRE_GROUP_MEMBER'], 'true'), true);
const WaRequireVerification = parseBool(pick(['WA_REQUIRE_VERIFICATION'], 'true'), true);
const WaAutoSendBackup = parseBool(pick(['WA_AUTO_SEND_BACKUP'], 'true'), true);
const WaHumanPace = parseBool(pick(['WA_HUMAN_PACE'], 'true'), true);

const ChannelStore = process.env.CHANNEL_STORE || '';

const CS = process.env.CUSTOMER_SERVICE || (
  OwnerPhones[0]
    ? `https://wa.me/${OwnerPhones[0]} (Admin CS Utama)`
    : 'Hubungi Admin toko untuk bantuan.'
);

const OWNER_CONTACT_TEXT = pick(['OWNER_CONTACT_TEXT'], CS);
const OWNER_CONTACT_URL = normalizeHttpUrl(
  pick(['OWNER_CONTACT_URL'], OwnerPhones[0] ? `https://wa.me/${OwnerPhones[0]}` : ''),
  OwnerPhones[0] ? `https://wa.me/${OwnerPhones[0]}` : ''
);

const Shomerch = {
  BaseUrl: pick(['SHOMERCH_BASE_URL'], 'https://shomerch.web.id/api/v1').replace(/\/+$/, ''),
  ApiKey: pick(['SHOMERCH_API_KEY'], ''),
  WebhookSecret: pick(['SHOMERCH_WEBHOOK_SECRET'], ''),
  QrExpiresIn: Math.min(1800, Math.max(60, Number(pick(['SHOMERCH_QR_EXPIRES_IN'], 720)) || 720)),
  PollIntervalMs: Math.min(
    60_000,
    Math.max(2_000, Number(pick(['SHOMERCH_POLL_INTERVAL_MS', 'PAYMENT_POLL_INTERVAL_MS'], 5000)) || 5000)
  ),
  WebhookBackupPollMs: Math.min(
    300_000,
    Math.max(15_000, Number(pick(['SHOMERCH_WEBHOOK_BACKUP_POLL_MS'], 60000)) || 60000)
  ),
};

const JamBackup = Number(pick(['BACKUP_INTERVAL_HOURS', 'JAM_BACKUP'], 6)) || 6;
const AdminPort = Number(pick(['ADMIN_PORT', 'SERVER_PORT'], 3000)) || 3000;
const AdminWebUrl = pick(['ADMIN_WEB_URL'], `http://localhost:${AdminPort}`);

module.exports = {
  NamaBot,
  OwnerPhones,
  ImagePath,
  WaAuthDir,
  WaPairingPhone,
  WaLogLevel,
  WaAllowSelfChat,
  WaDebug,
  WaGroupMode,
  WaGroupInviteUrl,
  WaRequireGroupMember,
  WaRequireVerification,
  WaAutoSendBackup,
  WaHumanPace,
  Shomerch,
  ChannelStore,
  CS,
  OWNER_CONTACT_TEXT,
  OWNER_CONTACT_URL,
  JamBackup,
  AdminPort,
  AdminWebUrl,
  normalizePhoneDigits,
  parseOwnerPhones,
  normalizeHttpUrl,
  parseBool,
};
