import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/database.js';
import { seedDatabase } from '../src/db/seed.js';
import { createApp } from '../src/app.js';

async function startTestServer() {
  const db = await openDatabase(':memory:');
  await seedDatabase(db);
  const server = createApp(db);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    db,
    server,
    baseUrl,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    }
  };
}

async function jsonReq(baseUrl, path, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, headers: res.headers, data };
}

test('Security, Authentication & RBAC Enforcement', async () => {
  const ctx = await startTestServer();
  try {
    // 1. Security headers check on index
    const homeRes = await fetch(`${ctx.baseUrl}/`);
    assert.equal(homeRes.status, 200);
    assert.equal(homeRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(homeRes.headers.get('x-frame-options'), 'DENY');

    // 2. Unauthenticated request blocked
    const unauth = await jsonReq(ctx.baseUrl, '/api/orders');
    assert.equal(unauth.status, 401);

    // 3. Register new customer (and reject privilege escalation to admin)
    const reg = await jsonReq(ctx.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Test Student',
        email: 'student@test.edu',
        phone: '+91-9000011111',
        role: 'admin', // Attempted escalation must be downgraded to customer
        password: 'Password@123'
      }
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.data.user.role, 'customer');
    assert.equal(reg.data.user.password_hash, undefined);

    // 4. Customer blocked from Owner & Admin routes
    const forbidOwner = await jsonReq(ctx.baseUrl, '/api/owner/orders', { token: reg.data.token });
    assert.equal(forbidOwner.status, 403);
    const forbidAdmin = await jsonReq(ctx.baseUrl, '/api/admin/users', { token: reg.data.token });
    assert.equal(forbidAdmin.status, 403);

    // 5. Invalid password rejected
    const badLogin = await jsonReq(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'customer@tastebox.app', password: 'WrongPassword' }
    });
    assert.equal(badLogin.status, 401);
  } finally {
    await ctx.close();
  }
});

test('Taste Preference, Allergen Guard, Search & Wishlist', async () => {
  const ctx = await startTestServer();
  try {
    const login = await jsonReq(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'customer@tastebox.app', password: 'Customer@123' }
    });
    const token = login.data.token;

    // Seeded customer is allergic to Peanuts
    const menuAll = await jsonReq(ctx.baseUrl, '/api/menu', { token });
    assert.equal(menuAll.status, 200);
    const peanutDish = menuAll.data.items.find((i) => i.allergens.includes('Peanuts'));
    assert.ok(peanutDish, 'Expected seeded peanut dish');
    assert.equal(peanutDish.allergen_conflict, true);
    assert.deepEqual(peanutDish.conflicting_allergens, ['Peanuts']);

    // Safe-only filter hides peanut dishes
    const menuSafe = await jsonReq(ctx.baseUrl, '/api/menu?safe_only=true', { token });
    assert.equal(menuSafe.data.items.some((i) => i.allergens.includes('Peanuts')), false);

    // Toggle wishlist
    const wish = await jsonReq(ctx.baseUrl, '/api/wishlist/toggle', {
      method: 'POST',
      token,
      body: { itemId: peanutDish.id }
    });
    assert.equal(wish.status, 200);
    assert.equal(wish.data.wishlisted, true);
  } finally {
    await ctx.close();
  }
});

