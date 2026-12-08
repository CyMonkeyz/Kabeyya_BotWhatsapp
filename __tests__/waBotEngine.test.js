'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

if (!process.env.DB_PATH) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kabeyya-wa-test-'));
  process.env.DB_PATH = path.join(tmpDir, 'test.sqlite');
  process.env.SKIP_LEGACY_JSON_MIGRATION = '1';
  process.env.ADMIN_USERNAME = 'admin';
  process.env.ADMIN_PASSWORD = 'test-password-123';
  process.env.ADMIN_SESSION_SECRET = 'test-session-secret-minimum-32-characters-long';
}

const db = require('../lib/db');
const { createWhatsAppBotEngine } = require('../lib/waBotEngine');
const { createPaymentVerificationService } = require('../lib/paymentVerification');

function createMockWaClient() {
  const sent = [];
  return {
    sent,
    isConnected: () => true,
    getStatus: () => ({ connected: true, user: { id: '628000000000:1@s.whatsapp.net', name: 'KabeyyaBot' } }),
    sendText: async (target, text) => {
      sent.push({ type: 'text', target, text });
      return { key: { id: `m_${sent.length}` } };
    },
    sendImage: async (target, image, caption) => {
      sent.push({ type: 'image', target, image, caption });
      return { key: { id: `m_${sent.length}` } };
    },
    sendDocument: async (target, file, fileName, caption) => {
      sent.push({ type: 'document', target, file, fileName, caption });
      return { key: { id: `m_${sent.length}` } };
    },
  };
}

function makeMsg(whatsappId, text, extra = {}) {
  const jid = `${whatsappId}@s.whatsapp.net`;
  return {
    chatJid: extra.chatJid || jid,
    replyJid: extra.replyJid || jid,
    senderJid: jid,
    whatsappId,
    isGroup: Boolean(extra.isGroup),
    pushName: extra.pushName || 'Tester',
    text,
  };
}

