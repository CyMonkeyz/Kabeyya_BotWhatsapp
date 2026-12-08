'use strict';

const {
  formatHomeCaption,
  formatProductDelivery,
  formatOrderSummary,
  formatWaitlistRestockAlert,
  formatWarrantyReport,
  formatTestimoniPost,
  formatCustomerStockLine,
  maskBuyerName,
} = require('../lib/waMessages');

describe('lib/waMessages', () => {
  test('formats home menu in WhatsApp Markdown without raw HTML tags', () => {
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
    expect(text.includes('<b>')).toBe(false);
    expect(text.includes('<code>')).toBe(false);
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

  test('formats waitlist alert, warranty report, and masked testimoni post', () => {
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
  });
});