test('End-to-End Transactional Order, Coupons, Payment Verification, Idempotency & Receive Food', async () => {
  const ctx = await startTestServer();
  try {
    const custLogin = await jsonReq(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'customer@tastebox.app', password: 'Customer@123' }
    });
    const custToken = custLogin.data.token;

    const ownerLogin = await jsonReq(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'owner@tastebox.app', password: 'Owner@123' }
    });
    const ownerToken = ownerLogin.data.token;

    // Pick Paneer Tikka Bowl ($10.50) from Spice & Ember Kitchen
    const menu = await jsonReq(ctx.baseUrl, '/api/menu?q=Paneer', { token: custToken });
    const item = menu.data.items[0];
    const initialStock = item.stock_qty;

    // Clear cart & add 2 units ($21.00)
    await jsonReq(ctx.baseUrl, '/api/cart', { method: 'DELETE', token: custToken });
    const addCart = await jsonReq(ctx.baseUrl, '/api/cart', {
      method: 'POST',
      token: custToken,
      body: { itemId: item.id, quantity: 2 }
    });
    assert.equal(addCart.status, 200);

    // A configured restaurant minimum must not prevent checkout.
    await ctx.db.prepare('UPDATE restaurants SET min_order = ? WHERE id = ?').run(1000, item.restaurant_id);

    // Expired coupon must be rejected
    const expiredCoupon = await jsonReq(ctx.baseUrl, '/api/coupons/validate', {
      method: 'POST',
      body: { code: 'EXPIRED10', subtotal: 21, delivery_fee: 1.5 }
    });
    assert.equal(expiredCoupon.status, 400);
    assert.equal(expiredCoupon.data.valid, false);

    // Declined payment (fail@upi) must fail cleanly without creating an order or emptying cart
    const declinedPay = await jsonReq(ctx.baseUrl, '/api/orders', {
      method: 'POST',
      token: custToken,
      body: {
        deliveryMode: 'CURRENT_GPS',
        customAddress: { street: 'GPS Pin 12.97, 77.59', city: 'Bengaluru', latitude: 12.97, longitude: 77.59 },
        paymentMethod: 'ONLINE_UPI',
        paymentDetails: { upi_id: 'fail@upi' },
        couponCode: 'WELCOME50',
        idempotencyKey: 'idem-fail-1'
      }
    });
    assert.equal(declinedPay.status, 402);

    // Valid order with WELCOME50 & idempotency key
    const idemKey = 'idem-success-100';
    const orderRes = await jsonReq(ctx.baseUrl, '/api/orders', {
      method: 'POST',
      token: custToken,
      body: {
        deliveryMode: 'CURRENT_GPS',
        customAddress: { street: 'GPS Pin 12.97, 77.59', city: 'Bengaluru', latitude: 12.97, longitude: 77.59 },
        paymentMethod: 'ONLINE_UPI',
        paymentDetails: { upi_id: 'aarav@okaxis' },
        couponCode: 'WELCOME50',
        customerNotes: 'No peanut oil',
        idempotencyKey: idemKey
      }
    });
    assert.equal(orderRes.status, 201);
    const order = orderRes.data.order;
    assert.equal(order.status, 'PLACED');
    assert.equal(order.subtotal, 21);
    assert.equal(order.discount_amount, 8); // 50% of 21 capped at $8
    assert.equal(order.payment.status, 'VERIFIED');
    assert.match(order.allergen_alert, /Peanuts/);

    // Duplicate retry with same idempotency key must return existing order, not charge twice
    const dupRes = await jsonReq(ctx.baseUrl, '/api/orders', {
      method: 'POST',
      token: custToken,
      body: { paymentMethod: 'ONLINE_UPI', paymentDetails: { upi_id: 'aarav@okaxis' }, idempotencyKey: idemKey }
    });
    assert.equal(dupRes.status, 200);
    assert.equal(dupRes.data.deduplicated, true);
    assert.equal(dupRes.data.order.id, order.id);

    // Verify stock deducted accurately
    const menuAfter = await jsonReq(ctx.baseUrl, '/api/menu?q=Paneer', { token: custToken });
    assert.equal(menuAfter.data.items[0].stock_qty, initialStock - 2);

    // Owner accepts order and moves it to OUT_FOR_DELIVERY
    const acc = await jsonReq(ctx.baseUrl, `/api/owner/orders/${order.id}/decision`, {
      method: 'POST',
      token: ownerToken,
      body: { decision: 'accept' }
    });
    assert.equal(acc.status, 200);
    assert.equal(acc.data.order.status, 'CONFIRMED');

    const prep = await jsonReq(ctx.baseUrl, `/api/owner/orders/${order.id}/status`, {
      method: 'POST',
      token: ownerToken,
      body: { status: 'PREPARING' }
    });
    assert.equal(prep.data.order.status, 'PREPARING');

    // Customer cannot cancel once PREPARING started
    const lateCancel = await jsonReq(ctx.baseUrl, `/api/orders/${order.id}/cancel`, {
      method: 'POST',
      token: custToken,
      body: { reason: 'Too late' }
    });
    assert.equal(lateCancel.status, 409);

    const out = await jsonReq(ctx.baseUrl, `/api/owner/orders/${order.id}/status`, {
      method: 'POST',
      token: ownerToken,
      body: { status: 'OUT_FOR_DELIVERY' }
    });
    assert.equal(out.data.order.status, 'OUT_FOR_DELIVERY');

    // Customer confirms food received with 5-star rating
    const recv = await jsonReq(ctx.baseUrl, `/api/orders/${order.id}/receive`, {
      method: 'POST',
      token: custToken,
      body: { rating: 5, review_text: 'Super fast and transparent!' }
    });
    assert.equal(recv.status, 200);
    assert.equal(recv.data.order.status, 'DELIVERED');
    assert.equal(recv.data.order.customer_confirmed_receipt, 1);
    assert.equal(recv.data.order.rating_given, 5);
  } finally {
    await ctx.close();
  }
});

