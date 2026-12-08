'use strict';

const crypto = require('crypto');
const axios = require('axios');

const DEFAULT_BASE_URL = 'https://shomerch.web.id/api/v1';
const MIN_QRIS_AMOUNT_IDR = 1000;

class ShomerchError extends Error {
  constructor(message, {
    status = 0,
    code = 'SHOMERCH_ERROR',
    retryAfter = null,
    provider = null,
    requestId = null,
    details = null,
    rateLimit = null,
  } = {}) {
    super(message || code);
    this.name = 'ShomerchError';
    this.status = Number(status || 0);
    this.code = String(code || 'SHOMERCH_ERROR');
    this.retryAfter = Number.isFinite(Number(retryAfter)) && Number(retryAfter) > 0
      ? Math.ceil(Number(retryAfter))
      : null;
    this.provider = provider || null;
    this.requestId = requestId || null;
    this.details = details || null;
    this.rateLimit = rateLimit || null;
  }
}

function parseRateLimitHeaders(headers = {}) {
  const get = (key) => headers?.[key] ?? headers?.[key.toLowerCase()];
  const limit = Number(get('x-ratelimit-limit'));
  const remaining = Number(get('x-ratelimit-remaining'));
  const reset = Number(get('x-ratelimit-reset'));
  const retryAfter = Number(get('retry-after'));
  return {
    limit: Number.isFinite(limit) ? limit : null,
    remaining: Number.isFinite(remaining) ? remaining : null,
    resetAt: Number.isFinite(reset) && reset > 0 ? reset * 1000 : null,
    retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
  };
}

function verifyWebhookSignature({
  rawBody,
  timestamp,
  signature,
  secret,
  nowMs = Date.now(),
  maxAgeSeconds = 300,
} = {}) {
  const signingSecret = String(secret || '').trim();
  if (!signingSecret) {
    return { ok: false, reason: 'WEBHOOK_SECRET_NOT_CONFIGURED' };
  }
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || tsNum <= 0) {
    return { ok: false, reason: 'INVALID_TIMESTAMP' };
  }
  const ageSeconds = Math.abs(nowMs / 1000 - tsNum);
  if (ageSeconds > Number(maxAgeSeconds || 300)) {
    return { ok: false, reason: 'TIMESTAMP_EXPIRED' };
  }
  const raw = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
  const cleanSig = String(signature || '').trim().replace(/^sha256=/i, '');
  if (!cleanSig || !/^[a-f0-9]+$/i.test(cleanSig)) {
    return { ok: false, reason: 'INVALID_SIGNATURE_FORMAT' };
  }
  const expected = crypto
    .createHmac('sha256', signingSecret)
    .update(`${timestamp}.${raw}`)
    .digest('hex');

  const actualBuf = Buffer.from(cleanSig.toLowerCase(), 'utf8');
  const expectedBuf = Buffer.from(expected.toLowerCase(), 'utf8');
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return { ok: false, reason: 'SIGNATURE_MISMATCH' };
  }
  return { ok: true, reason: null };
}

/**
 * Mapping error SHOMERCH ke pesan WhatsApp ramah pembeli + flag alert untuk Owner.
 */
function formatShomerchUserError(error) {
  const code = String(error?.code || '').toUpperCase();
  const retryAfter = Number(error?.retryAfter || 0);
  const waitHint = retryAfter > 0 ? ` (±${retryAfter} detik)` : '';

  switch (code) {
    case 'AMOUNT_TOO_SMALL':
    case 'VALIDATION_ERROR':
      return {
        text: '⚠️ *Nominal QRIS tidak valid*\nMinimal pembayaran QRIS adalah *Rp1.000* (bilangan bulat). Gunakan metode *Saldo* atau tambah jumlah pembelian.',
        retryable: false,
        notifyOwner: false,
      };
    case 'NOMINAL_IN_USE':
      return {
        text: `⏳ *Nominal ini sedang dipakai pesanan lain*\nSilakan coba lagi sebentar lagi${waitHint}, ubah jumlah pembelian, atau bayar instan menggunakan *Saldo*.`,
        retryable: true,
        notifyOwner: false,
      };
    case 'UNIQUE_CODE_EXHAUSTED':
      return {
        text: '⏳ *Antrean nominal pembayaran sedang penuh*\nSemua slot kode unik untuk nominal ini sedang aktif. Coba lagi 1–2 menit lagi atau gunakan *Saldo*.',
        retryable: true,
        notifyOwner: false,
      };
    case 'RATE_LIMITED':
      return {
        text: `⏳ *Server pembayaran sedang sibuk*\nTunggu sebentar${waitHint} lalu ulangi permintaan QRIS.`,
        retryable: true,
        notifyOwner: false,
      };
    case 'QUOTA_EXCEEDED':
      return {
        text: '⚠️ *Kuota transaksi QRIS harian sedang penuh*\nSementara silakan gunakan metode *Saldo* atau hubungi admin.',
        retryable: false,
        notifyOwner: true,
        ownerDetail: error?.message || 'Kuota transaksi harian SHOMERCH habis.',
      };
    case 'GATEWAY_MAINTENANCE':
      return {
        text: `🛠️ *Layanan QRIS sedang pemeliharaan sementara*\nSilakan coba lagi sebentar lagi${waitHint} atau bayar instan menggunakan *Saldo*.`,
        retryable: true,
        notifyOwner: true,
        ownerDetail: `${error?.provider ? `[${error.provider}] ` : ''}${error?.message || `Gateway ${error?.provider || 'QRIS'} sedang maintenance.`}`,
      };
    case 'SUBSCRIPTION_INACTIVE':
    case 'MERCHANT_NOT_CONNECTED':
    case 'MERCHANT_SESSION_EXPIRED':
    case 'ACCOUNT_SUSPENDED':
    case 'INVALID_API_KEY':
    case 'QRIS_BUILD_FAILED':
    case 'SHOMERCH_NOT_CONFIGURED':
      return {
        text: '⚠️ *Pembayaran QRIS sedang tidak tersedia sementara*\nAdmin sudah diberi tahu. Silakan gunakan metode *Saldo* atau hubungi admin.',
        retryable: false,
        notifyOwner: true,
        ownerDetail: `[${code}] ${error?.message || 'Periksa konfigurasi & koneksi merchant di Dashboard SHOMERCH.'}`,
      };
    default:
      return {
        text: '⚠️ *QRIS belum berhasil dibuat*\nKoneksi ke server pembayaran lagi terganggu sebentar. Silakan coba lagi beberapa detik lagi ya.',
        retryable: true,
        notifyOwner: Boolean(error?.status && error.status >= 400 && error.status !== 404),
        ownerDetail: `[${code || 'UNKNOWN'}${error?.status ? ` HTTP ${error.status}` : ''}] ${error?.message || 'Gagal membuat QRIS di SHOMERCH.'}`,
      };
  }
}

