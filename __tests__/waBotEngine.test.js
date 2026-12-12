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
    sendText: async (target, text, options = {}) => {
      sent.push({ type: 'text', target, text, options });
      return { key: { id: `m_${sent.length}` } };
    },
    sendImage: async (target, image, caption, options = {}) => {
      sent.push({ type: 'image', target, image, caption, options });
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
      WaRequireGroupMember: false,
      WaRequireVerification: false,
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
    expect(coText.includes('(Grosir)')).toBe(true);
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

    // Check detailed transaction report sent directly to Owner DM (not to any log group) & saldo deducted
    const ownerReceipt = waClient.sent.find((m) => m.target === '628999000111' && m.text.includes('TRANSAKSI BERHASIL'));
    expect(Boolean(ownerReceipt)).toBe(true);
    expect(ownerReceipt.text.includes('HEMAT5K')).toBe(true);
    expect(ownerReceipt.text.includes('Rp31.000')).toBe(true);
    expect(db.getUserSummary(buyer).saldo).toBe(19000);

    // Send rating 5 -> posts testimoni directly to the Official Main Group when active
    const mainGroup = '120363000000000099@g.us';
    db.allowGroup(mainGroup);
    try {
      waClient.sent.length = 0;
      await engine.handleIncomingMessage(makeMsg(buyer, 'rate 5', { pushName: 'Sari' }));
      const testiMsg = waClient.sent.find((m) => m.target === mainGroup);
      expect(Boolean(testiMsg)).toBe(true);
      expect(testiMsg.text.includes('TESTIMONI TERVERIFIKASI')).toBe(true);
    } finally {
      db.disallowGroup(mainGroup);
    }
  });

  test('QRIS checkout creates framed QR image, locks chat, and finalizes on udah bayar / cek', async () => {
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

    // Sending natural "udah bayar" verifies via mockShomerch (PAID) and delivers acc3
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, 'udah bayar', { pushName: 'Dodi' }));
    const delivered = waClient.sent.find((m) => m.target === buyer && m.text.includes('acc3@mail.com | pass3'));
    expect(Boolean(delivered)).toBe(true);
    expect(db.getPendingFlow('order', buyer)).toBeNull();
  });

  test('waitlist subscribe on out-of-stock product and credential-required delivery', async () => {
    const buyer = '628777888999';
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(buyer, 'beli CANVA1B'));
    expect(waClient.sent[0].text.includes('Stok sedang habis')).toBe(true);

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

  test('owner vs customer DM experience and owner commands (/getid, /status, /maintenance, /bc, 9-14 shortcuts)', async () => {
    const owner = '628999000111';
    const customer = '628111222333';

    // Owner sees PANEL OWNER with 9-14 shortcuts; customer sees MENU UTAMA without owner shortcuts
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(owner, 'menu'));
    expect(waClient.sent[0].text.includes('PANEL OWNER')).toBe(true);
    expect(waClient.sent[0].text.includes('*9.*')).toBe(true);

    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(owner, '9'));
    expect(waClient.sent[0].text.includes('STATUS SISTEM')).toBe(true);

    // Customer typing "9" or "/status" CANNOT access owner commands
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(customer, 'menu'));
    expect((waClient.sent[0].caption || waClient.sent[0].text).includes('PANEL OWNER')).toBe(false);
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(customer, '9'));
    expect(waClient.sent[0].text.includes('STATUS SISTEM')).toBe(false);
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(customer, '/status'));
    expect(waClient.sent[0].text.includes('Khusus Owner')).toBe(true);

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
    await engine.handleIncomingMessage(makeMsg(customer, 'menu'));
    expect(waClient.sent[0].text.includes('TOKO SEDANG PEMELIHARAAN')).toBe(true);

    await engine.handleIncomingMessage(makeMsg(owner, '/maintenance off'));
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(owner, '/status'));
    expect(waClient.sent[0].text.includes('STATUS SISTEM')).toBe(true);
  });

  test('group ramean features: allowlist, silent ignore casual chat, stock board, price calculator, S&K, and multi-user swipe-reply to DM', async () => {
    db.addStock(prod.id, ['grp1@mail.com:p1', 'grp2@mail.com:p2', 'grp3@mail.com:p3']);
    const owner = '628999000111';
    const memberA = '628101010101';
    const memberB = '628202020202';
    const shopGroup = '120363088888888@g.us';

    const makeGrpMsg = (uid, text, extra = {}) => ({
      chatJid: shopGroup,
      replyJid: shopGroup,
      senderJid: `${uid}@s.whatsapp.net`,
      senderDmJid: `${uid}@s.whatsapp.net`,
      whatsappId: uid,
      isGroup: true,
      pushName: extra.pushName || 'Member',
      text,
      quotedMessageId: extra.quotedMessageId || '',
      isReplyToBot: Boolean(extra.isReplyToBot),
      isMentioningBot: Boolean(extra.isMentioningBot),
      botPhone: '628000000000',
    });

    // 1. Before /enablegroup -> .menu is silently ignored
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeGrpMsg(memberA, '.menu'));
    expect(waClient.sent.length).toBe(0);

    // 2. Owner enables group -> confirmed
    await engine.handleIncomingMessage(makeGrpMsg(owner, '/enablegroup'));
    expect(waClient.sent[0].text.includes('Diaktifkan')).toBe(true);

    // 3. Casual chat without prefix/mention/reply -> 100% silently ignored!
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeGrpMsg(memberA, 'halo guys'));
    await engine.handleIncomingMessage(makeGrpMsg(memberA, '1'));
    await engine.handleIncomingMessage(makeGrpMsg(memberA, 'netflix bagus gak'));
    expect(waClient.sent.length).toBe(0);

    // 4. .stok posts Live Stock Board grouped by category with wholesale tag
    await engine.handleIncomingMessage(makeGrpMsg(memberA, '.stok'));
    expect(waClient.sent.length).toBe(1);
    expect(waClient.sent[0].target).toBe(shopGroup);
    expect(waClient.sent[0].text.includes('PAPAN STOK')).toBe(true);
    expect(waClient.sent[0].text.includes('🏷️')).toBe(true);
    const boardText = waClient.sent[0].text;
    const nflxLineMatch = /\*(\d+)\.\*\s+\*Netflix Private 1B\*/.exec(boardText);
    expect(Boolean(nflxLineMatch)).toBe(true);
    const nflxNum = nflxLineMatch[1];
    const boardMsgId = `m_${waClient.sent.length}`;

    // 5. .harga NFLX1B 2 calculates wholesale price & savings
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeGrpMsg(memberA, '.harga NFLX1B 2'));
    expect(waClient.sent[0].text.includes('KALKULATOR HARGA GROSIR')).toBe(true);
    expect(waClient.sent[0].text.includes('Rp36.000')).toBe(true);

    // 6. .snk NFLX1B shows warranty S&K
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeGrpMsg(memberA, '.snk NFLX1B'));
    expect(waClient.sent[0].text.includes('Dilarang ganti password')).toBe(true);

    // 7. Multi-user swipe-reply on SAME board message:
    // Member A replies NFLX1B's exact board number -> detail in group
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeGrpMsg(memberA, nflxNum, { quotedMessageId: boardMsgId, isReplyToBot: true }));
    expect(waClient.sent[0].target).toBe(shopGroup);
    expect(waClient.sent[0].text.includes('Netflix Private 1B')).toBe(true);

    // Member B replies "<num> beli 2" -> checkout sent to Member B's PRIVATE DM, only 1-line notice in group!
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeGrpMsg(memberB, `${nflxNum} beli 2`, { quotedMessageId: boardMsgId, isReplyToBot: true, pushName: 'Budi' }));
    const dmCheckout = waClient.sent.find((m) => m.target === `${memberB}@s.whatsapp.net` && m.text.includes('RINGKASAN CHECKOUT'));
    const grpNotice = waClient.sent.find((m) => m.target === shopGroup && m.text.includes('chat pribadimu'));
    expect(Boolean(dmCheckout)).toBe(true);
    expect(Boolean(grpNotice)).toBe(true);
    db.disallowGroup(shopGroup);
  });

  test('fast DM UX: smart direct search, direct code, quick-buy 1 qris, back navigation b, and instant topup 15k', async () => {
    const user = '628303030303';
    waClient.sent.length = 0;

    // Direct product name search without typing "cari"
    await engine.handleIncomingMessage(makeMsg(user, 'netflix'));
    expect(waClient.sent[0].text.includes('HASIL CARI')).toBe(true);

    // Select item 1 -> detail, then quick back "b" -> returns to search
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(user, '1'));
    expect(waClient.sent[0].text.includes('Netflix Private 1B')).toBe(true);

    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(user, 'b'));
    expect(waClient.sent[0].text.includes('HASIL CARI')).toBe(true);

    // Direct product code "NFLX1B" -> opens detail, then "1 qris" skips checkout step!
    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(user, 'NFLX1B'));
    expect(waClient.sent[0].text.includes('Netflix Private 1B')).toBe(true);

    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(user, '1 qris'));
    expect(Boolean(waClient.sent.find((m) => m.type === 'image' && m.caption.includes('TAGIHAN QRIS')))).toBe(true);

    // Clean up pending order so we can test instant topup 15k
    await engine.expireVerifiedPayment({
      flowType: 'order',
      whatsappId: user,
      data: db.getPendingFlow('order', user),
    }, { reason: 'canceled', source: 'system' });

    waClient.sent.length = 0;
    await engine.handleIncomingMessage(makeMsg(user, 'topup 15k'));
    expect(waClient.sent[0].text.includes('KONFIRMASI TOP UP SALDO')).toBe(true);
    expect(waClient.sent[0].text.includes('Rp15.000')).toBe(true);
  });

  test('group-first ecosystem: @tag QRIS-sent & Order-Success notices, group verification gate, and .ingatkan waitlist', async () => {
    db.addStock(prod.id, ['tag1@mail.com:secpass1', 'tag2@mail.com:secpass2']);
    const officialGroup = '120363099911122@g.us';
    const buyerId = '628515151515';
    const buyerMentionJid = `${buyerId}@s.whatsapp.net`;

    const wa2 = createMockWaClient();
    wa2.isGroupMember = async () => true;

    const eng2 = createWhatsAppBotEngine({
      db,
      waClient: wa2,
      shomerchClient: mockShomerch,
      settings: {
        NamaBot: 'Kabeyya Official',
        OwnerPhones: ['628999000111'],
        WaGroupMode: 'allowlist',
        WaGroupInviteUrl: 'https://chat.whatsapp.com/KabeyyaStore',
        WaRequireGroupMember: true,
        WaRequireVerification: true,
        Shomerch: { QrExpiresIn: 720 },
      },
      dataDir: qrDataDir,
      rootDir: path.resolve(__dirname, '..'),
      logger: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
    });

    const ver2 = createPaymentVerificationService({
      shomerchClient: mockShomerch,
      listPendingFlows: () => eng2.listPendingPaymentFlows(),
      getPendingFlow: (flowType, whatsappId) => db.getPendingFlow(flowType, whatsappId),
      finalizeFlow: (flow, meta) => eng2.finalizeVerifiedPayment(flow, meta),
      expireFlow: (flow, meta) => eng2.expireVerifiedPayment(flow, meta),
      isProviderUsed: (providerRef) => Boolean(
        db.db.prepare('SELECT 1 FROM mutasi_used WHERE key = ?').get(String(providerRef || ''))
      ),
      manualCooldownMs: 0,
      logger: { info: () => {}, error: () => {} },
    });
    eng2.setPaymentVerifier(ver2);

    const makeOfficialGrp = (text) => ({
      chatJid: officialGroup,
      replyJid: officialGroup,
      senderJid: buyerMentionJid,
      senderDmJid: buyerMentionJid,
      senderGroupMentionJid: buyerMentionJid,
      whatsappId: buyerId,
      isGroup: true,
      pushName: 'Rani',
      text,
      botPhone: '628000000000',
    });

    db.allowGroup(officialGroup);
    try {
      // 1. Unverified member tries .stok in group -> tagged reminder to verify in CP
      wa2.sent.length = 0;
      await eng2.handleIncomingMessage(makeOfficialGrp('.stok'));
      expect(wa2.sent.length).toBe(1);
      expect(wa2.sent[0].target).toBe(officialGroup);
      expect(wa2.sent[0].text.includes(`@${buyerId}`)).toBe(true);
      expect(wa2.sent[0].options?.mentions?.[0]).toBe(buyerMentionJid);

      // 2. Member chats DM -> gets math challenge -> solves it -> verified!
      wa2.sent.length = 0;
      await eng2.handleIncomingMessage(makeMsg(buyerId, 'halo', { pushName: 'Rani' }));
      const ch = db.getUserVerificationChallenge(buyerId);
      expect(Boolean(ch && ch.question)).toBe(true);
      await eng2.handleIncomingMessage(makeMsg(buyerId, String(ch.answer), { pushName: 'Rani' }));
      expect(db.isUserVerified(buyerId)).toBe(true);

      // 3. Verified member DM menu shows streamlined CP menu (1-4), and .ingatkan works in group
      wa2.sent.length = 0;
      await eng2.handleIncomingMessage(makeMsg(buyerId, 'menu', { pushName: 'Rani' }));
      const menuOut = wa2.sent[0].caption || wa2.sent[0].text || '';
      expect(menuOut.includes('MENU PRIBADI (CP)')).toBe(true);

      wa2.sent.length = 0;
      await eng2.handleIncomingMessage(makeOfficialGrp('.ingatkan CANVA1B'));
      expect(wa2.sent[0].text.includes('daftar tunggu')).toBe(true);
      expect(db.hasStockAlert(buyerId, emptyProd.id)).toBe(true);

      // 4. Start order from group -> QRIS sent to DM + @tag QRIS-sent notice posted in group!
      wa2.sent.length = 0;
      await eng2.handleIncomingMessage(makeOfficialGrp('.beli NFLX1B 1'));
      expect(Boolean(wa2.sent.find((m) => m.target === buyerMentionJid && m.text.includes('RINGKASAN CHECKOUT')))).toBe(true);

      wa2.sent.length = 0;
      await eng2.handleIncomingMessage(makeMsg(buyerId, '1', { pushName: 'Rani' }));
      const dmQris = wa2.sent.find((m) => m.type === 'image' && m.target === buyerMentionJid);
      const grpQrisTag = wa2.sent.find((m) => m.target === officialGroup && m.text.includes('TAGIHAN QRIS TERKIRIM'));
      expect(Boolean(dmQris)).toBe(true);
      expect(Boolean(grpQrisTag)).toBe(true);
      expect(grpQrisTag.text.includes(`@${buyerId}`)).toBe(true);
      expect(grpQrisTag.options?.mentions?.[0]).toBe(buyerMentionJid);

      // 5. Pay QRIS ("cek") -> DM receives account credentials, Group receives @tag Order-Success WITHOUT credentials!
      wa2.sent.length = 0;
      await eng2.handleIncomingMessage(makeMsg(buyerId, 'cek', { pushName: 'Rani' }));
      const dmDelivered = wa2.sent.find((m) => m.target === buyerId && m.text.includes('DATA AKUN KAMU'));
      const grpSuccessTag = wa2.sent.find((m) => m.target === officialGroup && m.text.includes('TRANSAKSI BERHASIL'));
      expect(Boolean(dmDelivered)).toBe(true);
      expect(Boolean(grpSuccessTag)).toBe(true);
      expect(grpSuccessTag.text.includes(`@${buyerId}`)).toBe(true);
      expect(grpSuccessTag.options?.mentions?.[0]).toBe(buyerMentionJid);
      expect(grpSuccessTag.text.includes('secpass')).toBe(false);

      // 6. Saldo order started from group also posts @tag Order-Success in group without leaking saldo/password!
      db.setSaldo(buyerId, 50000);
      wa2.sent.length = 0;
      await eng2.handleIncomingMessage(makeOfficialGrp('.beli NFLX1B 1'));
      await eng2.handleIncomingMessage(makeMsg(buyerId, '2', { pushName: 'Rani' }));
      wa2.sent.length = 0;
      await eng2.handleIncomingMessage(makeMsg(buyerId, 'YA', { pushName: 'Rani' }));
      const grpSaldoSuccess = wa2.sent.find((m) => m.target === officialGroup && m.text.includes('TRANSAKSI BERHASIL'));
      const ownerDmSaldo = wa2.sent.find((m) => m.target === '628999000111' && m.text.includes('TRANSAKSI BERHASIL'));
      expect(Boolean(grpSaldoSuccess)).toBe(true);
      expect(Boolean(ownerDmSaldo)).toBe(true);
      expect(grpSaldoSuccess.text.includes(`@${buyerId}`)).toBe(true);
      expect(grpSaldoSuccess.text.includes('secpass')).toBe(false);
    } finally {
      db.disallowGroup(officialGroup);
      eng2.stop();
    }
  });

  test('scheduled SQLite backup sends document to all OWNER_PHONES via DM only, respects WA_AUTO_SEND_BACKUP, and guards oversized files', async () => {
    const waMulti = createMockWaClient();
    const owner1 = '628999000111';
    const owner2 = '628999000222';
    const engMulti = createWhatsAppBotEngine({
      db,
      waClient: waMulti,
      shomerchClient: mockShomerch,
      settings: {
        NamaBot: 'BackupBot',
        OwnerPhones: [owner1, owner2],
        WaAutoSendBackup: true,
        WaRequireGroupMember: false,
        WaRequireVerification: false,
        Shomerch: { QrExpiresIn: 720 },
      },
      dataDir: qrDataDir,
      rootDir: path.resolve(__dirname, '..'),
      logger: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
    });

    const tmpBackup = path.join(qrDataDir, 'test-scheduled-backup.sqlite');
    fs.writeFileSync(tmpBackup, Buffer.from('SQLITE_TEST_BACKUP_PAYLOAD'));

    try {
      // 1. Default enabled -> sends document to BOTH owners via DM only (never to any @g.us)
      db.setSetting('WA_AUTO_SEND_BACKUP', 'true');
      waMulti.sent.length = 0;
      const res1 = await engMulti.sendScheduledBackupToOwners(tmpBackup, { delayMs: 0 });
      expect(res1.sent).toBe(2);
      expect(res1.oversized).toBe(false);
      const docs = waMulti.sent.filter((m) => m.type === 'document');
      expect(docs.length).toBe(2);
      expect(docs.map((d) => d.target).sort().join(',')).toBe(`${owner1},${owner2}`);
      expect(docs[0].caption.includes('Backup SQLite Otomatis')).toBe(true);

      // 2. Oversized file -> sends safe text alert to both owners instead of failing WA document upload
      waMulti.sent.length = 0;
      const resOver = await engMulti.sendScheduledBackupToOwners(tmpBackup, { delayMs: 0, maxBytes: 5 });
      expect(resOver.sent).toBe(2);
      expect(resOver.oversized).toBe(true);
      expect(waMulti.sent.filter((m) => m.type === 'text' && m.text.includes('melebihi batas kirim WA')).length).toBe(2);

      // 3. Disabled via WA_AUTO_SEND_BACKUP=false -> skips sending
      db.setSetting('WA_AUTO_SEND_BACKUP', 'false');
      waMulti.sent.length = 0;
      const resOff = await engMulti.sendScheduledBackupToOwners(tmpBackup, { delayMs: 0 });
      expect(resOff.skipped).toBe(true);
      expect(resOff.sent).toBe(0);
      expect(waMulti.sent.length).toBe(0);
    } finally {
      db.setSetting('WA_AUTO_SEND_BACKUP', 'true');
      try { fs.unlinkSync(tmpBackup); } catch {}
      engMulti.stop();
    }
  });
});