describe('lib/waBotEngine integration flows', () => {
  const waClient = createMockWaClient();
  const createdQris = [];
  const mockShomerch = {
    isConfigured: () => true,
    hasWebhookSecret: () => false,
    isRateLimitedNow: () => false,
    createQrisTransaction: async ({ refId, amount }) => {
      const tx = {
        id: `sm_${refId}`,
        ref_id: refId,
        amount,
        total_amount: amount + 23,
        status: 'PENDING',
        qr_string: '00020101021226580016ID.CO.QRIS.WWW0215ID12345678901235204549953033605802ID5911KABEYYA B2B6007JAKARTA6304ABCD',
      };
      createdQris.push(tx);
      return tx;
    },
    cancelTransaction: async () => ({ status: 'CANCELED' }),
    getTransaction: async (refId) => ({
      id: `sm_${refId}`,
      ref_id: refId,
      total_amount: (createdQris.find((t) => t.ref_id === refId)?.total_amount) || 0,
      status: 'PAID',
    }),
    listTransactions: async () => ({ transactions: [] }),
  };

  const qrDataDir = path.dirname(process.env.DB_PATH);
  const engine = createWhatsAppBotEngine({
    db,
    waClient,
    shomerchClient: mockShomerch,
    settings: {
      NamaBot: 'Kabeyya WA Test',
      OwnerPhones: ['628999000111'],
      AdminWebUrl: 'http://localhost:3000',
      ImagePath: path.resolve(__dirname, '..', 'KabeyyaImage.jpg'),
      Shomerch: { QrExpiresIn: 720 },
    },
    dataDir: qrDataDir,
    rootDir: path.resolve(__dirname, '..'),
    logger: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
  });

  const verifier = createPaymentVerificationService({
    shomerchClient: mockShomerch,
    listPendingFlows: () => engine.listPendingPaymentFlows(),
    getPendingFlow: (flowType, whatsappId) => db.getPendingFlow(flowType, whatsappId),
    finalizeFlow: (flow, meta) => engine.finalizeVerifiedPayment(flow, meta),
    expireFlow: (flow, meta) => engine.expireVerifiedPayment(flow, meta),
    isProviderUsed: (providerRef) => Boolean(
      db.db.prepare('SELECT 1 FROM mutasi_used WHERE key = ?').get(String(providerRef || ''))
    ),
    manualCooldownMs: 0,
    logger: { info: () => {}, error: () => {} },
  });
  engine.setPaymentVerifier(verifier);

  // Seed category, products, stock, voucher, and log/testimoni groups
  db.createCategory({ name: 'Streaming', credential_requirement: 'none', active: true });
  db.createCategory({ name: 'Invite', credential_requirement: 'email', active: true });
  const prod = db.createProductWithBulkTiers({
    nama: 'Netflix Private 1B',
    kode: 'NFLX1B',
    category: 'Streaming',
    harga: 20000,
    deskripsi: 'Akun private full garansi',
    snk: 'Dilarang ganti password',
    has_tmail: true,
    tmail_access: 'https://tmail.example.com/nflx',
    active: true,
    bulkTiers: [{ min_qty: 2, price_per_unit: 18000 }],
  });
  db.addStock(prod.id, ['acc1@mail.com:pass1', 'acc2@mail.com:pass2', 'acc3@mail.com:pass3']);

  const emptyProd = db.createProduct({
    nama: 'Canva Pro',
    kode: 'CANVA1B',
    category: 'Invite',
    harga: 10000,
    active: true,
  });

  db.createVoucher({ kode: 'HEMAT5K', produk: ['all'], potongan: 5000, limit: 5, active: true });
  db.setSetting('WA_LOG_GROUP', '120363000000000001@g.us');
  db.setSetting('WA_TESTIMONI_GROUP', '120363000000000002@g.us');

  test('menu, browse categories, checkout with bulk tier + voucher, and pay via Saldo', async () => {
    const buyer = '628111222333';
    db.setSaldo(buyer, 50000);

    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, 'menu', { pushName: 'Sari' }));
    expect(waClient.sent.length).toBe(1);
    expect((waClient.sent[0].caption || waClient.sent[0].text).includes('MENU UTAMA')).toBe(true);

    // Choose 1 (Categories) -> 1 (Streaming) -> 1 (Netflix) -> qty 2 (triggers bulk tier 18.000)
    await engine.handleIncomingMessage(makeMsg(buyer, '1'));
    expect(waClient.sent[waClient.sent.length - 1].text.includes('KATEGORI PRODUK')).toBe(true);

    await engine.handleIncomingMessage(makeMsg(buyer, 'beli NFLX1B 2'));
    const coText = waClient.sent[waClient.sent.length - 1].text;
    expect(coText.includes('Harga Grosir')).toBe(true);
    expect(coText.includes('36.000')).toBe(true);

    // Apply voucher HEMAT5K -> 36.000 - 5.000 = 31.000
    await engine.handleIncomingMessage(makeMsg(buyer, 'voucher HEMAT5K'));
    const coAfterVoucher = waClient.sent[waClient.sent.length - 1].text;
    expect(coAfterVoucher.includes('31.000')).toBe(true);

    // Choose 2 (Saldo) -> confirm YA
    await engine.handleIncomingMessage(makeMsg(buyer, '2'));
    expect(waClient.sent[waClient.sent.length - 1].text.includes('KONFIRMASI BAYAR SALDO')).toBe(true);

    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, 'ya', { pushName: 'Sari' }));
    const deliveryMsg = waClient.sent.find((m) => m.target === `${buyer}@s.whatsapp.net` && m.text.includes('DATA AKUN KAMU'));
    expect(Boolean(deliveryMsg)).toBe(true);
    expect(deliveryMsg.text.includes('acc1@mail.com | pass1')).toBe(true);
    expect(deliveryMsg.text.includes('acc2@mail.com | pass2')).toBe(true);
    expect(deliveryMsg.text.includes('https://tmail.example.com/nflx')).toBe(true);

    // Check log sent to WA_LOG_GROUP & saldo deducted
    const logMsg = waClient.sent.find((m) => m.target === '120363000000000001@g.us');
    expect(Boolean(logMsg)).toBe(true);
    expect(db.getUserSummary(buyer).saldo).toBe(19000);

    // Send rating 5 -> posts testimoni to WA_TESTIMONI_GROUP
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, 'rate 5', { pushName: 'Sari' }));
    const testiMsg = waClient.sent.find((m) => m.target === '120363000000000002@g.us');
    expect(Boolean(testiMsg)).toBe(true);
    expect(testiMsg.text.includes('TESTIMONI TERVERIFIKASI')).toBe(true);
  });

  test('QRIS checkout creates framed QR image, locks chat, and finalizes on cek', async () => {
    const buyer = '628444555666';
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, 'beli NFLX1B 1', { pushName: 'Dodi' }));
    await engine.handleIncomingMessage(makeMsg(buyer, '1', { pushName: 'Dodi' }));

    const qrMsg = waClient.sent.find((m) => m.type === 'image' && m.caption.includes('TAGIHAN QRIS PESANAN'));
    expect(Boolean(qrMsg)).toBe(true);
    expect(qrMsg.caption.includes('20.023')).toBe(true);

    // While locked, sending "menu" reminds about active QRIS
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, 'menu', { pushName: 'Dodi' }));
    expect(waClient.sent[0].text.includes('Tagihan QRIS Masih Aktif')).toBe(true);

    // Sending "cek" verifies via mockShomerch (PAID) and delivers acc3
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, 'cek', { pushName: 'Dodi' }));
    const delivered = waClient.sent.find((m) => m.target === buyer && m.text.includes('acc3@mail.com | pass3'));
    expect(Boolean(delivered)).toBe(true);
    expect(db.getPendingFlow('order', buyer)).toBeNull();
  });

  test('waitlist subscribe on out-of-stock product and credential-required delivery', async () => {
    const buyer = '628777888999';
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, 'beli CANVA1B'));
    expect(waClient.sent[0].text.includes('Stok produk ini sedang habis')).toBe(true);

    await engine.handleIncomingMessage(makeMsg(buyer, '1'));
    expect(db.hasStockAlert(buyer, emptyProd.id)).toBe(true);

    // Add stock and buy via saldo -> asks for email credential before delivery
    db.addStock(emptyProd.id, ['invite-link-1']);
    db.setSaldo(buyer, 20000);
    await engine.handleIncomingMessage(makeMsg(buyer, 'beli CANVA1B 1'));
    await engine.handleIncomingMessage(makeMsg(buyer, '2'));
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, 'ya'));
    expect(waClient.sent[0].text.includes('EMAIL UNTUK PRODUK')).toBe(true);

    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, 'pembeli@gmail.com'));
    expect(waClient.sent[0].text.includes('invite-link-1')).toBe(true);
  });

  test('owner commands work including /getid in group, /status, /maintenance, and /bc disabled', async () => {
    const owner = '628999000111';
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(owner, '/getid', {
      chatJid: '120363099999999@g.us',
      replyJid: '120363099999999@g.us',
      isGroup: true,
    }));
    expect(waClient.sent[0].target).toBe('120363099999999@g.us');
    expect(waClient.sent[0].text.includes('120363099999999@g.us')).toBe(true);

    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(owner, '/bc halo semua'));
    expect(waClient.sent[0].text.includes('dinonaktifkan')).toBe(true);

    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(owner, '/maintenance on'));
    expect(waClient.sent[0].text.includes('DIAKTIFKAN')).toBe(true);

    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg('628111222333', 'menu'));
    expect(waClient.sent[0].text.includes('TOKO SEDANG PEMELIHARAAN')).toBe(true);

    await engine.handleIncomingMessage(makeMsg(owner, '/maintenance off'));
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(owner, '/status'));
    expect(waClient.sent[0].text.includes('STATUS BOT')).toBe(true);
  });
});
