'use strict';

/**
 * Utilitas normalisasi nomor telepon & JID WhatsApp (Baileys v7).
 *
 * Strategi identitas user:
 * - Jika pengirim memiliki JID nomor telepon (`628...@s.whatsapp.net`), maka
 *   `whatsappId` = `'628...'` (hanya digit, awalan 0 dinormalisasi ke 62).
 * - Jika pengirim hanya tersedia sebagai `@lid` (Linked ID di Baileys v7),
 *   utamakan `remoteJidAlt` / `participantAlt` / `senderPn` yang berbentuk PN.
 *   Bila tetap hanya ada `@lid`, gunakan `'lid:<id>'` sebagai `whatsappId` unik
 *   dan simpan JID aslinya di kolom `users.jid` agar balasan & notifikasi tetap terkirim.
 */

function normalizePhone(raw = '') {
  const str = String(raw || '').trim();
  if (!str) return '';
  if (str.includes('@')) {
    const [userPart, server] = str.split('@');
    const cleanUser = String(userPart || '').split(':')[0];
    if (String(server || '').toLowerCase() === 'lid') {
      const lidDigits = cleanUser.replace(/[^a-zA-Z0-9._-]/g, '');
      return lidDigits ? `lid:${lidDigits}` : '';
    }
    const digits = cleanUser.replace(/[^0-9]/g, '');
    if (!digits) return '';
    return digits.startsWith('0') ? `62${digits.slice(1)}` : digits;
  }
  if (str.toLowerCase().startsWith('lid:')) {
    const clean = str.slice(4).replace(/[^a-zA-Z0-9._-]/g, '');
    return clean ? `lid:${clean}` : '';
  }
  const digits = str.replace(/[^0-9]/g, '');
  if (!digits) return '';
  return digits.startsWith('0') ? `62${digits.slice(1)}` : digits;
}

function normalizeWhatsappId(raw = '') {
  return normalizePhone(raw);
}

function isGroupJid(jid = '') {
  return String(jid || '').trim().toLowerCase().endsWith('@g.us');
}

function isStatusOrBroadcastJid(jid = '') {
  const clean = String(jid || '').trim().toLowerCase();
  return clean === 'status@broadcast' || clean.endsWith('@broadcast') || clean.endsWith('@newsletter');
}

function isLidJid(jid = '') {
  return String(jid || '').trim().toLowerCase().endsWith('@lid');
}

function isPnJid(jid = '') {
  const lower = String(jid || '').trim().toLowerCase();
  return lower.endsWith('@s.whatsapp.net') || lower.endsWith('@c.us');
}

function stripJidDevice(jid = '') {
  const str = String(jid || '').trim();
  if (!str.includes('@')) return str;
  const [userPart, server] = str.split('@');
  const baseUser = String(userPart || '').split(':')[0];
  return `${baseUser}@${server}`;
}

function toTargetJid(idOrJid = '', savedJid = '') {
  const raw = String(idOrJid || '').trim();
  if (raw.includes('@')) return stripJidDevice(raw);
  if (savedJid && String(savedJid).includes('@')) return stripJidDevice(savedJid);
  const norm = normalizeWhatsappId(raw);
  if (!norm) return '';
  if (norm.startsWith('lid:')) return `${norm.slice(4)}@lid`;
  return `${norm}@s.whatsapp.net`;
}

/**
 * Ekstrak identitas pengirim dari objek pesan Baileys `WAMessage`.
 * Mengembalikan `{ chatJid, replyJid, whatsappId, isGroup, pushName }`.
 */
function extractSenderIdentity(waMsg = {}) {
  const key = waMsg?.key || {};
  const chatJid = stripJidDevice(key.remoteJid || '');
  const group = isGroupJid(chatJid);

  const candidates = group
    ? [key.participantAlt, key.participant, waMsg?.participant]
    : [key.remoteJidAlt, key.remoteJid, key.participantAlt, key.participant];

  let pnJid = '';
  let fallbackJid = '';
  for (const cand of candidates) {
    const clean = stripJidDevice(cand || '');
    if (!clean) continue;
    if (!fallbackJid) fallbackJid = clean;
    if (isPnJid(clean)) {
      pnJid = clean;
      break;
    }
  }

  const chosenIdentityJid = pnJid || fallbackJid || chatJid;
  const whatsappId = normalizeWhatsappId(chosenIdentityJid);
  // Di Baileys v7, balas ke chatJid persis tempat pesan masuk (termasuk @lid)
  // agar sesi enkripsi Signal cocok, sementara whatsappId tetap kanonis (628...).
  const replyJid = chatJid || pnJid || toTargetJid(whatsappId);
  // Untuk pesan grup, senderDmJid selalu menunjuk ke JID pribadi pengirim (tidak pernah @g.us).
  const senderDmJid = group
    ? (pnJid || (fallbackJid && !isGroupJid(fallbackJid) ? fallbackJid : '') || toTargetJid(whatsappId))
    : replyJid;
  const pushName = String(waMsg?.pushName || '').trim();

  return {
    chatJid,
    replyJid,
    senderJid: chosenIdentityJid,
    senderDmJid,
    whatsappId,
    isGroup: group,
    pushName,
  };
}

function formatPhoneDisplay(whatsappId = '') {
  const id = String(whatsappId || '').trim();
  if (!id) return '-';
  if (id.startsWith('lid:')) return id;
  return `+${id}`;
}

module.exports = {
  normalizePhone,
  normalizeWhatsappId,
  isGroupJid,
  isStatusOrBroadcastJid,
  isLidJid,
  isPnJid,
  stripJidDevice,
  toTargetJid,
  extractSenderIdentity,
  formatPhoneDisplay,
};
