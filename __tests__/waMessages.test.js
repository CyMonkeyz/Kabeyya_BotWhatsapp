'use strict';

const {
  DIVIDER,
  formatRupiah,
  formatHomeCaption,
  formatOwnerHomeCaption,
  formatGroupMenuCaption,
  formatGroupStockBoard,
  formatPriceCalculatorCaption,
  formatManualReviewList,
  formatProductDelivery,
  formatOrderSummary,
  formatWaitlistRestockAlert,
  formatWarrantyReport,
  formatTestimoniPost,
  formatCustomerStockLine,
  maskBuyerName,
} = require('../lib/waMessages');

describe('lib/waMessages', () => {
  test('formats home menu in WhatsApp Markdown without raw HTML tags or wide dividers', () => {
    expect(DIVIDER.length <= 20).toBe(true);
    expect(formatRupiah(25000)).toBe('Rp25.000');

    const text = formatHomeCaption({
      botName: 'Kabeyya WA',
      userId: '6281234567890',
      displayName: 'Rani',
      totalSpend: 50000,
      saldo: 25000,
      totalSold: 120,
      totalUsers: 45,
      activeFlashSales: 2,
    });
    expect(text.includes('*KABEYYA WA — AUTO ORDER*')).toBe(true);
    expect(text.includes('*1.*')).toBe(true);
    expect(text.includes('Rp25.000')).toBe(true);
    expect(text.includes('<b>')).toBe(false);
    expect(text.includes('<code>')).toBe(false);
    expect(text.includes('PANEL OWNER')).toBe(false);
  });

  test('formats distinct Owner panel menu, Group menu, Live Stock Board, Price Calculator, and Manual Review queue', () => {
    const ownerHome = formatOwnerHomeCaption({
      botName: 'Kabeyya WA',
      maintenance: false,
      pendingQris: 3,
      stockCount: 50,
      todayTransactions: 10,
      todayOmzet: 250000,
      openReviews: 2,
      activeFlashSales: 1,
    });
    expect(ownerHome.includes('PANEL OWNER')).toBe(true);
    expect(ownerHome.includes('Rp250.000')).toBe(true);
    expect(ownerHome.includes('*14.*')).toBe(true);
    expect(ownerHome.includes('/review')).toBe(true);

    const grpMember = formatGroupMenuCaption({ botName: 'Kabeyya WA', isOwner: false, activeFlashSales: 1 });
    expect(grpMember.includes('MENU GRUP')).toBe(true);
    expect(grpMember.includes('/enablegroup')).toBe(false);

    const grpOwner = formatGroupMenuCaption({ botName: 'Kabeyya WA', isOwner: true, activeFlashSales: 1 });
    expect(grpOwner.includes('/enablegroup')).toBe(true);
    expect(grpOwner.includes('/pushstok')).toBe(true);

    const board = formatGroupStockBoard({
      botName: 'Kabeyya WA',
      items: [{ id: 1, nama: 'Netflix 1B', kode: 'NF1B', category: 'Streaming', harga: 25000, stok: 8 }],
      bulkMap: new Map([[1, [{ min_qty: 3, price_per_unit: 20000 }]]]),
    });
    expect(board.includes('PAPAN STOK')).toBe(true);
    expect(board.includes('🏷️')).toBe(true);
    expect(board.includes('Rp25.000')).toBe(true);

    const calc = formatPriceCalculatorCaption({
      item: { nama: 'Netflix 1B', kode: 'NF1B' },
      quantity: 5,
      normalPrice: 25000,
      unitPrice: 20000,
      total: 100000,
      isBulkTier: true,
      stock: 10,
      isGroup: true,
    });
    expect(calc.includes('KALKULATOR HARGA GROSIR')).toBe(true);
    expect(calc.includes('Hemat: *Rp25.000* (20%)')).toBe(true);
    expect(calc.includes('.beli NF1B 5')).toBe(true);

    const revText = formatManualReviewList([
      { trxid: 'ORD-LATE-1', whatsapp_id: '628111', amount: 15022, reason: 'late_payment_canceled', created_at: '2026-12-12T10:00:00Z' },
    ]);
    expect(revText.includes('ORD-LATE-1')).toBe(true);
    expect(revText.includes('/resolve <TRXID>')).toBe(true);
  });

  test('formats stock lines as Email | Password while preserving URLs', () => {
    expect(formatCustomerStockLine('user@mail.com:secret123')).toBe('user@mail.com | secret123');
    expect(formatCustomerStockLine('https://example.com/redeem?a=1')).toBe('https://example.com/redeem?a=1');
  });

  test('builds product delivery with TMail access and warranty terms', () => {
    const summary = formatOrderSummary({
      trxid: 'ORD-123',
      productName: 'Netflix 1 Bulan',
      quantity: 1,
      unitPrice: 25000,
      subtotal: 25000,
      total: 25000,
      payment: 'QRIS',
      dateText: '08/12/2026 10:00 WIB',
    });
    const messages = formatProductDelivery({
      productName: 'Netflix 1 Bulan',
      stockLines: ['buyer@mail.com:pass999'],
      terms: 'Garansi 30 hari',
      orderSummary: summary,
      botName: 'KabeyyaB2B',
      hasTmail: true,
      tmailAccess: 'https://tmail.example.com/inbox',
    });
    expect(messages.length).toBe(1);
    expect(messages[0].includes('buyer@mail.com | pass999')).toBe(true);
    expect(messages[0].includes('https://tmail.example.com/inbox')).toBe(true);
    expect(messages[0].includes('Garansi 30 hari')).toBe(true);
    expect(messages[0].includes('<b>')).toBe(false);
  });

  test('formats waitlist alert, warranty report, and masked testimoni post cleanly without broken nested markdown', () => {
    expect(maskBuyerName('Andi Wijaya')).toBe('An*****');
    const waitlist = formatWaitlistRestockAlert({
      productName: 'Spotify Fam',
      productCode: 'SPOTFAM',
      stockCount: 5,
      price: 15000,
    });
    expect(waitlist.includes('beli SPOTFAM')).toBe(true);

    const warranty = formatWarrantyReport({
      detail: { trxid: 'ORD-1', nama: 'Spotify Fam', jumlah: 1, tanggal: '2026-12-08T10:00:00Z' },
      contactText: 'https://wa.me/628111',
    });
    expect(warranty.includes('ORD-1')).toBe(true);

    const testi = formatTestimoniPost({
      buyerName: 'Siti',
      productName: 'Spotify Fam',
      quantity: 2,
      rating: 5,
      botName: 'KabeyyaB2B',
    });
    expect(testi.includes('Si**')).toBe(true);
    expect(testi.includes('(5/5)')).toBe(true);
    expect(testi.includes('_Terima kasih sudah belanja di_ *KabeyyaB2B*!')).toBe(true);
  });
});
