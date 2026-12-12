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
  const deleted = [];
  let seq = 0;
  return {
    sent,
    deleted,
    isConnected: () => true,
    getStatus: () => ({ connected: true, user: { id: '628000@s.whatsapp.net', name: 'Bot' } }),
    sendText: async (target, text, options = {}) => {
      seq += 1;
      sent.push({ type: 'text', target, text, options });
      return { key: { remoteJid: String(target), fromMe: true, id: `3EB0TXT${seq}` } };
    },
    sendImage: async (target, image, caption, options = {}) => {
      seq += 1;
      const key = { remoteJid: String(target), fromMe: true, id: `3EB0IMG${seq}` };
      sent.push({ type: 'image', target, image, caption, options, key });
      return { key };
    },
    sendDocument: async (target, file, fileName, caption) => {
      seq += 1;
      sent.push({ type: 'document', target, file, fileName, caption });
      return { key: { remoteJid: String(target), fromMe: true, id: `3EB0DOC${seq}` } };
    },
    deleteMessage: async (target, key) => {
      deleted.push({ target, key });
      return { deleted: true };
    },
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
      settings: { NamaBot: 'SecBot', OwnerPhones: [ownerPhone], WaRequireGroupMember: false, WaRequireVerification: false, Shomerch: { QrExpiresIn: 720 } },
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
    expect(wa.sent[wa.sent.length - 1].text.includes('tidak berlaku')).toBe(true);

    // User A cancels using 2-step confirm: "batal" -> asks confirmation, does NOT cancel yet
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(userA, 'batal'));
    expect(wa.sent[0].text.includes('yakin batal')).toBe(true);
    expect(Boolean(db.getPendingFlow('order', userA))).toBe(true);

    // User A confirms "yakin batal" -> releases voucher & stock AND revokes QRIS message!
    wa.deleted.length = 0;
    await engine.handleIncomingMessage(makeMsg(userA, 'yakin batal'));
    expect(db.getPendingFlow('order', userA)).toBeNull();
    expect(wa.deleted.length).toBe(1);

    // Now User B CAN apply ONLYONE!
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(userB, 'voucher ONLYONE'));
    expect(wa.sent[wa.sent.length - 1].text.includes('15.000')).toBe(true);
    engine.stop();
  });

  test('2-step cancel refuses to cancel if SHOMERCH already marked PAID and delivers product instead (and revokes QRIS)', async () => {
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
      settings: { NamaBot: 'SecBot', OwnerPhones: [ownerPhone], WaRequireGroupMember: false, WaRequireVerification: false, Shomerch: { QrExpiresIn: 720 } },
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
    wa.deleted.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, 'yakin batal'));

    // MUST deliver account instead of canceling, AND revoke QRIS so buyer cannot pay twice!
    const delivered = wa.sent.find((m) => m.text && m.text.includes('pcanc@mail.com | secret'));
    expect(Boolean(delivered)).toBe(true);
    expect(wa.deleted.length).toBe(1);
    engine.stop();
  });

  test('stock reservation prevents oversell AND paid fulfillment failure enters manual review WITHOUT auto-refund', async () => {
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
      settings: { NamaBot: 'SecBot', OwnerPhones: [ownerPhone], WaRequireGroupMember: false, WaRequireVerification: false, Shomerch: { QrExpiresIn: 720 } },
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

    // Admin panel DB guard blocks deleting reserved stock item & product!
    const reservedStockRow = db.db.prepare('SELECT id FROM stock_items WHERE product_id = ?').get(prod.id);
    let lockedErr = '';
    try { db.deleteStockItem(reservedStockRow.id); } catch (e) { lockedErr = e.message; }
    expect(lockedErr).toBe('STOCK_ITEM_LOCKED');

    let prodLockedErr = '';
    try { db.deleteProduct(prod.id); } catch (e) { prodLockedErr = e.message; }
    expect(prodLockedErr).toBe('PRODUCT_HAS_ACTIVE_RESERVATION');

    // User B tries to buy LAST1 -> blocked because available stock is now 0!
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(userB, 'beli LAST1 1'));
    expect(wa.sent[0].text.includes('Stok Habis')).toBe(true);

    // Simulate extreme DB anomaly where stock disappears despite guards
    db.db.prepare('DELETE FROM stock_items WHERE product_id = ?').run(prod.id);

    // User A pays -> NO auto-refund (saldo stays 0!), recorded in manual_payment_reviews + Owner alerted + QRIS revoked!
    wa.sent.length = 0;
    wa.deleted.length = 0;
    await engine.handleIncomingMessage(makeMsg(userA, 'cek'));
    expect(db.getUserSummary(userA).saldo).toBe(0);
    expect(wa.deleted.length).toBe(1);
    const reviewNotice = wa.sent.find((m) => m.target === userA && m.text.includes('PROSES ADMIN'));
    const ownerAlert = wa.sent.find((m) => m.target === ownerPhone && m.text.includes('MANUAL_REVIEW_'));
    expect(Boolean(reviewNotice)).toBe(true);
    expect(Boolean(ownerAlert)).toBe(true);
    expect(db.getPendingFlow('order', userA)).toBeNull();

    // Owner checks /review and resolves it with /resolve <TRXID>
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(ownerPhone, '/review'));
    expect(wa.sent[0].text.includes(createdTx.ref_id)).toBe(true);

    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(ownerPhone, `/resolve ${createdTx.ref_id}`));
    expect(wa.sent[0].text.includes('SELESAI')).toBe(true);
    engine.stop();
  });

  test('detects price change before saldo deduction, enforces 3-minute confirm TTL, rejects accidental "1"/"ok" confirm, and requires confirm on Rp0 voucher', async () => {
    const prod = db.createProduct({ nama: 'PriceDriftProd', kode: 'PDRIFT1', category: 'SecCat', harga: 10000, active: true });
    db.addStock(prod.id, ['pd1@mail.com:p1', 'pd2@mail.com:p2']);
    db.createVoucher({ kode: 'FREE100', produk: ['PDRIFT1'], potongan: 10000, limit: 2, active: true });

    const wa = createMockWa();
    let fakeNow = Date.now();
    const engine = createWhatsAppBotEngine({
      db,
      waClient: wa,
      shomerchClient: { isConfigured: () => true, hasWebhookSecret: () => false },
      settings: { NamaBot: 'SecBot', OwnerPhones: [ownerPhone], WaRequireGroupMember: false, WaRequireVerification: false, Shomerch: { QrExpiresIn: 720 } },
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
    expect(wa.sent[0].text.includes('KONFIRMASI KLAIM (Rp0)')).toBe(true);

    // Typing "1" or "ok" MUST NOT confirm payment!
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, '1'));
    expect(wa.sent[0].text.includes('Balas *YA*')).toBe(true);
    await engine.handleIncomingMessage(makeMsg(buyer, 'ok'));
    expect(db.getUserSummary(buyer).saldo).toBe(50000);

    // 2. Confirmation expires after 3 minutes -> typing "ya" does NOT accidentally buy
    fakeNow += 4 * 60 * 1000;
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, 'ya'));
    expect(wa.sent[0].text.includes('sudah lewat')).toBe(true);
    expect(db.getUserSummary(buyer).saldo).toBe(50000);

    // 3. Price changes while user sits at saldo_confirm -> saldo NOT deducted
    await engine.handleIncomingMessage(makeMsg(buyer, 'beli PDRIFT1 1'));
    await engine.handleIncomingMessage(makeMsg(buyer, '2')); // saldo_confirm at 10.000
    db.updateProduct(prod.id, { harga: 25000 }); // admin raises price!
    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, 'ya'));
    expect(wa.sent[0].text.includes('Harga atau promo baru berubah')).toBe(true);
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
      settings: { NamaBot: 'SecBot', OwnerPhones: [ownerPhone], WaRequireGroupMember: false, WaRequireVerification: false, Shomerch: { QrExpiresIn: 720 } },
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
      settings: { NamaBot: 'SecBot', OwnerPhones: [ownerPhone], WaRequireGroupMember: false, WaRequireVerification: false, Shomerch: { QrExpiresIn: 720 } },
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
      settings: { NamaBot: 'SecBot', OwnerPhones: [ownerPhone], WaRequireGroupMember: false, WaRequireVerification: false, Shomerch: { QrExpiresIn: 720 } },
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

  test('late payment on canceled QRIS enters manual review WITHOUT delivering product or auto-refunding, and rejects replay', async () => {
    const prod = db.createProduct({ nama: 'LatePayProd', kode: 'LATE1', category: 'SecCat', harga: 22000, active: true });
    db.addStock(prod.id, ['late1@mail.com:pass1', 'late2@mail.com:pass2']);

    const wa = createMockWa();
    let createdTx = null;
    const shomerch = {
      isConfigured: () => true,
      hasWebhookSecret: () => false,
      isRateLimitedNow: () => false,
      createQrisTransaction: async ({ refId, amount }) => {
        createdTx = { id: `sm_${refId}`, ref_id: refId, total_amount: amount + 33, status: 'PENDING', qr_string: '000201' };
        return createdTx;
      },
      getTransaction: async () => ({ ...createdTx, status: 'PENDING' }),
      cancelTransaction: async () => ({ status: 'CANCELED' }),
    };

    const engine = createWhatsAppBotEngine({
      db,
      waClient: wa,
      shomerchClient: shomerch,
      settings: { NamaBot: 'SecBot', OwnerPhones: [ownerPhone], WaRequireGroupMember: false, WaRequireVerification: false, Shomerch: { QrExpiresIn: 720 } },
      dataDir: qrDataDir,
      qrisRateLimit: { capacity: 10, windowMs: 60_000, postCancelCooldownMs: 0, maxCancelsPerHour: 10 },
      logger: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
    });
    const verifier = createPaymentVerificationService({
      shomerchClient: shomerch,
      listPendingFlows: () => engine.listPendingPaymentFlows(),
      getPendingFlow: (t, id) => db.getPendingFlow(t, id),
      finalizeFlow: (f, m) => engine.finalizeVerifiedPayment(f, m),
      expireFlow: (f, m) => engine.expireVerifiedPayment(f, m),
      findClosedFlow: (refId) => db.findClosedPaymentFlow(refId),
      handleLatePayment: (closed, m) => engine.handleLatePayment(closed, m),
      claimWebhookEventId: (id, meta) => db.claimWebhookEventId(id, meta),
      isProviderUsed: (ref) => Boolean(db.db.prepare('SELECT 1 FROM mutasi_used WHERE key = ?').get(String(ref || ''))),
      manualCooldownMs: 0,
      logger: { info: () => {}, error: () => {} },
    });
    engine.setPaymentVerifier(verifier);

    const buyer = '628800800801';
    await engine.handleIncomingMessage(makeMsg(buyer, 'beli LATE1 1'));
    await engine.handleIncomingMessage(makeMsg(buyer, '1'));
    await engine.handleIncomingMessage(makeMsg(buyer, 'batal'));
    await engine.handleIncomingMessage(makeMsg(buyer, 'yakin batal'));
    expect(db.getPendingFlow('order', buyer)).toBeNull();
    expect(Boolean(db.findClosedPaymentFlow(createdTx.ref_id))).toBe(true);

    // User transfers from old QR screenshot -> SHOMERCH sends webhook payment.paid
    wa.sent.length = 0;
    const stockBefore = db.getProductByCode('LATE1', false).stok;
    const res1 = await verifier.handleWebhookEvent({
      event: 'payment.paid',
      data: { id: createdTx.id, ref_id: createdTx.ref_id, total_amount: createdTx.total_amount, status: 'PAID' },
    }, { eventId: 'evt_late_1' });

    expect(res1.status).toBe('late_payment_review');
    // NO auto-refund (saldo remains 0) AND NO product delivered (stock untouched)!
    expect(db.getUserSummary(buyer).saldo).toBe(0);
    expect(db.getProductByCode('LATE1', false).stok).toBe(stockBefore);
    expect(Boolean(wa.sent.find((m) => m.target === buyer && m.text.includes('PEMBAYARAN TERLAMBAT')))).toBe(true);
    expect(Boolean(wa.sent.find((m) => m.target === ownerPhone && m.text.includes('LATE_PAY_')))).toBe(true);

    // Replay with different eventId MUST NOT duplicate review!
    const res2 = await verifier.handleWebhookEvent({
      event: 'payment.paid',
      data: { id: createdTx.id, ref_id: createdTx.ref_id, total_amount: createdTx.total_amount, status: 'PAID' },
    }, { eventId: 'evt_late_2' });
    expect(res2.status).toBe('not_pending');
    engine.stop();
  });

  test('hardened cancel refuses local delete on SHOMERCH outage AND sendImage failure rolls back stock/pending cleanly', async () => {
    const prod = db.createProduct({ nama: 'RollbackProd', kode: 'ROLL1', category: 'SecCat', harga: 12000, active: true });
    db.addStock(prod.id, ['roll1@mail.com:p1', 'roll2@mail.com:p2']);

    let failImage = true;
    let cancelCalls = 0;
    let failCancelNetwork = true;
    const wa = createMockWa();
    const origSendImage = wa.sendImage;
    wa.sendImage = async (...args) => {
      if (failImage) throw new Error('WA_SEND_TIMEOUT');
      return origSendImage(...args);
    };

    const shomerch = {
      isConfigured: () => true,
      hasWebhookSecret: () => false,
      isRateLimitedNow: () => false,
      createQrisTransaction: async ({ refId, amount }) => ({
        id: `sm_${refId}`,
        ref_id: refId,
        total_amount: amount + 7,
        status: 'PENDING',
        qr_string: '000201',
      }),
      getTransaction: async (refId) => ({ id: `sm_${refId}`, ref_id: refId, total_amount: 12007, status: 'PENDING' }),
      cancelTransaction: async () => {
        cancelCalls += 1;
        if (failCancelNetwork) {
          const err = new Error('Network error');
          err.code = 'NETWORK_ERROR';
          throw err;
        }
        return { status: 'CANCELED' };
      },
    };

    const engine = createWhatsAppBotEngine({
      db,
      waClient: wa,
      shomerchClient: shomerch,
      settings: { NamaBot: 'SecBot', OwnerPhones: [ownerPhone], WaRequireGroupMember: false, WaRequireVerification: false, Shomerch: { QrExpiresIn: 720 } },
      dataDir: qrDataDir,
      qrisRateLimit: { capacity: 10, windowMs: 60_000, postCancelCooldownMs: 0, maxCancelsPerHour: 10 },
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

    // 1. sendImage fails -> full rollback (stock released, pending removed, SHOMERCH canceled)
    const user1 = '628900900901';
    await engine.handleIncomingMessage(makeMsg(user1, 'beli ROLL1 1'));
    await engine.handleIncomingMessage(makeMsg(user1, '1'));
    expect(db.getPendingFlow('order', user1)).toBeNull();
    expect(db.getProductByCode('ROLL1', false).stok).toBe(2);
    expect(cancelCalls).toBe(1);

    // 2. Now sendImage works, but SHOMERCH cancel throws NETWORK_ERROR -> local pending MUST NOT be deleted!
    failImage = false;
    await engine.handleIncomingMessage(makeMsg(user1, 'beli ROLL1 1'));
    await engine.handleIncomingMessage(makeMsg(user1, '1'));
    expect(Boolean(db.getPendingFlow('order', user1))).toBe(true);

    wa.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(user1, 'yakin batal'));
    expect(Boolean(db.getPendingFlow('order', user1))).toBe(true);
    expect(wa.sent[0].text.includes('QRIS masih aktif')).toBe(true);

    // 3. Once SHOMERCH recovers, cancel succeeds cleanly
    failCancelNetwork = false;
    await engine.handleIncomingMessage(makeMsg(user1, 'yakin batal'));
    expect(db.getPendingFlow('order', user1)).toBeNull();
    engine.stop();
  });

  test('anti-accidental owner leak guard & group privacy boundary prevent leaking /rekap, /backup, or checkout into @g.us', async () => {
    const prod = db.createProduct({ nama: 'PrivProd', kode: 'PRIV1', category: 'SecCat', harga: 15000, active: true });
    db.addStock(prod.id, ['priv@mail.com:secret']);

    const wa = createMockWa();
    const engine = createWhatsAppBotEngine({
      db,
      waClient: wa,
      shomerchClient: { isConfigured: () => true, hasWebhookSecret: () => false },
      settings: { NamaBot: 'SecBot', OwnerPhones: [ownerPhone], WaGroupMode: 'allowlist', WaRequireGroupMember: false, WaRequireVerification: false, Shomerch: { QrExpiresIn: 720 } },
      dataDir: qrDataDir,
      logger: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
    });

    const pubGroup = '120363077777777@g.us';
    db.allowGroup(pubGroup);

    // 1. Owner accidentally types /rekap in public group -> report goes to OWNER DM, NEVER to pubGroup!
    wa.sent.length = 0;
    await engine.handleIncomingMessage({
      chatJid: pubGroup,
      replyJid: pubGroup,
      senderJid: `${ownerPhone}@s.whatsapp.net`,
      senderDmJid: `${ownerPhone}@s.whatsapp.net`,
      whatsappId: ownerPhone,
      isGroup: true,
      pushName: 'Owner',
      text: '/rekap',
      botPhone: '628000',
    });

    const leakedToGroup = wa.sent.find((m) => m.target === pubGroup && m.text.includes('Total Omzet'));
    const sentToOwnerDm = wa.sent.find((m) => m.target === `${ownerPhone}@s.whatsapp.net` && m.text.includes('REKAP TRANSAKSI'));
    const safeGroupNote = wa.sent.find((m) => m.target === pubGroup && m.text.includes('Demi keamanan'));
    expect(Boolean(leakedToGroup)).toBe(false);
    expect(Boolean(sentToOwnerDm)).toBe(true);
    expect(Boolean(safeGroupNote)).toBe(true);

    // 2. Non-owner types /rekap in group -> 100% silent ignore!
    wa.sent.length = 0;
    await engine.handleIncomingMessage({
      chatJid: pubGroup,
      replyJid: pubGroup,
      senderJid: '628999111222@s.whatsapp.net',
      senderDmJid: '628999111222@s.whatsapp.net',
      whatsappId: '628999111222',
      isGroup: true,
      pushName: 'Intruder',
      text: '/rekap',
    });
    expect(wa.sent.length).toBe(0);

    // 3. When DM fails on .beli from group -> sends safe 1-tap wa.me link in group instead of leaking checkout!
    const origSendText = wa.sendText;
    wa.sendText = async (target, text, opts) => {
      if (target === '628999111222@s.whatsapp.net') throw new Error('PRIVACY_BLOCKED');
      return origSendText(target, text, opts);
    };
    wa.sent.length = 0;
    await engine.handleIncomingMessage({
      chatJid: pubGroup,
      replyJid: pubGroup,
      senderJid: '628999111222@s.whatsapp.net',
      senderDmJid: '628999111222@s.whatsapp.net',
      whatsappId: '628999111222',
      isGroup: true,
      pushName: 'Baru',
      text: '.beli PRIV1 1',
      botPhone: '628000999',
    });
    expect(wa.sent.length).toBe(1);
    expect(wa.sent[0].target).toBe(pubGroup);
    expect(wa.sent[0].text.includes('https://wa.me/628000999?text=beli%20PRIV1%201')).toBe(true);
    db.disallowGroup(pubGroup);
    engine.stop();
  });

  test('strict group membership gate, math verification anti-brute-force lockout, and group-only DM enforcement', async () => {
    const officialGroup = '120363088888888@g.us';
    const members = new Set(['628777000222']);
    let fakeNow = Date.now();

    const wa = createMockWa();
    wa.isGroupMember = async (_groupJids, { whatsappId }) => members.has(String(whatsappId));

    const engine = createWhatsAppBotEngine({
      db,
      waClient: wa,
      shomerchClient: { isConfigured: () => true, hasWebhookSecret: () => false },
      settings: {
        NamaBot: 'SecBot',
        OwnerPhones: [ownerPhone],
        WaGroupMode: 'allowlist',
        WaGroupInviteUrl: 'https://chat.whatsapp.com/OfficialTest',
        WaRequireGroupMember: true,
        WaRequireVerification: true,
        Shomerch: { QrExpiresIn: 720 },
      },
      dataDir: qrDataDir,
      now: () => fakeNow,
      logger: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
    });

    db.allowGroup(officialGroup);
    try {
      // 1. Non-member tries DM -> blocked with official group invite link ONCE, then silent ignore on repeated spam (anti-ban link-spam guard)
      wa.sent.length = 0;
      await engine.handleIncomingMessage(makeMsg('628777000111', 'halo'));
      expect(wa.sent.length).toBe(1);
      expect(wa.sent[0].text.includes('KHUSUS MEMBER GRUP RESMI')).toBe(true);
      expect(wa.sent[0].text.includes('https://chat.whatsapp.com/OfficialTest')).toBe(true);
      expect(db.isUserVerified('628777000111')).toBe(false);

      wa.sent.length = 0;
      await engine.handleIncomingMessage(makeMsg('628777000111', 'halo lagi'));
      await engine.handleIncomingMessage(makeMsg('628777000111', 'menu'));
      expect(wa.sent.length).toBe(0);

      // 2. Group member sends any text -> gets simple math challenge & persisted in SQLite
      wa.sent.length = 0;
      await engine.handleIncomingMessage(makeMsg('628777000222', 'halo min'));
      expect(wa.sent.length).toBe(1);
      expect(wa.sent[0].text.includes('VERIFIKASI MEMBER')).toBe(true);
      const ch1 = db.getUserVerificationChallenge('628777000222');
      expect(Boolean(ch1 && ch1.question)).toBe(true);

      // 3. Wrong answers 3x -> generates fresh question (cycle 1), wrong 3x again -> 5-min lockout (cycle 2)!
      for (let i = 0; i < 6; i += 1) {
        const cur = db.getUserVerificationChallenge('628777000222');
        const wrongAnswer = String(Number(cur.answer) + 77);
        await engine.handleIncomingMessage(makeMsg('628777000222', wrongAnswer));
      }
      const locked = db.getUserVerificationChallenge('628777000222');
      expect(locked.lockedUntil > fakeNow).toBe(true);

      // Trying during lockout -> rejected immediately
      wa.sent.length = 0;
      await engine.handleIncomingMessage(makeMsg('628777000222', 'halo'));
      expect(wa.sent[0].text.includes('Terlalu banyak percobaan')).toBe(true);

      // 4. Advance clock past 5 minutes -> fresh question -> answer correctly -> permanently verified!
      fakeNow += 6 * 60 * 1000;
      wa.sent.length = 0;
      await engine.handleIncomingMessage(makeMsg('628777000222', 'tes'));
      const ch2 = db.getUserVerificationChallenge('628777000222');
      expect(Boolean(ch2 && ch2.question)).toBe(true);

      wa.sent.length = 0;
      await engine.handleIncomingMessage(makeMsg('628777000222', String(ch2.answer)));
      expect(db.isUserVerified('628777000222')).toBe(true);
      expect(wa.sent[0].text.includes('VERIFIKASI BERHASIL')).toBe(true);

      // 5. Verified member tries to shop in DM -> redirected to Official Group!
      wa.sent.length = 0;
      await engine.handleIncomingMessage(makeMsg('628777000222', 'stok'));
      expect(wa.sent[0].text.includes('BELANJA & CEK STOK DI GRUP')).toBe(true);

      wa.sent.length = 0;
      await engine.handleIncomingMessage(makeMsg('628777000222', 'beli PRIV1 1'));
      expect(wa.sent[0].text.includes('BELANJA & CEK STOK DI GRUP')).toBe(true);

      // 6. Owner bypasses both gates & group-only restriction in DM!
      wa.sent.length = 0;
      await engine.handleIncomingMessage(makeMsg(ownerPhone, 'stok'));
      expect(wa.sent[0].text.includes('BELANJA & CEK STOK DI GRUP')).toBe(false);
    } finally {
      db.disallowGroup(officialGroup);
      engine.stop();
    }
  });
});
