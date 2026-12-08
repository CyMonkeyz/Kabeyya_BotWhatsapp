'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

if (!process.env.DB_PATH) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kabeyya-wa-sec-'));
  process.env.DB_PATH = path.join(tmpDir, 'test.sqlite');
  process.env.SKIP_LEGACY_JSON_MIGRATION = '1';
  process.env.ADMIN_USERNAME = 'admin';
  process.env.ADMIN_PASSWORD = 'test-password-123';
  process.env.ADMIN_SESSION_SECRET = 'test-session-secret-minimum-32-characters-long';
}

const db = require('../lib/db');
const { createWhatsAppBotEngine, parseTopupAmountInput } = require('../lib/waBotEngine');
const { createPaymentVerificationService } = require('../lib/paymentVerification');
const { createMessageDeduper } = require('../lib/whatsappClient');

function createMockWa() {
  const sent = [];
  return {
    sent,
    isConnected: () => true,
    getStatus: () => ({ connected: true, user: { id: '628000@s.whatsapp.net', name: 'Bot' } }),
    sendText: async (target, text) => { sent.push({ type: 'text', target, text }); },
    sendImage: async (target, image, caption) => { sent.push({ type: 'image', target, image, caption }); },
    sendDocument: async (target, file, fileName, caption) => { sent.push({ type: 'document', target, file, fileName, caption }); },
  };
}

function makeMsg(whatsappId, text, extra = {}) {
  const jid = `${whatsappId}@s.whatsapp.net`;
  return {
    chatJid: jid,
    replyJid: jid,
    senderJid: jid,
    whatsappId,
    isGroup: false,
    pushName: extra.pushName || 'Buyer',
    text,
  };
}

