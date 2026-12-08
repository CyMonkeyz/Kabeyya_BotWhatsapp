'use strict';

const MAX_ORDER_QTY = 50;

class PricingError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'PricingError';
    this.code = code;
    this.details = details;
  }
}

function positiveInteger(value, code, label) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new PricingError(code, `${label} harus berupa bilangan bulat positif.`);
  }
  return number;
}

function nonNegativeInteger(value, code, label) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new PricingError(code, `${label} harus berupa bilangan bulat minimal 0.`);
  }
  return number;
}

function validateOrderQuantity(value, {
  maxQty = MAX_ORDER_QTY,
  available = null,
  allowLegacyOverLimit = false,
} = {}) {
  const quantity = positiveInteger(value, 'INVALID_QUANTITY', 'Jumlah');
  if (!allowLegacyOverLimit && quantity > maxQty) {
    throw new PricingError('MAX_ORDER_QTY', `Maksimal ${maxQty} akun per transaksi.`, { maxQty });
  }
  if (available !== null && quantity > Number(available)) {
    throw new PricingError('INSUFFICIENT_STOCK', 'Stok tidak mencukupi.', {
      requested: quantity,
      available: Math.max(0, Number(available) || 0),
    });
  }
  return quantity;
}

function validateBulkTiers(tiers, normalPrice, { maxQty = MAX_ORDER_QTY } = {}) {
  const rows = Array.isArray(tiers) ? tiers : [];
  if (!rows.length) return [];
  const basePrice = positiveInteger(normalPrice, 'INVALID_NORMAL_PRICE', 'Harga normal');
  const normalized = [];
  let previousMin = 1;
  let previousPrice = basePrice;

  rows.forEach((tier, index) => {
    const minQty = positiveInteger(
      tier?.min_qty ?? tier?.minQty,
      'INVALID_BULK_MIN_QTY',
      `Minimum tier ${index + 1}`
    );
    const pricePerUnit = positiveInteger(
      tier?.price_per_unit ?? tier?.pricePerUnit ?? tier?.price,
      'INVALID_BULK_PRICE',
      `Harga tier ${index + 1}`
    );
    if (minQty < 2 || minQty > maxQty) {
      throw new PricingError(
        'INVALID_BULK_MIN_QTY',
        `Minimum tier harus berada di antara 2 dan ${maxQty}.`,
        { index, minQty, maxQty }
      );
    }
    if (minQty <= previousMin) {
      throw new PricingError(
        'INVALID_BULK_ORDER',
        'Minimum tier harus berurutan naik dan tidak boleh duplikat.',
        { index, minQty, previousMin }
      );
    }
    if (pricePerUnit >= previousPrice) {
      throw new PricingError(
        'INVALID_BULK_PRICE_ORDER',
        index === 0
          ? 'Harga bulk harus lebih murah daripada harga normal.'
          : 'Harga tier berikutnya harus lebih murah daripada tier sebelumnya.',
        { index, pricePerUnit, previousPrice }
      );
    }
    normalized.push({ min_qty: minQty, price_per_unit: pricePerUnit });
    previousMin = minQty;
    previousPrice = pricePerUnit;
  });
  return normalized;
}

function analyzeBulkTiers(tiers, normalPrice, options = {}) {
  const rows = Array.isArray(tiers) ? tiers : [];
  const analyzed = [];
  let accepted = [];
  for (const tier of rows) {
    try {
      accepted = validateBulkTiers([...accepted, tier], normalPrice, options);
      analyzed.push({ ...accepted[accepted.length - 1], valid: true, validation_error: null });
    } catch (error) {
      analyzed.push({
        ...tier,
        min_qty: Number(tier?.min_qty ?? tier?.minQty ?? 0),
        price_per_unit: Number(tier?.price_per_unit ?? tier?.pricePerUnit ?? tier?.price ?? 0),
        valid: false,
        validation_error: error.code || 'INVALID_BULK_TIER',
      });
    }
  }
  return analyzed;
}

function resolvePricing({
  quantity,
  normalPrice,
  tiers = [],
  discount = 0,
  maxQty = MAX_ORDER_QTY,
  allowLegacyOverLimit = false,
}) {
  const qty = validateOrderQuantity(quantity, { maxQty, allowLegacyOverLimit });
  const basePrice = nonNegativeInteger(normalPrice, 'INVALID_NORMAL_PRICE', 'Harga normal');
  const validTiers = analyzeBulkTiers(tiers, basePrice, { maxQty }).filter((tier) => tier.valid);
  const activeTier = validTiers
    .filter((tier) => tier.min_qty <= qty)
    .sort((a, b) => b.min_qty - a.min_qty)[0] || null;
  const unitPrice = activeTier ? activeTier.price_per_unit : basePrice;
  const subtotal = qty * unitPrice;
  const safeDiscount = Math.min(subtotal, Math.max(0, Number(discount) || 0));
  const total = subtotal - safeDiscount;
  return {
    quantity: qty,
    normalPrice: basePrice,
    unitPrice,
    subtotal,
    discount: safeDiscount,
    total,
    savings: (basePrice - unitPrice) * qty,
    bulkTier: activeTier,
    nextTier: validTiers.find((tier) => tier.min_qty > qty) || null,
    tiers: validTiers,
  };
}

module.exports = {
  MAX_ORDER_QTY,
  PricingError,
  validateOrderQuantity,
  validateBulkTiers,
  analyzeBulkTiers,
  resolvePricing,
};