test('Order Cancellation, Stock Restoration, Refund & Owner Rejection', async () => {
  const ctx = await startTestServer();
  try {
    const cust = await jsonReq(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'customer@tastebox.app', password: 'Customer@123' }
    });
    const owner = await jsonReq(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'owner@tastebox.app', password: 'Owner@123' }
    });

    const menu = await jsonReq(ctx.baseUrl, '/api/menu?q=Harissa', { token: cust.data.token });
    const item = menu.data.items[0];
    const startStock = item.stock_qty;

    await jsonReq(ctx.baseUrl, '/api/cart', {
      method: 'POST',
      token: cust.data.token,
      body: { itemId: item.id, quantity: 3 }
    });

    const ordRes = await jsonReq(ctx.baseUrl, '/api/orders', {
      method: 'POST',
      token: cust.data.token,
      body: {
        paymentMethod: 'ONLINE_CARD',
        paymentDetails: { card_number: '4111111111111111', card_name: 'Test Student', card_expiry: '12/30', card_cvv: '123' }
      }
    });
    assert.equal(ordRes.status, 201);
    const orderId = ordRes.data.order.id;

    // Customer cancels while PLACED -> Refunded & stock restored
    const cancelRes = await jsonReq(ctx.baseUrl, `/api/orders/${orderId}/cancel`, {
      method: 'POST',
      token: cust.data.token,
      body: { reason: 'Ordered wrong item' }
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.order.status, 'CANCELLED');
    assert.equal(cancelRes.data.order.payment.status, 'REFUNDED');

    const menuAfter = await jsonReq(ctx.baseUrl, '/api/menu?q=Harissa', { token: cust.data.token });
    assert.equal(menuAfter.data.items[0].stock_qty, startStock);

    // Second order with COD rejected by owner
    await jsonReq(ctx.baseUrl, '/api/cart', {
      method: 'POST',
      token: cust.data.token,
      body: { itemId: item.id, quantity: 1 }
    });
    const ord2 = await jsonReq(ctx.baseUrl, '/api/orders', {
      method: 'POST',
      token: cust.data.token,
      body: { paymentMethod: 'COD' }
    });
    const rej = await jsonReq(ctx.baseUrl, `/api/owner/orders/${ord2.data.order.id}/decision`, {
      method: 'POST',
      token: owner.data.token,
      body: { decision: 'reject', reason: 'Kitchen closing early' }
    });
    assert.equal(rej.status, 200);
    assert.equal(rej.data.order.status, 'REJECTED');
  } finally {
    await ctx.close();
  }
});

test('Owner Onboarding, Admin Restaurant Approval, User Suspension & Performance Burst', async () => {
  const ctx = await startTestServer();
  try {
    const owner = await jsonReq(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'owner@tastebox.app', password: 'Owner@123' }
    });
    const admin = await jsonReq(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'admin@tastebox.app', password: 'Admin@123' }
    });
    const cust = await jsonReq(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'customer@tastebox.app', password: 'Customer@123' }
    });

    // Owner creates new restaurant -> pending
    const createRest = await jsonReq(ctx.baseUrl, '/api/owner/restaurants', {
      method: 'POST',
      token: owner.data.token,
      body: {
        name: 'Coastal Curry House',
        cuisine: 'Coastal Indian',
        address: '88 Marina Rd',
        city: 'Bengaluru'
      }
    });
    assert.equal(createRest.status, 201);
    assert.equal(createRest.data.restaurant.approval_status, 'pending');

    // Pending restaurant hidden from public list
    const pubBefore = await jsonReq(ctx.baseUrl, '/api/restaurants');
    assert.equal(pubBefore.data.restaurants.some((r) => r.name === 'Coastal Curry House'), false);

    // Admin approves restaurant -> now visible publicly
    const approve = await jsonReq(ctx.baseUrl, `/api/admin/restaurants/${createRest.data.restaurant.id}/approval`, {
      method: 'PATCH',
      token: admin.data.token,
      body: { approval_status: 'approved' }
    });
    assert.equal(approve.status, 200);
    const pubAfter = await jsonReq(ctx.baseUrl, '/api/restaurants');
    assert.equal(pubAfter.data.restaurants.some((r) => r.name === 'Coastal Curry House'), true);

    // Admin suspends customer -> customer's active token immediately blocked
    const susp = await jsonReq(ctx.baseUrl, `/api/admin/users/${cust.data.user.id}`, {
      method: 'PATCH',
      token: admin.data.token,
      body: { status: 'suspended' }
    });
    assert.equal(susp.status, 200);
    const blockedCall = await jsonReq(ctx.baseUrl, '/api/orders', { token: cust.data.token });
    assert.equal(blockedCall.status, 403);

    // Admin cannot suspend self
    const selfSusp = await jsonReq(ctx.baseUrl, `/api/admin/users/${admin.data.user.id}`, {
      method: 'PATCH',
      token: admin.data.token,
      body: { status: 'suspended' }
    });
    assert.equal(selfSusp.status, 400);

    // Performance burst test: 25 concurrent catalog reads under 1000ms total
    const start = performance.now();
    const burst = await Promise.all(Array.from({ length: 25 }, () => jsonReq(ctx.baseUrl, '/api/menu')));
    const elapsed = performance.now() - start;
    assert.ok(burst.every((r) => r.status === 200));
    assert.ok(elapsed < 1000, `Expected 25 concurrent requests < 1000ms, got ${elapsed.toFixed(1)}ms`);

    const health = await jsonReq(ctx.baseUrl, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.database, 'connected');
  } finally {
    await ctx.close();
  }
});

