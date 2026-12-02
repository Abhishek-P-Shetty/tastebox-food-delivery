import crypto from 'node:crypto';
import { runInTransaction, safeJsonParse } from '../db/database.js';
import { calculateOrderTotals, validateCoupon } from './pricingService.js';

const ALLOWED_OWNER_TRANSITIONS = {
  CONFIRMED: ['PREPARING'],
  PREPARING: ['OUT_FOR_DELIVERY'],
  OUT_FOR_DELIVERY: ['DELIVERED']
};

export class DomainError extends Error {
  constructor(message, statusCode = 400, code = 'BAD_REQUEST') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Hydrate an order with its items, payment, restaurant info, and status history.
 */
export async function getFullOrder(db, orderId) {
  const order = await db.prepare(`
    SELECT o.*, r.name AS restaurant_name, r.cuisine AS restaurant_cuisine, r.image_emoji AS restaurant_emoji,
           r.prep_time_mins, r.owner_id AS restaurant_owner_id,
           u.name AS customer_name, u.email AS customer_email, u.phone AS customer_phone
    FROM orders o
    JOIN restaurants r ON r.id = o.restaurant_id
    JOIN users u ON u.id = o.customer_id
    WHERE o.id = ?
  `).get(orderId);

  if (!order) return null;

  const items = (await db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId)).map((it) => ({
    ...it,
    allergens_snapshot: safeJsonParse(it.allergens_snapshot, [])
  }));

  const payment = await db.prepare('SELECT * FROM payments WHERE order_id = ?').get(orderId);
  const history = await db.prepare('SELECT * FROM order_status_history WHERE order_id = ? ORDER BY id ASC').all(orderId);

  return {
    ...order,
    address_snapshot: safeJsonParse(order.address_snapshot, {}),
    items,
    payment,
    history
  };
}

function passesLuhn(digits) {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = Number(digits[i]);
    if (double) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    double = !double;
  }
  return sum % 10 === 0;
}

/**
 * Simulate & verify payment gateway call for Online (UPI/Card) or COD.
 */
