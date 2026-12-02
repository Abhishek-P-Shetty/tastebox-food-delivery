import { safeJsonParse } from '../db/database.js';
import { roundMoney } from '../utils/security.js';

const TAX_RATE = 0.05; // Transparent 5% GST/VAT
const OWNER_PLATFORM_FEE_RATE = 0.05; // Fair 5% flat fee vs 25-35% industry norm

/**
 * Compute personalized taste match percentage (0-100) and allergen safety flags for a menu item.
 */
export function evaluateTasteMatch(item, prefs) {
  const dietaryTags = Array.isArray(item.dietary_tags)
    ? item.dietary_tags
    : safeJsonParse(item.dietary_tags, []);
  const itemAllergens = Array.isArray(item.allergens)
    ? item.allergens
    : safeJsonParse(item.allergens, []);

  if (!prefs) {
    return {
      taste_match_score: 75,
      allergen_conflict: false,
      conflicting_allergens: [],
      matched_tags: []
    };
  }

  const userAllergens = safeJsonParse(prefs.allergens, []).map((a) => a.toLowerCase());
  const conflicting = itemAllergens.filter((a) => userAllergens.includes(a.toLowerCase()));

  let score = 60;
  // Spice alignment
  const spiceScale = { mild: 1, medium: 2, spicy: 3, extra_hot: 4 };
  const userSpice = spiceScale[prefs.spice_level] || 2;
  const itemSpice = spiceScale[item.spice_level] || 2;
  const spiceDiff = Math.abs(userSpice - itemSpice);
  score += spiceDiff === 0 ? 20 : spiceDiff === 1 ? 10 : -10;

  // Dietary tag match
  const userDiet = safeJsonParse(prefs.dietary_tags, []).map((t) => t.toLowerCase());
  const matchedTags = dietaryTags.filter((t) => userDiet.includes(t.toLowerCase()));
  score += Math.min(20, matchedTags.length * 10);

  // Budget fit
  if (prefs.max_budget && Number(item.price) <= Number(prefs.max_budget)) {
    score += 5;
  }

  // Heavy penalty for allergen conflict so unsafe food never ranks high
  if (conflicting.length > 0) {
    score = Math.max(5, score - 50);
  }

  return {
    taste_match_score: Math.min(100, Math.max(0, score)),
    allergen_conflict: conflicting.length > 0,
    conflicting_allergens: conflicting,
    matched_tags: matchedTags
  };
}

/**
 * Validate a coupon against subtotal and compute discount amount.
 */
const PAYMENT_LABELS = { ONLINE_UPI: 'UPI', ONLINE_CARD: 'card', COD: 'cash on delivery' };

export async function validateCoupon(db, code, subtotal, baseDeliveryFee, paymentMethod = null) {
  if (!code || !code.trim()) {
    return { valid: false, reason: 'Coupon code is required.' };
  }
  const normalized = code.trim().toUpperCase();
  const coupon = await db.prepare('SELECT * FROM coupons WHERE code = ?').get(normalized);

  if (!coupon) {
    return { valid: false, reason: `Coupon "${normalized}" does not exist.` };
  }
  if (!coupon.is_active) {
    return { valid: false, reason: `Coupon "${normalized}" is currently disabled.` };
  }
  const today = new Date().toISOString().slice(0, 10);
  if (coupon.expires_at < today) {
    return { valid: false, reason: `Coupon "${normalized}" expired on ${coupon.expires_at}.` };
  }
  if (coupon.used_count >= coupon.usage_limit) {
    return { valid: false, reason: `Coupon "${normalized}" usage limit has been reached.` };
  }
  if (coupon.payment_method && paymentMethod && coupon.payment_method !== paymentMethod) {
    return {
      valid: false,
      reason: `"${normalized}" works only when you pay by ${PAYMENT_LABELS[coupon.payment_method] || coupon.payment_method}. Change the payment method to use it.`
    };
  }
  if (subtotal < coupon.min_order) {
    return {
      valid: false,
      reason: `Minimum order of $${Number(coupon.min_order).toFixed(2)} required for "${normalized}".`
    };
  }

  let discount = 0;
  let effectiveDeliveryFee = Number(baseDeliveryFee);

  if (coupon.discount_type === 'percent') {
    discount = roundMoney((subtotal * coupon.discount_value) / 100);
    discount = Math.min(discount, coupon.max_discount);
  } else if (coupon.discount_type === 'flat') {
    discount = Math.min(roundMoney(coupon.discount_value), subtotal);
  } else if (coupon.discount_type === 'free_delivery') {
    discount = roundMoney(effectiveDeliveryFee);
    effectiveDeliveryFee = 0;
  }

  return {
    valid: true,
    coupon,
    discount: roundMoney(discount),
    effectiveDeliveryFee: roundMoney(effectiveDeliveryFee)
  };
}

/**
 * Compute transparent price breakdown with zero hidden fees.
 */
export async function calculateOrderTotals(db, itemsWithPrices, baseDeliveryFee, couponCode = null, paymentMethod = null) {
  const subtotal = roundMoney(
    itemsWithPrices.reduce((sum, line) => sum + Number(line.price) * Number(line.quantity), 0)
  );
  const taxAmount = roundMoney(subtotal * TAX_RATE);
  let deliveryFee = roundMoney(baseDeliveryFee);
  let discountAmount = 0;
  let appliedCoupon = null;
  let couponError = null;

  if (couponCode && couponCode.trim()) {
    const check = await validateCoupon(db, couponCode, subtotal, baseDeliveryFee, paymentMethod);
    if (check.valid) {
      discountAmount = check.discount;
      deliveryFee = check.effectiveDeliveryFee;
      appliedCoupon = check.coupon.code;
    } else {
      couponError = check.reason;
    }
  }

  const totalAmount = roundMoney(
    Math.max(0, subtotal + taxAmount + Number(baseDeliveryFee) - discountAmount)
  );
  const platformFeeTransparent = roundMoney(subtotal * OWNER_PLATFORM_FEE_RATE);

  return {
    subtotal,
    delivery_fee: deliveryFee,
    base_delivery_fee: roundMoney(baseDeliveryFee),
    tax_amount: taxAmount,
    discount_amount: discountAmount,
    hidden_fees: 0,
    total_amount: totalAmount,
    platform_fee_transparent: platformFeeTransparent,
    applied_coupon: appliedCoupon,
    coupon_error: couponError
  };
}