test('Registration saves the delivery address as the default address', async () => {
  const ctx = await startTestServer();
  try {
    const reg = await jsonReq(ctx.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Address Tester',
        email: 'address@test.edu',
        phone: '+91-9000022222',
        address: '12 MG Road, Bengaluru',
        role: 'customer',
        password: 'Password@123'
      }
    });
    assert.equal(reg.status, 201);

    const list = await jsonReq(ctx.baseUrl, '/api/addresses', { token: reg.data.token });
    assert.equal(list.status, 200);
    assert.equal(list.data.addresses.length, 1);
    assert.equal(list.data.addresses[0].street, '12 MG Road, Bengaluru');
    assert.equal(list.data.addresses[0].city, 'Bengaluru');
    assert.equal(list.data.addresses[0].is_default, 1);
  } finally {
    await ctx.close();
  }
});

test('Payment offers, card checks, reviews and owner replies', async () => {
  const ctx = await startTestServer();
  try {
    const login = async (email, password) =>
      (await jsonReq(ctx.baseUrl, '/api/auth/login', { method: 'POST', body: { email, password } })).data.token;
    const custToken = await login('customer@tastebox.app', 'Customer@123');
    const ownerToken = await login('owner@tastebox.app', 'Owner@123');

    // More restaurants and dishes are available
    const rests = await jsonReq(ctx.baseUrl, '/api/restaurants');
    assert.ok(rests.data.restaurants.length >= 7);
    assert.ok(rests.data.restaurants.every((r) => typeof r.review_count === 'number'));
    const menu = await jsonReq(ctx.baseUrl, '/api/menu', { token: custToken });
    assert.ok(menu.data.items.length >= 50);

    // Offers list shows which payment method each offer needs
    const offers = await jsonReq(ctx.baseUrl, '/api/coupons');
    assert.equal(offers.data.coupons.find((c) => c.code === 'UPI10').payment_method, 'ONLINE_UPI');

    // UPI-only offer is rejected on a card payment, accepted on UPI
    const dish = menu.data.items.find((i) => i.price >= 10 && i.is_open && i.stock_qty > 3);
    await jsonReq(ctx.baseUrl, '/api/cart', { method: 'POST', token: custToken, body: { itemId: dish.id, quantity: 1, replaceCart: true } });
    const cardTry = await jsonReq(ctx.baseUrl, '/api/cart?coupon=UPI10&pay=ONLINE_CARD', { token: custToken });
    assert.match(cardTry.data.totals.coupon_error, /UPI/);
    const upiTry = await jsonReq(ctx.baseUrl, '/api/cart?coupon=UPI10&pay=ONLINE_UPI', { token: custToken });
    assert.equal(upiTry.data.totals.applied_coupon, 'UPI10');

    // Card details are checked (bad number, expired card)
    const badCard = await jsonReq(ctx.baseUrl, '/api/payments/verify', {
      method: 'POST', token: custToken,
      body: { method: 'ONLINE_CARD', amount: 10, paymentDetails: { card_number: '4111111111114242', card_name: 'A B', card_expiry: '12/30', card_cvv: '123' } }
    });
    assert.equal(badCard.status, 400);
    const expired = await jsonReq(ctx.baseUrl, '/api/payments/verify', {
      method: 'POST', token: custToken,
      body: { method: 'ONLINE_CARD', amount: 10, paymentDetails: { card_number: '4111111111111111', card_name: 'A B', card_expiry: '01/20', card_cvv: '123' } }
    });
    assert.equal(expired.status, 400);

    // Place, then owner delivers it, then the customer reviews once
    const placed = await jsonReq(ctx.baseUrl, '/api/orders', {
      method: 'POST', token: custToken,
      body: { paymentMethod: 'ONLINE_UPI', paymentDetails: { upi_id: 'aarav@okaxis' }, couponCode: 'UPI10' }
    });
    assert.equal(placed.status, 201);
    const orderId = placed.data.order.id;
    const early = await jsonReq(ctx.baseUrl, `/api/orders/${orderId}/review`, { method: 'POST', token: custToken, body: { rating: 5 } });
    assert.equal(early.status, 409);

    const owner = (id, path, body) => jsonReq(ctx.baseUrl, `/api/owner/orders/${id}/${path}`, { method: 'POST', token: ownerToken, body });
    await owner(orderId, 'decision', { decision: 'accept' });
    await owner(orderId, 'status', { status: 'PREPARING' });
    await owner(orderId, 'status', { status: 'OUT_FOR_DELIVERY' });
    await owner(orderId, 'status', { status: 'DELIVERED' });

    const review = await jsonReq(ctx.baseUrl, `/api/orders/${orderId}/review`, { method: 'POST', token: custToken, body: { rating: 4, comment: 'Tasty and on time' } });
    assert.equal(review.status, 201);
    const again = await jsonReq(ctx.baseUrl, `/api/orders/${orderId}/review`, { method: 'POST', token: custToken, body: { rating: 5 } });
    assert.equal(again.status, 409);

    const list = await jsonReq(ctx.baseUrl, `/api/restaurants/${placed.data.order.restaurant_id}/reviews`);
    assert.ok(list.data.reviews.some((r) => r.comment === 'Tasty and on time'));

    const ownerReviews = await jsonReq(ctx.baseUrl, '/api/owner/reviews', { token: ownerToken });
    const mine = ownerReviews.data.reviews.find((r) => r.comment === 'Tasty and on time');
    const reply = await jsonReq(ctx.baseUrl, `/api/owner/reviews/${mine.id}/reply`, { method: 'POST', token: ownerToken, body: { reply: 'Thank you!' } });
    assert.equal(reply.status, 200);
  } finally {
    await ctx.close();
  }
});

