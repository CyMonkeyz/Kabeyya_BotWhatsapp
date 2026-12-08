'use strict';

const crypto = require('crypto');
const {
  verifyWebhookSignature,
  formatShomerchUserError,
  createShomerchClient,
  ShomerchError,
} = require('../lib/shomerchClient');

describe('lib/shomerchClient', () => {
  test('verifies valid HMAC webhook signature and rejects expired or tampered signatures', () => {
    const secret = 'whsec_test_123456';
    const rawBody = JSON.stringify({ event: 'payment.paid', data: { ref_id: 'ORD-1' } });
    const nowMs = 1_700_000_000_000;
    const timestamp = String(Math.floor(nowMs / 1000));
    const sig = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');

    const ok = verifyWebhookSignature({ rawBody, timestamp, signature: sig, secret, nowMs });
    expect(ok.ok).toBe(true);

    const bad = verifyWebhookSignature({ rawBody, timestamp, signature: '0'.repeat(64), secret, nowMs });
    expect(bad.ok).toBe(false);
    expect(bad.reason).toBe('SIGNATURE_MISMATCH');

    const expired = verifyWebhookSignature({
      rawBody,
      timestamp: String(Math.floor((nowMs - 400_000) / 1000)),
      signature: sig,
      secret,
      nowMs,
    });
    expect(expired.ok).toBe(false);
    expect(expired.reason).toBe('TIMESTAMP_EXPIRED');
  });

  test('maps SHOMERCH errors into WhatsApp Markdown messages without HTML tags', () => {
    const err = new ShomerchError('Nominal terlalu kecil', { status: 422, code: 'AMOUNT_TOO_SMALL' });
    const mapped = formatShomerchUserError(err);
    expect(mapped.text.includes('*Nominal QRIS tidak valid*')).toBe(true);
    expect(mapped.text.includes('<b>')).toBe(false);
    expect(mapped.notifyOwner).toBe(false);

    const maint = formatShomerchUserError(new ShomerchError('Maint', { status: 503, code: 'GATEWAY_MAINTENANCE' }));
    expect(maint.notifyOwner).toBe(true);
  });

  test('createQrisTransaction validates minimum amount and sends X-API-Key header', async () => {
    let captured = null;
    const client = createShomerchClient({
      apiKey: 'str-live-abc',
      httpClient: {
        request: async (cfg) => {
          captured = cfg;
          return {
            status: 200,
            headers: { 'x-ratelimit-limit': '30', 'x-ratelimit-remaining': '29' },
            data: { success: true, data: { id: 'tx_1', ref_id: 'ORD-1', total_amount: 15021, qr_string: '000201' } },
          };
        },
      },
    });
    const tx = await client.createQrisTransaction({ refId: 'ORD-1', amount: 15000 });
    expect(tx.total_amount).toBe(15021);
    expect(captured.headers['X-API-Key']).toBe('str-live-abc');
  });
});
