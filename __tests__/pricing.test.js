'use strict';

const {
  MAX_ORDER_QTY,
  validateOrderQuantity,
  validateBulkTiers,
  analyzeBulkTiers,
  resolvePricing,
} = require('../lib/pricing');

function throws(fn) {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

describe('PricingService', () => {
  const tiers = [
    { min_qty: 5, price_per_unit: 9000 },
    { min_qty: 10, price_per_unit: 8000 },
    { min_qty: 25, price_per_unit: 7000 },
  ];

  test('applies the highest reached tier to every unit', () => {
    const price = resolvePricing({ quantity: 10, normalPrice: 10000, tiers });
    expect(price.unitPrice).toBe(8000);
    expect(price.subtotal).toBe(80000);
    expect(price.savings).toBe(20000);
    expect(price.bulkTier.min_qty).toBe(10);
    expect(price.nextTier.min_qty).toBe(25);
  });

  test('uses exact boundary tiers and caps discounts at subtotal', () => {
    expect(resolvePricing({ quantity: 4, normalPrice: 10000, tiers }).unitPrice).toBe(10000);
    expect(resolvePricing({ quantity: 5, normalPrice: 10000, tiers }).unitPrice).toBe(9000);
    expect(resolvePricing({ quantity: 50, normalPrice: 10000, tiers, discount: 999999 }).total).toBe(0);
  });

  test('rejects duplicate, descending quantity, rising price, decimals, and tiers above 50', () => {
    expect(throws(() => validateBulkTiers([{ min_qty: 5, price_per_unit: 9000 }, { min_qty: 5, price_per_unit: 8000 }], 10000))).toBe(true);
    expect(throws(() => validateBulkTiers([{ min_qty: 10, price_per_unit: 9000 }, { min_qty: 5, price_per_unit: 8000 }], 10000))).toBe(true);
    expect(throws(() => validateBulkTiers([{ min_qty: 5, price_per_unit: 9000 }, { min_qty: 10, price_per_unit: 9500 }], 10000))).toBe(true);
    expect(throws(() => validateBulkTiers([{ min_qty: 2.5, price_per_unit: 9000 }], 10000))).toBe(true);
    expect(throws(() => validateBulkTiers([{ min_qty: 51, price_per_unit: 9000 }], 10000))).toBe(true);
  });

  test('marks legacy invalid tiers and excludes them from pricing', () => {
    const legacy = analyzeBulkTiers([
      { min_qty: 5, price_per_unit: 9000 },
      { min_qty: 10, price_per_unit: 9500 },
    ], 10000);
    expect(legacy[0].valid).toBe(true);
    expect(legacy[1].valid).toBe(false);
    expect(resolvePricing({ quantity: 10, normalPrice: 10000, tiers: legacy }).unitPrice).toBe(9000);
  });

  test('enforces quantity 1 through 50 unless explicitly recovering a legacy payment', () => {
    expect(validateOrderQuantity(1)).toBe(1);
    expect(validateOrderQuantity(MAX_ORDER_QTY)).toBe(50);
    expect(throws(() => validateOrderQuantity(0))).toBe(true);
    expect(throws(() => validateOrderQuantity(51))).toBe(true);
    expect(validateOrderQuantity(51, { allowLegacyOverLimit: true })).toBe(51);
    expect(throws(() => validateOrderQuantity(10, { available: 9 }))).toBe(true);
  });
});