test('Restaurant can add a dish with a category and photo link', async () => {
  const ctx = await startTestServer();
  try {
    const login = await jsonReq(ctx.baseUrl, '/api/auth/login', { method: 'POST', body: { email: 'owner@tastebox.app', password: 'Owner@123' } });
    const token = login.data.token;
    const mine = await jsonReq(ctx.baseUrl, '/api/owner/restaurants', { token });
    const restId = mine.data.restaurants[0].id;
    const add = await jsonReq(ctx.baseUrl, `/api/owner/restaurants/${restId}/items`, {
      method: 'POST', token,
      body: { name: 'Test Special', price: 7.5, category: 'Specials', image_url: 'https://example.com/dish.jpg', allergens: [], dietary_tags: ['Veg'] }
    });
    assert.equal(add.status, 201);
    assert.equal(add.data.item.category, 'Specials');
    assert.equal(add.data.item.image_url, 'https://example.com/dish.jpg');
    const bad = await jsonReq(ctx.baseUrl, `/api/owner/restaurants/${restId}/items`, {
      method: 'POST', token, body: { name: 'Bad Link', price: 5, image_url: 'javascript:alert(1)' }
    });
    assert.equal(bad.data.item.image_url, '');
  } finally {
    await ctx.close();
  }
});


test('Production safety: secret rules and cookie flags', async () => {
  const { secretProblems } = await import('../src/config.js');
  assert.ok(secretProblems('').length > 0, 'empty secret rejected');
  assert.ok(secretProblems('short').length > 0, 'short secret rejected');
  assert.ok(secretProblems('tastebox-dev-hmac-secret-change-in-prod-2026').length > 0, 'old default rejected');
  assert.equal(secretProblems('Zk3v9Qm2Lx8Rt5Yb7Nc1Pd4Wg6Hj0Sa2Fe8Uq3').length, 0, 'strong secret accepted');

  const ctx = await startTestServer();
  try {
    const res = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'customer@tastebox.app', password: 'Customer@123' })
    });
    const cookie = res.headers.get('set-cookie') || '';
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=(Lax|Strict)/);
    assert.match(cookie, /Path=\//);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.match(res.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
  } finally {
    await ctx.close();
  }
});
