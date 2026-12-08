'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

if (!process.env.DB_PATH) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kabeyya-wa-api-'));
  process.env.DB_PATH = path.join(tmpDir, 'test.sqlite');
  process.env.SKIP_LEGACY_JSON_MIGRATION = '1';
  process.env.ADMIN_USERNAME = 'admin';
  process.env.ADMIN_PASSWORD = 'test-password-123';
  process.env.ADMIN_SESSION_SECRET = 'test-session-secret-minimum-32-characters-long';
}

const db = require('../lib/db');
const { startAdminServer } = require('../admin/server');

async function requestJson(baseUrl, pathname, { method = 'GET', body, cookie = '', csrf = '' } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get('set-cookie') || '';
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, cookie: setCookie.split(';')[0] || cookie };
}

describe('admin/server.js WhatsApp API', () => {
  test('health, auth, waitlist WA notify on bulk restock, user saldo, CSV export, and broadcast disabled', async () => {
    const waSent = [];
    const mockBot = {
      isConnected: () => true,
      getStatus: () => ({ connected: true, user: { id: '628000111222@s.whatsapp.net', name: 'KabeyyaWA' } }),
      sendText: async (target, text) => { waSent.push({ target, text }); },
    };

    const instance = startAdminServer({
      port: 0,
      host: '127.0.0.1',
      bot: mockBot,
      waitlistDelayMs: 0,
    });

    try {
      if (!instance.server.listening) {
        await new Promise((resolve) => instance.server.once('listening', resolve));
      }
      const { port } = instance.server.address();
      const baseUrl = `http://127.0.0.1:${port}`;

      // 1. Health includes whatsapp status and omits broadcast
      const health = await requestJson(baseUrl, '/api/health');
      expect(health.status).toBe(200);
      expect(health.data.ready).toBe(true);
      expect(health.data.whatsapp.connected).toBe(true);
      expect(health.data.broadcast).toBe(undefined);

      // 2. Login
      const login = await requestJson(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { username: process.env.ADMIN_USERNAME || 'admin', password: process.env.ADMIN_PASSWORD || 'test-password-123' },
      });
      expect(login.status).toBe(200);
      const cookie = login.cookie;
      const csrf = login.data.csrfToken;

      // 3. Broadcast endpoints are removed (404)
      const bcRes = await requestJson(baseUrl, '/api/broadcasts', { cookie });
      expect(bcRes.status).toBe(404);

      // 4. Settings omit Force Join
      const settingsRes = await requestJson(baseUrl, '/api/settings', { cookie });
      expect(settingsRes.status).toBe(200);
      expect(settingsRes.data.settings.FORCE_JOIN_ENABLED).toBe(undefined);

      // 5. Create category & product, add waitlist subscriber, bulk restock triggers WA DM
      await requestJson(baseUrl, '/api/categories', {
        method: 'POST',
        cookie,
        csrf,
        body: { name: 'Music', credential_requirement: 'none', active: true },
      });
      const prodRes = await requestJson(baseUrl, '/api/products', {
        method: 'POST',
        cookie,
        csrf,
        body: { nama: 'Spotify Ind', kode: 'SPOT1B', category: 'Music', harga: 12000, active: true },
      });
      expect(prodRes.status).toBe(200);
      const productId = prodRes.data.product.id;

      db.ensureUser('628555111222', { first_name: 'Nadia' });
      db.subscribeStockAlert('628555111222', productId);

      const restockRes = await requestJson(baseUrl, `/api/products/${productId}/stock/bulk-add`, {
        method: 'POST',
        cookie,
        csrf,
        body: { text: 'spot1@mail.com:pw1\nspot2@mail.com:pw2' },
      });
      expect(restockRes.status).toBe(200);
      expect(restockRes.data.added).toBe(2);
      expect(restockRes.data.waitlistNotified).toBe(1);
      expect(waSent.length).toBe(1);
      expect(waSent[0].target).toBe('628555111222');
      expect(waSent[0].text.includes('beli SPOT1B')).toBe(true);

      // 6. Adjust saldo for WhatsApp user
      const saldoRes = await requestJson(baseUrl, '/api/users/628555111222/saldo', {
        method: 'POST',
        cookie,
        csrf,
        body: { mode: 'add', amount: 30000, reason: 'Bonus awal' },
      });
      expect(saldoRes.status).toBe(200);
      expect(saldoRes.data.user.saldo).toBe(30000);

      // 7. Reject decimal/overflow saldo and >5000 bulk restock lines
      const badSaldo = await requestJson(baseUrl, '/api/users/628555111222/saldo', {
        method: 'POST',
        cookie,
        csrf,
        body: { mode: 'add', amount: 12.5, reason: 'Bad float' },
      });
      expect(badSaldo.status).toBe(400);

      const hugeLines = Array.from({ length: 5005 }, (_, i) => `a${i}@m.com:p`).join('\n');
      const hugeRes = await requestJson(baseUrl, `/api/products/${productId}/stock/bulk-add`, {
        method: 'POST',
        cookie,
        csrf,
        body: { text: hugeLines },
      });
      expect(hugeRes.status).toBe(400);

      // 8. Transactions CSV header uses whatsapp_id
      const csvRes = await requestJson(baseUrl, '/api/transactions/export.csv', { cookie });
      expect(csvRes.status).toBe(200);
      expect(String(csvRes.data).startsWith('id,whatsapp_id,')).toBe(true);
    } finally {
      await instance.close();
    }
  });
});