export function verifyPaymentPayload({ method, amount, paymentDetails = {} }) {
  const allowedMethods = ['ONLINE_UPI', 'ONLINE_CARD', 'COD'];
  if (!allowedMethods.includes(method)) {
    throw new DomainError('Unsupported payment method. Use ONLINE_UPI, ONLINE_CARD, or COD.', 400, 'INVALID_PAYMENT_METHOD');
  }
  if (amount <= 0) {
    throw new DomainError('Order amount must be greater than zero.', 400, 'INVALID_AMOUNT');
  }

  if (method === 'ONLINE_UPI') {
    const upiId = (paymentDetails.upi_id || '').trim();
    if (!/^[a-z0-9._-]{2,}@[a-z][a-z0-9]{1,}$/i.test(upiId)) {
      throw new DomainError('Please enter a valid UPI ID (e.g., name@upi) to verify online payment.', 400, 'PAYMENT_VERIFICATION_FAILED');
    }
    if (upiId.toLowerCase().startsWith('fail@')) {
      throw new DomainError('Payment gateway declined the UPI transaction. No funds were captured.', 402, 'PAYMENT_DECLINED');
    }
    return {
      verified: true,
      paymentStatus: 'VERIFIED',
      transactionRef: `UPI-${crypto.randomBytes(4).toString('hex').toUpperCase()}`
    };
  }

  if (method === 'ONLINE_CARD') {
    const digits = String(paymentDetails.card_number || '').replace(/\D/g, '');
    if (digits.length < 13 || digits.length > 19) {
      throw new DomainError('Please enter a valid card number (13 to 19 digits).', 400, 'PAYMENT_VERIFICATION_FAILED');
    }
    // Demo gateway: these test numbers are always declined by the "issuer".
    if (digits.endsWith('0000') || digits === '4000000000000002') {
      throw new DomainError('Card authorization declined by issuer.', 402, 'PAYMENT_DECLINED');
    }
    if (!passesLuhn(digits)) {
      throw new DomainError('That card number does not look right. Please check it and try again.', 400, 'PAYMENT_VERIFICATION_FAILED');
    }
    if (String(paymentDetails.card_name || '').trim().length < 2) {
      throw new DomainError('Please enter the name printed on the card.', 400, 'PAYMENT_VERIFICATION_FAILED');
    }
    const expiry = String(paymentDetails.card_expiry || '').match(/^(\d{2})\s*\/\s*(\d{2})$/);
    const month = expiry ? Number(expiry[1]) : 0;
    const year = expiry ? 2000 + Number(expiry[2]) : 0;
    const now = new Date();
    if (!expiry || month < 1 || month > 12 || year < now.getFullYear() || (year === now.getFullYear() && month < now.getMonth() + 1)) {
      throw new DomainError('The card expiry date is invalid or has passed. Use MM/YY.', 400, 'PAYMENT_VERIFICATION_FAILED');
    }
    if (!/^\d{3,4}$/.test(String(paymentDetails.card_cvv || ''))) {
      throw new DomainError('Please enter the 3 or 4 digit security code (CVV).', 400, 'PAYMENT_VERIFICATION_FAILED');
    }
    return {
      verified: true,
      paymentStatus: 'VERIFIED',
      transactionRef: `CARD-${digits.slice(-4)}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
    };
  }

  // Cash on Delivery
  return {
    verified: true,
    paymentStatus: 'PENDING',
    transactionRef: `COD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`
  };
}

/**
 * Atomically place an order from the user's cart, verify payment, deduct stock, and clear cart.
 */
export async function placeOrder(db, user, payload) {
  const {
    addressId,
    customAddress,
    deliveryMode = 'SAVED',
    paymentMethod = 'ONLINE_UPI',
    paymentDetails = {},
    couponCode = '',
    customerNotes = '',
    idempotencyKey = null
  } = payload;

  return runInTransaction(db, async () => {
    await db.prepare('SELECT id FROM users WHERE id = ? FOR UPDATE').get(user.id);

    // Re-check under the customer lock to prevent duplicate concurrent retries.
    if (idempotencyKey) {
      const existing = await db.prepare('SELECT id FROM orders WHERE idempotency_key = ? AND customer_id = ?').get(idempotencyKey, user.id);
      if (existing) {
        return { deduplicated: true, order: await getFullOrder(db, existing.id) };
      }
    }

    if (couponCode && couponCode.trim()) {
      await db.prepare('SELECT code FROM coupons WHERE code = ? FOR UPDATE').get(couponCode.trim().toUpperCase());
    }

    const cartRows = await db.prepare(`
      SELECT c.item_id, c.quantity, c.notes,
             m.name, m.price, m.restaurant_id, m.is_available, m.stock_qty, m.allergens,
             r.name AS restaurant_name, r.delivery_fee, r.min_order, r.is_open, r.approval_status
      FROM cart_items c
      JOIN menu_items m ON m.id = c.item_id
      JOIN restaurants r ON r.id = m.restaurant_id
      WHERE c.user_id = ?
    `).all(user.id);

    if (cartRows.length === 0) {
      throw new DomainError('Your cart is empty. Add food items before placing an order.', 400, 'EMPTY_CART');
    }

    // Ensure all cart items belong to the same restaurant
    const restaurantIds = new Set(cartRows.map((c) => c.restaurant_id));
    if (restaurantIds.size > 1) {
      throw new DomainError('Cart contains items from multiple restaurants. Please order from one restaurant at a time.', 400, 'MULTI_RESTAURANT_CART');
    }

    const first = cartRows[0];
    if (first.approval_status !== 'approved' || !first.is_open) {
      throw new DomainError(`${first.restaurant_name} is currently closed or unavailable for ordering.`, 409, 'RESTAURANT_UNAVAILABLE');
    }

    // Validate item availability & stock
    for (const row of cartRows) {
      if (!row.is_available) {
        throw new DomainError(`"${row.name}" is currently sold out.`, 409, 'ITEM_UNAVAILABLE');
      }
      if (row.stock_qty < row.quantity) {
        throw new DomainError(`Only ${row.stock_qty} unit(s) of "${row.name}" remaining in stock.`, 409, 'INSUFFICIENT_STOCK');
      }
    }

    // Resolve delivery address (saved, current GPS, or manual)
    let resolvedAddress = null;
    if (deliveryMode === 'SAVED' && addressId) {
      const addr = await db.prepare('SELECT * FROM addresses WHERE id = ? AND user_id = ?').get(addressId, user.id);
      if (!addr) {
        throw new DomainError('Selected saved address was not found.', 404, 'ADDRESS_NOT_FOUND');
      }
      resolvedAddress = {
        label: addr.label,
        street: addr.street,
        city: addr.city,
        postal_code: addr.postal_code,
        landmark: addr.landmark,
        latitude: addr.latitude,
        longitude: addr.longitude
      };
    } else if (customAddress && customAddress.street && customAddress.city) {
      resolvedAddress = {
        label: deliveryMode === 'CURRENT_GPS' ? 'Current GPS Location' : (customAddress.label || 'Custom Address'),
        street: String(customAddress.street).trim(),
        city: String(customAddress.city).trim(),
        postal_code: String(customAddress.postal_code || '').trim(),
        landmark: String(customAddress.landmark || '').trim(),
        latitude: customAddress.latitude ?? null,
        longitude: customAddress.longitude ?? null
      };
    } else {
      const defaultAddr = await db.prepare('SELECT * FROM addresses WHERE user_id = ? ORDER BY is_default DESC, id ASC LIMIT 1').get(user.id);
      if (defaultAddr) {
        resolvedAddress = {
          label: defaultAddr.label,
          street: defaultAddr.street,
          city: defaultAddr.city,
          postal_code: defaultAddr.postal_code,
          landmark: defaultAddr.landmark,
          latitude: defaultAddr.latitude,
          longitude: defaultAddr.longitude
        };
      }
    }

    if (!resolvedAddress) {
      throw new DomainError('Please enter a delivery address or select a saved address.', 400, 'MISSING_ADDRESS');
    }

    // Validate coupon explicitly if provided so invalid coupon never silently succeeds
    const subtotalCheck = cartRows.reduce((s, r) => s + r.price * r.quantity, 0);
    if (subtotalCheck < first.min_order) {
      throw new DomainError(
        `Minimum order for ${first.restaurant_name} is $${Number(first.min_order).toFixed(2)}.`,
        400,
        'MIN_ORDER_NOT_MET'
      );
    }

    if (couponCode && couponCode.trim()) {
      const couponCheck = await validateCoupon(db, couponCode, subtotalCheck, first.delivery_fee, paymentMethod);
      if (!couponCheck.valid) {
        throw new DomainError(couponCheck.reason, 400, 'INVALID_COUPON');
      }
    }

    const totals = await calculateOrderTotals(db, cartRows, first.delivery_fee, couponCode, paymentMethod);

    // Verify payment with Payment Gateway Actor
    const paymentVerification = verifyPaymentPayload({
      method: paymentMethod,
      amount: totals.total_amount,
      paymentDetails
    });

    // Allergen cross-check alert for kitchen safety
    const prefs = await db.prepare('SELECT allergens FROM taste_preferences WHERE user_id = ?').get(user.id);
    const userAllergens = prefs ? safeJsonParse(prefs.allergens, []) : [];
    const dishAllergens = new Set();
    for (const row of cartRows) {
      for (const a of safeJsonParse(row.allergens, [])) dishAllergens.add(a);
    }
    const matchingAllergens = userAllergens.filter((a) => dishAllergens.has(a));
    const allergenAlertParts = [];
    if (userAllergens.length) allergenAlertParts.push(`Customer Allergies: ${userAllergens.join(', ')}`);
    if (matchingAllergens.length) allergenAlertParts.push(`⚠️ DISH MATCH: ${matchingAllergens.join(', ')}`);
    const allergenAlert = allergenAlertParts.join(' | ');

    const orderNumber = `TB-${new Date().getFullYear()}-${crypto.randomInt(100000, 999999)}`;

    const orderInsert = await db.prepare(`
      INSERT INTO orders (
        order_number, customer_id, restaurant_id, address_snapshot, delivery_mode,
        subtotal, delivery_fee, tax_amount, discount_amount, total_amount,
        platform_fee_transparent, coupon_code, status, customer_notes, allergen_alert, idempotency_key
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PLACED', ?, ?, ?)
    `).run(
      orderNumber,
      user.id,
      first.restaurant_id,
      JSON.stringify(resolvedAddress),
      ['SAVED', 'CURRENT_GPS', 'MANUAL'].includes(deliveryMode) ? deliveryMode : 'MANUAL',
      totals.subtotal,
      totals.delivery_fee,
      totals.tax_amount,
      totals.discount_amount,
      totals.total_amount,
      totals.platform_fee_transparent,
      totals.applied_coupon,
      String(customerNotes || '').trim().slice(0, 400),
      allergenAlert,
      idempotencyKey || null
    );

    const orderId = Number(orderInsert.lastInsertRowid);

    const insertOrderItem = db.prepare(`
      INSERT INTO order_items (order_id, item_id, item_name, unit_price, quantity, line_total, allergens_snapshot)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const deductStock = db.prepare('UPDATE menu_items SET stock_qty = stock_qty - ? WHERE id = ? AND stock_qty >= ?');

    for (const row of cartRows) {
      const lineTotal = Math.round((row.price * row.quantity + Number.EPSILON) * 100) / 100;
      await insertOrderItem.run(orderId, row.item_id, row.name, row.price, row.quantity, lineTotal, row.allergens);
      const updated = await deductStock.run(row.quantity, row.item_id, row.quantity);
      if (updated.changes === 0) {
        throw new DomainError(`Stock changed for "${row.name}". Please review cart.`, 409, 'STOCK_RACE');
      }
    }

    if (totals.applied_coupon) {
      await db.prepare('UPDATE coupons SET used_count = used_count + 1 WHERE code = ?').run(totals.applied_coupon);
    }

    await db.prepare(`
      INSERT INTO payments (order_id, user_id, method, amount, status, transaction_ref, coupon_code, verified_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      orderId,
      user.id,
      paymentMethod,
      totals.total_amount,
      paymentVerification.paymentStatus,
      paymentVerification.transactionRef,
      totals.applied_coupon,
      paymentVerification.paymentStatus === 'VERIFIED' ? new Date().toISOString() : null
    );

    await db.prepare(`
      INSERT INTO order_status_history (order_id, status, actor_id, actor_role, note)
      VALUES (?, 'PLACED', ?, 'customer', ?)
    `).run(orderId, user.id, `Order placed via ${paymentMethod} (${paymentVerification.transactionRef})`);

    await db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);

    return { deduplicated: false, order: await getFullOrder(db, orderId) };
  });
}

/**
 * Cancel an order (Customer) — permitted only in PLACED or CONFIRMED state; auto-refunds online payments and restores stock.
 */
export async function cancelOrder(db, user, orderId, reason = 'Cancelled by customer') {
  return runInTransaction(db, async () => {
    const order = await db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) throw new DomainError('Order not found.', 404, 'ORDER_NOT_FOUND');
    if (order.customer_id !== user.id && user.role !== 'admin') {
      throw new DomainError('You are not authorized to cancel this order.', 403, 'FORBIDDEN');
    }
    if (!['PLACED', 'CONFIRMED'].includes(order.status)) {
      throw new DomainError(
        `Cannot cancel order while status is "${order.status}". Cancellation is allowed before preparation starts.`,
        409,
        'CANCELLATION_WINDOW_CLOSED'
      );
    }

    await db.prepare(`UPDATE orders SET status = 'CANCELLED', rejection_reason = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(String(reason || 'Cancelled by customer').slice(0, 250), orderId);

    // Restore item stock
    const items = await db.prepare('SELECT item_id, quantity FROM order_items WHERE order_id = ?').all(orderId);
    const restoreStock = db.prepare('UPDATE menu_items SET stock_qty = stock_qty + ? WHERE id = ?');
    for (const it of items) {
      await restoreStock.run(it.quantity, it.item_id);
    }

    // Refund online verified payment automatically
    const payment = await db.prepare('SELECT * FROM payments WHERE order_id = ?').get(orderId);
    if (payment && payment.status === 'VERIFIED') {
      await db.prepare(`UPDATE payments SET status = 'REFUNDED' WHERE order_id = ?`).run(orderId);
    }

    await db.prepare(`
      INSERT INTO order_status_history (order_id, status, actor_id, actor_role, note)
      VALUES (?, 'CANCELLED', ?, ?, ?)
    `).run(orderId, user.id, user.role, reason || 'Cancelled by customer');

    return getFullOrder(db, orderId);
  });
}

/**
 * Restaurant Owner Accept / Reject decision for PLACED orders.
 */
export async function ownerOrderDecision(db, owner, orderId, decision, reason = '') {
  return runInTransaction(db, async () => {
    const order = await db.prepare(`
      SELECT o.*, r.owner_id FROM orders o
      JOIN restaurants r ON r.id = o.restaurant_id
      WHERE o.id = ?
    `).get(orderId);

    if (!order) throw new DomainError('Order not found.', 404, 'ORDER_NOT_FOUND');
    if (order.owner_id !== owner.id && owner.role !== 'admin') {
      throw new DomainError('You do not own the restaurant for this order.', 403, 'FORBIDDEN');
    }
    if (order.status !== 'PLACED') {
      throw new DomainError(`Order can only be accepted/rejected when PLACED (current: ${order.status}).`, 409, 'INVALID_TRANSITION');
    }

    if (decision === 'accept') {
      await db.prepare(`UPDATE orders SET status = 'CONFIRMED', updated_at = datetime('now') WHERE id = ?`).run(orderId);
      await db.prepare(`
        INSERT INTO order_status_history (order_id, status, actor_id, actor_role, note)
        VALUES (?, 'CONFIRMED', ?, 'owner', ?)
      `).run(orderId, owner.id, reason || 'Restaurant accepted the order');
    } else if (decision === 'reject') {
      const rejectReason = String(reason || '').trim() || 'Item unavailable / Kitchen overloaded';
      await db.prepare(`UPDATE orders SET status = 'REJECTED', rejection_reason = ?, updated_at = datetime('now') WHERE id = ?`)
        .run(rejectReason.slice(0, 250), orderId);

      // Restore stock and refund online payment
      const items = await db.prepare('SELECT item_id, quantity FROM order_items WHERE order_id = ?').all(orderId);
      const restoreStock = db.prepare('UPDATE menu_items SET stock_qty = stock_qty + ? WHERE id = ?');
      for (const it of items) await restoreStock.run(it.quantity, it.item_id);

      const payment = await db.prepare('SELECT * FROM payments WHERE order_id = ?').get(orderId);
      if (payment && payment.status === 'VERIFIED') {
        await db.prepare(`UPDATE payments SET status = 'REFUNDED' WHERE order_id = ?`).run(orderId);
      }

      await db.prepare(`
        INSERT INTO order_status_history (order_id, status, actor_id, actor_role, note)
        VALUES (?, 'REJECTED', ?, 'owner', ?)
      `).run(orderId, owner.id, `Rejected: ${rejectReason}`);
    } else {
      throw new DomainError('Decision must be "accept" or "reject".', 400, 'INVALID_DECISION');
    }

    return getFullOrder(db, orderId);
  });
}

/**
 * Advance order status along the verified delivery state machine.
 */
export async function advanceOrderStatus(db, owner, orderId, nextStatus, note = '') {
  return runInTransaction(db, async () => {
    const order = await db.prepare(`
      SELECT o.*, r.owner_id FROM orders o
      JOIN restaurants r ON r.id = o.restaurant_id
      WHERE o.id = ?
    `).get(orderId);

    if (!order) throw new DomainError('Order not found.', 404, 'ORDER_NOT_FOUND');
    if (order.owner_id !== owner.id && owner.role !== 'admin') {
      throw new DomainError('You are not authorized to update this order.', 403, 'FORBIDDEN');
    }

    const allowed = ALLOWED_OWNER_TRANSITIONS[order.status] || [];
    if (!allowed.includes(nextStatus)) {
      throw new DomainError(
        `Invalid status transition from ${order.status} to ${nextStatus}. Allowed next: ${allowed.join(', ') || 'none'}.`,
        409,
        'INVALID_TRANSITION'
      );
    }

    await db.prepare(`UPDATE orders SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(nextStatus, orderId);

    // Mark COD payment verified on delivery
    if (nextStatus === 'DELIVERED') {
      await db.prepare(`UPDATE payments SET status = 'VERIFIED', verified_at = datetime('now') WHERE order_id = ? AND method = 'COD'`)
        .run(orderId);
    }

    await db.prepare(`
      INSERT INTO order_status_history (order_id, status, actor_id, actor_role, note)
      VALUES (?, ?, ?, ?, ?)
    `).run(orderId, nextStatus, owner.id, owner.role, note || `Status updated to ${nextStatus}`);

    return getFullOrder(db, orderId);
  });
}

/**
 * Customer confirms food received ("Receive food" use case) with optional rating/review.
 */
export async function confirmReceiveFood(db, user, orderId, { rating = null, reviewText = '' } = {}) {
  return runInTransaction(db, async () => {
    const order = await db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) throw new DomainError('Order not found.', 404, 'ORDER_NOT_FOUND');
    if (order.customer_id !== user.id) {
      throw new DomainError('Only the customer who placed the order can confirm receipt.', 403, 'FORBIDDEN');
    }
    if (!['OUT_FOR_DELIVERY', 'DELIVERED'].includes(order.status)) {
      throw new DomainError(`Cannot mark food received when order status is ${order.status}.`, 409, 'INVALID_RECEIPT_STATE');
    }

    const cleanRating = rating !== null && rating !== undefined ? Math.min(5, Math.max(1, Number(rating))) : null;

    await db.prepare(`
      UPDATE orders
      SET status = 'DELIVERED',
          customer_confirmed_receipt = 1,
          rating_given = COALESCE(?, rating_given),
          review_text = CASE WHEN ? != '' THEN ? ELSE review_text END,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(cleanRating, reviewText || '', String(reviewText || '').slice(0, 300), orderId);

    // Mark COD verified when customer confirms delivery receipt
    await db.prepare(`UPDATE payments SET status = 'VERIFIED', verified_at = COALESCE(verified_at, datetime('now')) WHERE order_id = ? AND method = 'COD'`)
      .run(orderId);

    if (order.status !== 'DELIVERED') {
      await db.prepare(`
        INSERT INTO order_status_history (order_id, status, actor_id, actor_role, note)
        VALUES (?, 'DELIVERED', ?, 'customer', 'Customer confirmed food received')
      `).run(orderId, user.id);
    } else if (!order.customer_confirmed_receipt) {
      await db.prepare(`
        INSERT INTO order_status_history (order_id, status, actor_id, actor_role, note)
        VALUES (?, 'DELIVERED', ?, 'customer', ?)
      `).run(orderId, user.id, cleanRating ? `Customer confirmed receipt (${cleanRating}/5 ★)` : 'Customer confirmed receipt');
    }

    // Update restaurant rolling average rating if rated
    if (cleanRating) {
      const avgRow = await db.prepare('SELECT CAST(AVG(rating_given) AS REAL) AS avg_r FROM orders WHERE restaurant_id = ? AND rating_given IS NOT NULL')
        .get(order.restaurant_id);
      if (avgRow && avgRow.avg_r) {
        await db.prepare('UPDATE restaurants SET rating = CAST(ROUND(CAST(? AS NUMERIC), 1) AS REAL) WHERE id = ?').run(avgRow.avg_r, order.restaurant_id);
      }
    }

    return getFullOrder(db, orderId);
  });
}

/**
 * Refresh a restaurant's displayed rating from its reviews.
 */
export async function refreshRestaurantRating(db, restaurantId) {
  const row = await db.prepare('SELECT CAST(AVG(rating) AS REAL) AS avg_r, CAST(COUNT(*) AS INTEGER) AS n FROM reviews WHERE restaurant_id = ?').get(restaurantId);
  if (row && row.n > 0) {
    await db.prepare('UPDATE restaurants SET rating = CAST(ROUND(CAST(? AS NUMERIC), 1) AS REAL) WHERE id = ?').run(row.avg_r, restaurantId);
  }
}

/**
 * Customer review for a delivered order (one review per order).
 */
export async function submitReview(db, user, orderId, { rating, comment = '' } = {}) {
  return runInTransaction(db, async () => {
    const order = await db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) throw new DomainError('Order not found.', 404, 'ORDER_NOT_FOUND');
    if (order.customer_id !== user.id) {
      throw new DomainError('You can only review your own orders.', 403, 'FORBIDDEN');
    }
    if (order.status !== 'DELIVERED') {
      throw new DomainError('You can write a review after the order has been delivered.', 409, 'REVIEW_NOT_ALLOWED');
    }
    if (await db.prepare('SELECT 1 FROM reviews WHERE order_id = ?').get(orderId)) {
      throw new DomainError('You have already reviewed this order.', 409, 'ALREADY_REVIEWED');
    }
    const stars = Math.round(Number(rating));
    if (!Number.isFinite(stars) || stars < 1 || stars > 5) {
      throw new DomainError('Please choose a rating from 1 to 5 stars.', 400, 'INVALID_RATING');
    }
    const text = String(comment || '').trim().slice(0, 400);
    await db.prepare(`
      INSERT INTO reviews (restaurant_id, customer_id, order_id, reviewer_name, rating, comment)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(order.restaurant_id, user.id, orderId, user.name, stars, text);
    await db.prepare('UPDATE orders SET rating_given = ?, review_text = ? WHERE id = ?').run(stars, text, orderId);
    await refreshRestaurantRating(db, order.restaurant_id);
    return getFullOrder(db, orderId);
  });
}
