'use strict';

const { normalizeWhatsappId } = require('./waJid');

function parsePayload(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function normalizeKey(userId) {
  const clean = normalizeWhatsappId(userId) || String(userId || '').trim();
  return clean;
}

function createPendingFlowRepository({ db } = {}) {
  const tableFor = (type) => (type === 'topup' ? 'pending_topups' : 'pending_orders');

  const get = (type, whatsappId) => {
    const key = normalizeKey(whatsappId);
    if (!key) return null;
    const row = db.prepare(`SELECT payload FROM ${tableFor(type)} WHERE whatsapp_id = ?`).get(key);
    return row ? parsePayload(row.payload) : null;
  };

  const set = (type, whatsappId, payload) => {
    const key = normalizeKey(whatsappId);
    if (!key) throw new Error('WHATSAPP_ID_REQUIRED');
    const table = tableFor(type);
    db.prepare(`
      INSERT INTO ${table} (whatsapp_id, payload, created_at, updated_at)
      VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT(whatsapp_id) DO UPDATE SET
        payload = excluded.payload,
        updated_at = CURRENT_TIMESTAMP
    `).run(key, JSON.stringify(payload ?? {}));
    return payload;
  };

  const remove = (type, whatsappId) => {
    const key = normalizeKey(whatsappId);
    if (!key) return false;
    return db.prepare(`DELETE FROM ${tableFor(type)} WHERE whatsapp_id = ?`).run(key).changes > 0;
  };

  const exists = (type, whatsappId) => {
    const key = normalizeKey(whatsappId);
    if (!key) return false;
    return Boolean(db.prepare(`SELECT 1 FROM ${tableFor(type)} WHERE whatsapp_id = ?`).get(key));
  };

  return { get, set, remove, exists };
}

module.exports = { createPendingFlowRepository };