describe('Security & Payment Hardening Audit Suite', () => {
  const qrDataDir = path.dirname(process.env.DB_PATH);
  const ownerPhone = '628999888777';

  db.createCategory({ name: 'SecCat', credential_requirement: 'none', active: true });
  db.createCategory({ name: 'SecCredCat', credential_requirement: 'email_password', active: true });

  test('strict payment verification rejects missing ref_id, zero/missing amount, or non-PAID status', async () => {
    const flow = {
      flowType: 'order',
      whatsappId: '628111000111',
      data: {
        trxid: 'ORD-STRICT-1',
        payment: { status: 'waiting', totalAmount: 15023, startTime: Date.now(), deadline: Date.now() + 720_000 },
      },
    };
    let finalizedCount = 0;
    const svc = createPaymentVerificationService({
      getTransaction: async () => ({ status: 'PENDING' }),
      listPendingFlows: async () => [flow],
      getPendingFlow: async () => flow.data,
      finalizeFlow: async () => { finalizedCount += 1; },
      expireFlow: async () => {},
      logger: { info: () => {}, error: () => {} },
    });

    // Missing total_amount -> MUST be rejected (mismatch), NOT bypassed
    const r1 = await svc.handleWebhookEvent({
      event: 'payment.paid',
      data: { id: 'sm_bad1', ref_id: 'ORD-STRICT-1', total_amount: 0, status: 'PAID' },
    });
    expect(r1.status).toBe('mismatch');

    // Wrong amount -> MUST be rejected
    const r2 = await svc.handleWebhookEvent({
      event: 'payment.paid',
      data: { id: 'sm_bad2', ref_id: 'ORD-STRICT-1', total_amount: 10000, status: 'PAID' },
    });
    expect(r2.status).toBe('mismatch');

    // Non-PAID status inside payment.paid webhook -> MUST be rejected
    const r3 = await svc.handleWebhookEvent({
      event: 'payment.paid',
      data: { id: 'sm_bad3', ref_id: 'ORD-STRICT-1', total_amount: 15023, status: 'PENDING' },
    });
    expect(r3.status).toBe('mismatch');
    expect(finalizedCount).toBe(0);
  });

  test('voucher reservation blocks double-spend across QRIS pending + Saldo, is case-insensitive, and releases on cancel', async () => {
    const prod = db.createProduct({ nama: 'VoucherTestProd', kode: 'VTEST1', category: 'SecCat', harga: 20000, active: true });
    db.addStock(prod.id, ['v1@mail.com:p1', 'v2@mail.com:p2', 'v3@mail.com:p3']);
    db.createVoucher({ kode: 'ONLYONE', produk: ['VTEST1'], potongan: 5000, limit: 1, active: true });

    const wa = createMockWa();
    let remoteStatus = 'PENDING';
    const created = [];
    const shomerch = {
      isConfigured: () => true,
      hasWebhookSecret: () => false,
      isRateLimitedNow: () => false,
      createQrisTransaction: async ({ refId, amount }) => {
        const tx = { id: `sm_${refId}`, ref_id: refId, total_amount: amount + 11, status: 'PENDING', qr_string: '000201010212' };
        created.push(tx);
        return tx;
      },
      getTransaction: async (refId) => ({
        id: `sm_${refId}`,
        ref_id: refId,
        total_amount: created.find((t) => t.ref_id === refId)?.total_amount || 0,
        status: remoteStatus,
      }),
      cancelTransaction: async () => ({ status: 'CANCELED' }),
    };

    const engine = createWhatsAppBotEngine({
      db,
      waClient: wa,
      shomerchClient: shomerch,
      settings: { NamaBot: 'SecBot', OwnerPhones: [ownerPhone], Shomerch: { QrExpiresIn: 720 } },
      dataDir: qrDataDir,
      qrisRateLimit: { capacity: 10, windowMs: 60_000, postCancelCooldownMs: 0 },
      logger: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
    });
    const verifier = createPaymentVerificationService({
      shomerchClient: shomerch,
      listPendingFlows: () => engine.listPendingPaymentFlows(),
      getPendingFlow: (t, id) => db.getPendingFlow(t, id),
      finalizeFlow: (f, m) => engine.finalizeVerifiedPayment(f, m),
      expireFlow: (f, m) => engine.expireVerifiedPayment(f, m),
      isProviderUsed: (ref) => Boolean(db.db.prepare('SELECT 1 FROM mutasi_used WHERE key = ?').get(String(ref || ''))),
      manualCooldownMs: 0,
      logger: { info: () => {}, error: () => {} },
    });
    engine.setPaymentVerifier(verifier);

    const userA = '628100100101';
    const userB = '628100100102';
    db.setSaldo(userB, 50000);

    // User A applies lowercase "onlyone" and starts QRIS (reserves voucher & 1 stock)
    await engine.handleIncomingMessage(makeMsg(userA, 'beli VTEST1 1'));
    await engine.handleIncomingMessage(makeMsg(userA, 'voucher onlyone'));
    expect(wa.sent[wa.sent.length - 1].text.includes('15.000')).toBe(true);
    await engine.handleIncomingMessage(makeMsg(userA, '1')); // QRIS

    // User B tries to apply ONLYONE while User A's QRIS is pending -> REJECTED!
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(userB, 'beli VTEST1 1'));
    await engine.handleIncomingMessage(makeMsg(userB, 'voucher ONLYONE'));
    expect(wa.sent[wa.sent.length - 1].text.includes('belum bisa dipakai')).toBe(true);

    // User A cancels using 2-step confirm: "batal" -> asks confirmation, does NOT cancel yet
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(userA, 'batal'));
    expect(wa.sent[0].text.includes('yakin batal')).toBe(true);
    expect(Boolean(db.getPendingFlow('order', userA))).toBe(true);

    // User A confirms "yakin batal" -> releases voucher & stock!
    await engine.handleIncomingMessage(makeMsg(userA, 'yakin batal'));
    expect(db.getPendingFlow('order', userA)).toBeNull();

    // Now User B CAN apply ONLYONE!
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(userB, 'voucher ONLYONE'));
    expect(wa.sent[wa.sent.length - 1].text.includes('15.000')).toBe(true);
    engine.stop();
  });

  test('2-step cancel refuses to cancel if SHOMERCH already marked PAID and delivers product instead', async () => {
    const prod = db.createProduct({ nama: 'PaidCancelProd', kode: 'PCANC1', category: 'SecCat', harga: 15000, active: true });
    db.addStock(prod.id, ['pcanc@mail.com:secret']);

    const wa = createMockWa();
    let createdTx = null;
    const shomerch = {
      isConfigured: () => true,
      hasWebhookSecret: () => false,
      isRateLimitedNow: () => false,
      createQrisTransaction: async ({ refId, amount }) => {
        createdTx = { id: `sm_${refId}`, ref_id: refId, total_amount: amount + 15, status: 'PENDING', qr_string: '000201' };
        return createdTx;
      },
      getTransaction: async () => ({ ...createdTx, status: 'PAID' }),
      cancelTransaction: async () => { throw new Error('SHOULD_NOT_CANCEL_PAID'); },
    };

    const engine = createWhatsAppBotEngine({
      db,
      waClient: wa,
      shomerchClient: shomerch,
      settings: { NamaBot: 'SecBot', OwnerPhones: [ownerPhone], Shomerch: { QrExpiresIn: 720 } },
      dataDir: qrDataDir,
      qrisRateLimit: { capacity: 10, windowMs: 60_000, postCancelCooldownMs: 0 },
      logger: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
    });
    const verifier = createPaymentVerificationService({
      shomerchClient: shomerch,
      listPendingFlows: () => engine.listPendingPaymentFlows(),
      getPendingFlow: (t, id) => db.getPendingFlow(t, id),
      finalizeFlow: (f, m) => engine.finalizeVerifiedPayment(f, m),
      expireFlow: (f, m) => engine.expireVerifiedPayment(f, m),
      isProviderUsed: (ref) => Boolean(db.db.prepare('SELECT 1 FROM mutasi_used WHERE key = ?').get(String(ref || ''))),
      manualCooldownMs: 0,
      logger: { info: () => {}, error: () => {} },
    });
    engine.setPaymentVerifier(verifier);

    const buyer = '628200200201';
    await engine.handleIncomingMessage(makeMsg(buyer, 'beli PCANC1 1'));
    await engine.handleIncomingMessage(makeMsg(buyer, '1'));

    // Buyer already paid, carelessly types "batal" then "yakin batal"
    await engine.handleIncomingMessage(makeMsg(buyer, 'batal'));
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, 'yakin batal'));

    // MUST deliver account instead of canceling!
    const delivered = wa.sent.find((m) => m.text && m.text.includes('pcanc@mail.com | secret'));
    expect(Boolean(delivered)).toBe(true);
    engine.stop();
  });

  test('stock reservation prevents oversell AND zero-loss auto-refund protects paid QRIS if stock disappears', async () => {
    const prod = db.createProduct({ nama: 'LastOneProd', kode: 'LAST1', category: 'SecCat', harga: 18000, active: true });
    db.addStock(prod.id, ['onlystock@mail.com:pass']);

    const wa = createMockWa();
    let createdTx = null;
    const shomerch = {
      isConfigured: () => true,
      hasWebhookSecret: () => false,
      isRateLimitedNow: () => false,
      createQrisTransaction: async ({ refId, amount }) => {
        createdTx = { id: `sm_${refId}`, ref_id: refId, total_amount: amount + 19, status: 'PENDING', qr_string: '000201' };
        return createdTx;
      },
      getTransaction: async () => ({ ...createdTx, status: 'PAID' }),
      cancelTransaction: async () => ({ status: 'CANCELED' }),
    };

    const engine = createWhatsAppBotEngine({
      db,
      waClient: wa,
      shomerchClient: shomerch,
      settings: { NamaBot: 'SecBot', OwnerPhones: [ownerPhone], Shomerch: { QrExpiresIn: 720 } },
      dataDir: qrDataDir,
      qrisRateLimit: { capacity: 10, windowMs: 60_000, postCancelCooldownMs: 0 },
      logger: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
    });
    const verifier = createPaymentVerificationService({
      shomerchClient: shomerch,
      listPendingFlows: () => engine.listPendingPaymentFlows(),
      getPendingFlow: (t, id) => db.getPendingFlow(t, id),
      finalizeFlow: (f, m) => engine.finalizeVerifiedPayment(f, m),
      expireFlow: (f, m) => engine.expireVerifiedPayment(f, m),
      isProviderUsed: (ref) => Boolean(db.db.prepare('SELECT 1 FROM mutasi_used WHERE key = ?').get(String(ref || ''))),
      manualCooldownMs: 0,
      logger: { info: () => {}, error: () => {} },
    });
    engine.setPaymentVerifier(verifier);

    const userA = '628300300301';
    const userB = '628300300302';

    // User A reserves the last 1 stock via QRIS
    await engine.handleIncomingMessage(makeMsg(userA, 'beli LAST1 1'));
    await engine.handleIncomingMessage(makeMsg(userA, '1'));

    // User B tries to buy LAST1 -> blocked because available stock is now 0!
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(userB, 'beli LAST1 1'));
    expect(wa.sent[0].text.includes('Stok Habis')).toBe(true);

    // Simulate admin manually deleting the product/stock while User A's QRIS is pending
    db.db.prepare('DELETE FROM stock_items WHERE product_id = ?').run(prod.id);

    // User A pays -> SHOMERCH confirms PAID -> Zero-Loss Auto-Refund credits User A's Saldo Dompet + alerts Owner!
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(userA, 'cek'));
    expect(db.getUserSummary(userA).saldo).toBe(18019);
    const refundNotice = wa.sent.find((m) => m.target === userA && m.text.includes('DANA DIKEMBALIKAN KE SALDO'));
    const ownerAlert = wa.sent.find((m) => m.target === ownerPhone && m.text.includes('AUTO_REFUND'));
    expect(Boolean(refundNotice)).toBe(true);
    expect(Boolean(ownerAlert)).toBe(true);
    expect(db.getPendingFlow('order', userA)).toBeNull();
    engine.stop();
  });

  test('detects price change before saldo deduction, enforces 3-minute confirm TTL, and requires confirm on Rp 0 voucher', async () => {
    const prod = db.createProduct({ nama: 'PriceDriftProd', kode: 'PDRIFT1', category: 'SecCat', harga: 10000, active: true });
    db.addStock(prod.id, ['pd1@mail.com:p1', 'pd2@mail.com:p2']);
    db.createVoucher({ kode: 'FREE100', produk: ['PDRIFT1'], potongan: 10000, limit: 2, active: true });

    const wa = createMockWa();
    let fakeNow = Date.now();
    const engine = createWhatsAppBotEngine({
      db,
      waClient: wa,
      shomerchClient: { isConfigured: () => true, hasWebhookSecret: () => false },
      settings: { NamaBot: 'SecBot', OwnerPhones: [ownerPhone], Shomerch: { QrExpiresIn: 720 } },
      dataDir: qrDataDir,
      now: () => fakeNow,
      logger: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
    });

    const buyer = '628400400401';
    db.setSaldo(buyer, 50000);

    // 1. Rp 0 voucher checkout asks confirmation even if user picks "1" (QRIS)
    await engine.handleIncomingMessage(makeMsg(buyer, 'beli PDRIFT1 1'));
    await engine.handleIncomingMessage(makeMsg(buyer, 'voucher FREE100'));
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, '1'));
    expect(wa.sent[0].text.includes('KONFIRMASI KLAIM PESANAN (Rp 0)')).toBe(true);

    // 2. Confirmation expires after 3 minutes -> typing "ya" does NOT accidentally buy
    fakeNow += 4 * 60 * 1000;
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, 'ya'));
    expect(wa.sent[0].text.includes('kedaluwarsa')).toBe(true);
    expect(db.getUserSummary(buyer).saldo).toBe(50000);

    // 3. Price changes while user sits at saldo_confirm -> saldo NOT deducted
    await engine.handleIncomingMessage(makeMsg(buyer, 'beli PDRIFT1 1'));
    await engine.handleIncomingMessage(makeMsg(buyer, '2')); // saldo_confirm at 10.000
    db.updateProduct(prod.id, { harga: 25000 }); // admin raises price!
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, 'ya'));
    expect(wa.sent[0].text.includes('Harga atau promo baru saja berubah')).toBe(true);
    expect(db.getUserSummary(buyer).saldo).toBe(50000);
    engine.stop();
  });

  test('persisted pending_credentials survives full engine restart, QRIS rate limit works, and topup parser is user-friendly', async () => {
    const prod = db.createProduct({ nama: 'CredRestartProd', kode: 'CREST1', category: 'SecCredCat', harga: 5000, active: true });
    db.addStock(prod.id, ['cred-delivery-item-1']);

    const buyer = '628500500501';
    db.setSaldo(buyer, 20000);

    const wa1 = createMockWa();
    const engine1 = createWhatsAppBotEngine({
      db,
      waClient: wa1,
      shomerchClient: { isConfigured: () => true, hasWebhookSecret: () => false },
      settings: { NamaBot: 'SecBot', OwnerPhones: [ownerPhone], Shomerch: { QrExpiresIn: 720 } },
      dataDir: qrDataDir,
      logger: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
    });

    await engine1.handleIncomingMessage(makeMsg(buyer, 'beli CREST1 1'));
    await engine1.handleIncomingMessage(makeMsg(buyer, '2'));
    await engine1.handleIncomingMessage(makeMsg(buyer, 'ya'));
    expect(Boolean(db.getPendingCredential(buyer))).toBe(true);
    engine1.stop();

    // Simulate full server restart: brand new engine with empty RAM sessions!
    const wa2 = createMockWa();
    const engine2 = createWhatsAppBotEngine({
      db,
      waClient: wa2,
      shomerchClient: { isConfigured: () => true, hasWebhookSecret: () => false },
      settings: { NamaBot: 'SecBot', OwnerPhones: [ownerPhone], Shomerch: { QrExpiresIn: 720 } },
      dataDir: qrDataDir,
      logger: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
    });

    await engine2.handleIncomingMessage(makeMsg(buyer, 'buyer@example.com|MySecret123'));
    expect(db.getPendingCredential(buyer)).toBeNull();
    expect(wa2.sent[0].text.includes('cred-delivery-item-1')).toBe(true);
    engine2.stop();

    // Topup forgiving parser
    expect(parseTopupAmountInput('15k')).toBe(15000);
    expect(parseTopupAmountInput('25rb')).toBe(25000);
    expect(parseTopupAmountInput('Rp 50.000')).toBe(50000);
    expect(parseTopupAmountInput('1.5jt')).toBe(1500000);

    // Message deduper & LID unification & negative saldo protection
    const deduper = createMessageDeduper(10);
    expect(deduper.isDuplicate('msg-1')).toBe(false);
    expect(deduper.isDuplicate('msg-1')).toBe(true);

    db.linkUserLid('628600600601', '777888999@lid');
    expect(db.findWhatsappIdByLid('777888999@lid')).toBe('628600600601');

    let threwNegative = false;
    try { db.setSaldo('628600600601', -100); } catch { threwNegative = true; }
    expect(threwNegative).toBe(true);
  });

  test('QRIS anti-spam cooldown blocks rapid cancel/recreate loops and DB maintenance blocks purchases', async () => {
    const prod = db.createProduct({ nama: 'SpamTestProd', kode: 'SPAM1', category: 'SecCat', harga: 10000, active: true });
    db.addStock(prod.id, ['sp1@mail.com:p1', 'sp2@mail.com:p2']);

    const wa = createMockWa();
    let dbReady = true;
    const shomerch = {
      isConfigured: () => true,
      hasWebhookSecret: () => false,
      isRateLimitedNow: () => false,
      createQrisTransaction: async ({ refId, amount }) => ({
        id: `sm_${refId}`, ref_id: refId, total_amount: amount + 5, status: 'PENDING', qr_string: '000201',
      }),
      getTransaction: async (refId) => ({ id: `sm_${refId}`, ref_id: refId, total_amount: 10005, status: 'PENDING' }),
      cancelTransaction: async () => ({ status: 'CANCELED' }),
    };

    const engine = createWhatsAppBotEngine({
      db,
      waClient: wa,
      shomerchClient: shomerch,
      settings: { NamaBot: 'SecBot', OwnerPhones: [ownerPhone], Shomerch: { QrExpiresIn: 720 } },
      dataDir: qrDataDir,
      isDatabaseReady: () => dbReady,
      qrisRateLimit: { capacity: 3, windowMs: 300_000, postCancelCooldownMs: 20_000 },
      logger: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
    });
    const verifier = createPaymentVerificationService({
      shomerchClient: shomerch,
      listPendingFlows: () => engine.listPendingPaymentFlows(),
      getPendingFlow: (t, id) => db.getPendingFlow(t, id),
      finalizeFlow: (f, m) => engine.finalizeVerifiedPayment(f, m),
      expireFlow: (f, m) => engine.expireVerifiedPayment(f, m),
      manualCooldownMs: 0,
      logger: { info: () => {}, error: () => {} },
    });
    engine.setPaymentVerifier(verifier);

    const spammer = '628700700701';
    await engine.handleIncomingMessage(makeMsg(spammer, 'beli SPAM1 1'));
    await engine.handleIncomingMessage(makeMsg(spammer, '1'));
    await engine.handleIncomingMessage(makeMsg(spammer, 'batal'));
    await engine.handleIncomingMessage(makeMsg(spammer, 'yakin batal'));

    // Immediately trying to create another QRIS hits 20s post-cancel cooldown
    await engine.handleIncomingMessage(makeMsg(spammer, 'beli SPAM1 1'));
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(spammer, '1'));
    expect(wa.sent[0].text.includes('Tunggu')).toBe(true);

    // When DB health is in maintenance, checkout is blocked cleanly
    dbReady = false;
    const otherUser = '628700700702';
    await engine.handleIncomingMessage(makeMsg(otherUser, 'beli SPAM1 1'));
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(otherUser, '1'));
    expect(wa.sent[0].text.includes('pemeliharaan')).toBe(true);
    engine.stop();
  });
});