function createShomerchClient({
  baseUrl = DEFAULT_BASE_URL,
  apiKey = '',
  webhookSecret = '',
  qrExpiresIn = 720,
  timeoutMs = 10_000,
  httpClient = null,
} = {}) {
  const cleanBaseUrl = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const cleanApiKey = String(apiKey || '').trim();
  const cleanWebhookSecret = String(webhookSecret || '').trim();
  const defaultExpiresIn = Math.min(1800, Math.max(60, Number(qrExpiresIn || 720) || 720));

  const client = httpClient || axios.create({
    baseURL: cleanBaseUrl,
    timeout: timeoutMs,
  });

  let lastRateLimit = { limit: null, remaining: null, resetAt: null, retryAfter: null };
  let retryAfterUntil = 0;

  const isConfigured = () => Boolean(cleanApiKey);
  const hasWebhookSecret = () => Boolean(cleanWebhookSecret);

  async function request(method, endpoint, { params, data, responseType } = {}) {
    if (!cleanApiKey) {
      throw new ShomerchError('SHOMERCH_API_KEY belum dikonfigurasi di .env.', {
        status: 0,
        code: 'SHOMERCH_NOT_CONFIGURED',
      });
    }

    try {
      const response = await client.request({
        method,
        url: endpoint,
        params,
        data,
        responseType,
        headers: {
          'X-API-Key': cleanApiKey,
          ...(data !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
      });
      const rl = parseRateLimitHeaders(response.headers || {});
      if (rl.limit !== null || rl.remaining !== null) {
        lastRateLimit = rl;
      }
      if (responseType === 'arraybuffer') {
        return Buffer.from(response.data);
      }
      if (!response.data || response.data.success === false) {
        const errBody = response.data?.error || {};
        throw new ShomerchError(errBody.message || 'Permintaan ke SHOMERCH gagal.', {
          status: response.status,
          code: errBody.code || 'SHOMERCH_ERROR',
          retryAfter: errBody.retry_after || rl.retryAfter,
          provider: errBody.provider,
          requestId: errBody.request_id,
          details: errBody.details,
          rateLimit: rl,
        });
      }
      return response.data.data;
    } catch (err) {
      if (err instanceof ShomerchError) throw err;
      const status = Number(err?.response?.status || 0);
      const rl = parseRateLimitHeaders(err?.response?.headers || {});
      if (rl.limit !== null || rl.remaining !== null) {
        lastRateLimit = rl;
      }
      let errBody = err?.response?.data?.error || null;
      if (!errBody && Buffer.isBuffer(err?.response?.data)) {
        try {
          errBody = JSON.parse(err.response.data.toString('utf8'))?.error || null;
        } catch {}
      }
      const fallbackMessage = typeof err?.response?.data === 'string' && err.response.data.trim()
        ? err.response.data.trim().slice(0, 180)
        : (err?.response?.data?.message || err?.message || 'Gagal menghubungi server SHOMERCH.');
      const retryAfter = Number(errBody?.retry_after || rl.retryAfter || 0) || null;
      if (status === 429 && retryAfter) {
        retryAfterUntil = Math.max(retryAfterUntil, Date.now() + retryAfter * 1000);
      }
      throw new ShomerchError(
        errBody?.message || fallbackMessage,
        {
          status,
          code: errBody?.code || (status ? `HTTP_${status}` : (err?.code || 'NETWORK_ERROR')),
          retryAfter,
          provider: errBody?.provider || null,
          requestId: errBody?.request_id || null,
          details: errBody?.details || null,
          rateLimit: rl,
        }
      );
    }
  }

  async function ping() {
    return request('GET', '/ping');
  }

  async function getMe() {
    return request('GET', '/me');
  }

  async function createQrisTransaction({
    refId,
    amount,
    expiresIn = defaultExpiresIn,
    customer,
    callbackUrl,
    metadata,
  } = {}) {
    const cleanRefId = String(refId || '').trim();
    const numericAmount = Math.round(Number(amount || 0));
    if (!cleanRefId) {
      throw new ShomerchError('ref_id transaksi wajib diisi.', { status: 422, code: 'VALIDATION_ERROR' });
    }
    if (!Number.isSafeInteger(numericAmount) || numericAmount < MIN_QRIS_AMOUNT_IDR) {
      throw new ShomerchError(`Nominal QRIS minimal Rp${MIN_QRIS_AMOUNT_IDR}.`, {
        status: 422,
        code: 'AMOUNT_TOO_SMALL',
      });
    }
    const clampedExpires = Math.min(1800, Math.max(60, Math.round(Number(expiresIn || defaultExpiresIn) || 300)));
    const payload = {
      ref_id: cleanRefId,
      method: 'qris',
      amount: numericAmount,
      expires_in: clampedExpires,
    };
    if (customer && typeof customer === 'object') {
      const cleanCustomer = {};
      if (customer.name) cleanCustomer.name = String(customer.name).slice(0, 120);
      if (customer.email) cleanCustomer.email = String(customer.email).slice(0, 160);
      if (Object.keys(cleanCustomer).length) payload.customer = cleanCustomer;
    }
    if (callbackUrl) payload.callback_url = String(callbackUrl).trim();
    if (metadata && typeof metadata === 'object') payload.metadata = metadata;

    return request('POST', '/transactions', { data: payload });
  }

  async function getTransaction(refId) {
    const cleanRefId = String(refId || '').trim();
    if (!cleanRefId) {
      throw new ShomerchError('ref_id wajib diisi.', { status: 422, code: 'VALIDATION_ERROR' });
    }
    return request('GET', `/transactions/${encodeURIComponent(cleanRefId)}`);
  }

  async function listTransactions({ status, updatedSince, from, to, page, limit } = {}) {
    const params = {};
    if (status) params.status = String(status).trim().toUpperCase();
    if (updatedSince) params.updated_since = String(updatedSince).trim();
    if (from) params.from = String(from).trim();
    if (to) params.to = String(to).trim();
    if (page) params.page = Number(page);
    if (limit) params.limit = Math.min(100, Math.max(1, Number(limit)));
    return request('GET', '/transactions', { params });
  }

  async function cancelTransaction(refId, { ignoreAlreadyFinal = true } = {}) {
    const cleanRefId = String(refId || '').trim();
    if (!cleanRefId) return null;
    try {
      return await request('POST', `/transactions/${encodeURIComponent(cleanRefId)}/cancel`);
    } catch (error) {
      if (
        ignoreAlreadyFinal
        && error instanceof ShomerchError
        && ['TRANSACTION_NOT_PENDING', 'TRANSACTION_NOT_FOUND'].includes(error.code)
      ) {
        return { ignored: true, code: error.code };
      }
      throw error;
    }
  }

  async function fetchQrImageBuffer(refId, size = 512) {
    const cleanRefId = String(refId || '').trim();
    const clampedSize = Math.min(1024, Math.max(120, Math.round(Number(size || 512) || 512)));
    return request('GET', `/transactions/${encodeURIComponent(cleanRefId)}/qr.png`, {
      params: { size: clampedSize },
      responseType: 'arraybuffer',
    });
  }

  async function getMutations({ direction, from, to, page, limit } = {}) {
    const params = {};
    if (direction) params.direction = String(direction).trim().toUpperCase();
    if (from) params.from = String(from).trim();
    if (to) params.to = String(to).trim();
    if (page) params.page = Number(page);
    if (limit) params.limit = Math.min(100, Math.max(1, Number(limit)));
    return request('GET', '/mutations', { params });
  }

  function verifyWebhook(params) {
    return verifyWebhookSignature({
      ...params,
      secret: params?.secret ?? cleanWebhookSecret,
    });
  }

  return {
    baseUrl: cleanBaseUrl,
    defaultExpiresIn,
    isConfigured,
    hasWebhookSecret,
    getRateLimitState: () => ({ ...lastRateLimit, retryAfterUntil }),
    isRateLimitedNow: (nowMs = Date.now()) => retryAfterUntil > nowMs,
    ping,
    getMe,
    createQrisTransaction,
    getTransaction,
    listTransactions,
    cancelTransaction,
    fetchQrImageBuffer,
    getMutations,
    verifyWebhook,
  };
}

module.exports = {
  DEFAULT_BASE_URL,
  MIN_QRIS_AMOUNT_IDR,
  ShomerchError,
  parseRateLimitHeaders,
  verifyWebhookSignature,
  formatShomerchUserError,
  createShomerchClient,
};
