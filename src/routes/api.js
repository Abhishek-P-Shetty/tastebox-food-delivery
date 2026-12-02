import { safeJsonParse } from '../db/database.js';
import { TRUST_PROXY } from '../config.js';
import {
  clearSessionCookie,
  hashPassword,
  isValidEmail,
  makeSessionCookie,
  parseCookies,
  RateLimiter,
  sanitizeText,
  SESSION_COOKIE,
  signToken,
  verifyPassword,
  verifyToken
} from '../utils/security.js';
import { calculateOrderTotals, evaluateTasteMatch, validateCoupon } from '../services/pricingService.js';
import {
  advanceOrderStatus,
  cancelOrder,
  confirmReceiveFood,
  DomainError,
  getFullOrder,
  ownerOrderDecision,
  placeOrder,
  submitReview,
  verifyPaymentPayload
} from '../services/orderService.js';

const authLimiter = new RateLimiter(60_000, 30);

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

async function logAudit(db, userId, action, resource, details, ip = '') {
  try {
    await db.prepare(`
      INSERT INTO audit_logs (user_id, action, resource, details, ip_address)
      VALUES (?, ?, ?, ?, ?)
    `).run(userId ?? null, action, resource, String(details || '').slice(0, 400), ip);
  } catch {
    // Non-fatal audit failure should not break request
  }
}

function readJsonBody(req, maxBytes = 1024 * 256) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new DomainError('Request payload too large.', 413, 'PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new DomainError('Invalid JSON request body.', 400, 'INVALID_JSON'));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

async function getAuthenticatedUser(db, req) {
  const cookies = parseCookies(req.headers.cookie || '');
  let token = cookies[SESSION_COOKIE];
  if (!token && req.headers.authorization?.startsWith('Bearer ')) {
    token = req.headers.authorization.slice(7).trim();
  }
  const decoded = verifyToken(token);
  if (!decoded?.id) return null;

  const user = await db.prepare('SELECT id, name, email, phone, role, status, created_at FROM users WHERE id = ?').get(decoded.id);
  if (!user) return null;
  return user;
}

async function requireUser(db, req, roles = null) {
  const user = await getAuthenticatedUser(db, req);
  if (!user) {
    throw new DomainError('Authentication required. Please sign in.', 401, 'UNAUTHORIZED');
  }
  if (user.status !== 'active') {
    throw new DomainError('Your account has been suspended by an administrator.', 403, 'ACCOUNT_SUSPENDED');
  }
  if (roles && !roles.includes(user.role)) {
    throw new DomainError(`Access denied. Required role: ${roles.join(' or ')}.`, 403, 'FORBIDDEN');
  }
  return user;
}

function hydrateMenuItem(row, prefs) {
  const parsed = {
    ...row,
    dietary_tags: safeJsonParse(row.dietary_tags, []),
    allergens: safeJsonParse(row.allergens, []),
    is_available: Boolean(row.is_available)
  };
  return {
    ...parsed,
    ...evaluateTasteMatch(parsed, prefs)
  };
}

function cleanImageUrl(value) {
  const url = sanitizeText(value || '', 400);
  return /^https:\/\/[^\s"'<>]+$/i.test(url) ? url : '';
}

export async function handleApiRequest(req, res, db, metrics) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  const method = req.method.toUpperCase();
  // X-Forwarded-For is only trusted when TRUST_PROXY=true (otherwise clients could spoof it to dodge rate limits).
  const forwarded = TRUST_PROXY ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
  const clientIp = forwarded || req.socket?.remoteAddress || '127.0.0.1';

  try {
    // 1. Health & Live Metrics
    if (method === 'GET' && pathname === '/api/health') {
      const dbCheck = await db.prepare('SELECT 1 AS ok').get();
      const avgLatencyMs = metrics.totalRequests > 0
        ? Number((metrics.totalDurationMs / metrics.totalRequests).toFixed(2))
        : 0;
      return sendJson(res, 200, {
        ok: true,
        status: 'healthy',
        database: dbCheck?.ok === 1 ? 'connected' : 'error',
        uptimeSeconds: Math.floor(process.uptime()),
        metrics: {
          totalRequests: metrics.totalRequests,
          errorResponses: metrics.errorCount,
          avgLatencyMs
        }
      });
    }

    // 2. Authentication: Register / Login / Logout / Me
    if (method === 'POST' && pathname === '/api/auth/register') {
      const rate = authLimiter.check(`reg:${clientIp}`);
      if (!rate.allowed) throw new DomainError('Too many registration attempts. Please wait a minute.', 429, 'RATE_LIMITED');

      const body = await readJsonBody(req);
      const name = sanitizeText(body.name, 80);
      const email = sanitizeText(body.email, 120).toLowerCase();
      const phone = sanitizeText(body.phone, 30);
      const password = String(body.password || '');
      const address = sanitizeText(body.address, 200);
      const role = body.role === 'owner' ? 'owner' : 'customer'; // Admin cannot be self-registered publicly

      if (name.length < 2) throw new DomainError('Full name must be at least 2 characters.', 400, 'INVALID_NAME');
      if (!isValidEmail(email)) throw new DomainError('Please enter a valid email address.', 400, 'INVALID_EMAIL');
      if (password.length < 6) throw new DomainError('Password must be at least 6 characters.', 400, 'WEAK_PASSWORD');

      const existing = await db.prepare('SELECT id FROM users WHERE email = ?').get(email);
      if (existing) throw new DomainError('An account with this email already exists.', 409, 'EMAIL_EXISTS');

      const info = await db.prepare(`
        INSERT INTO users (name, email, phone, password_hash, role, status)
        VALUES (?, ?, ?, ?, ?, 'active')
      `).run(name, email, phone, hashPassword(password), role);

      const userId = Number(info.lastInsertRowid);
      if (role === 'customer') {
        await db.prepare('INSERT INTO taste_preferences (user_id) VALUES (?)').run(userId);
        if (address.length >= 3) {
          // Customer.Address from the class diagram: saved as the default delivery address.
          // The last comma-separated part is used as the city (e.g. "12 MG Road, Bengaluru").
          const parts = address.split(',').map((part) => part.trim()).filter(Boolean);
          const city = parts.length > 1 ? parts[parts.length - 1] : 'Not specified';
          await db.prepare(`
            INSERT INTO addresses (user_id, label, street, city, is_default)
            VALUES (?, 'Home', ?, ?, 1)
          `).run(userId, address, city);
        }
      }

      const user = await db.prepare('SELECT id, name, email, phone, role, status, created_at FROM users WHERE id = ?').get(userId);
      const token = signToken({ id: user.id, role: user.role });
      await logAudit(db, user.id, 'USER_REGISTER', `user:${user.id}`, `Registered as ${role}`, clientIp);

      return sendJson(res, 201, { ok: true, user, token }, { 'Set-Cookie': makeSessionCookie(token) });
    }

    if (method === 'POST' && pathname === '/api/auth/login') {
      const rate = authLimiter.check(`login:${clientIp}`);
      if (!rate.allowed) throw new DomainError('Too many login attempts. Please try again shortly.', 429, 'RATE_LIMITED');

      const body = await readJsonBody(req);
      const email = sanitizeText(body.email, 120).toLowerCase();
      const password = String(body.password || '');

      if (!email || !password) throw new DomainError('Email and password are required.', 400, 'MISSING_CREDENTIALS');

      const user = await db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      if (!user || !verifyPassword(password, user.password_hash)) {
        await logAudit(db, null, 'LOGIN_FAILED', `email:${email}`, 'Invalid credentials', clientIp);
        throw new DomainError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
      }
      if (user.status !== 'active') {
        throw new DomainError('This account is suspended. Contact TasteBox Admin.', 403, 'ACCOUNT_SUSPENDED');
      }

      const token = signToken({ id: user.id, role: user.role });
      const safeUser = {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        status: user.status,
        created_at: user.created_at
      };
      await logAudit(db, user.id, 'USER_LOGIN', `user:${user.id}`, `Logged in as ${user.role}`, clientIp);

      return sendJson(res, 200, { ok: true, user: safeUser, token }, { 'Set-Cookie': makeSessionCookie(token) });
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie() });
    }

    if (method === 'GET' && pathname === '/api/auth/me') {
      const user = await getAuthenticatedUser(db, req);
      if (!user) return sendJson(res, 200, { ok: true, user: null });
      const prefs = await db.prepare('SELECT * FROM taste_preferences WHERE user_id = ?').get(user.id);
      return sendJson(res, 200, {
        ok: true,
        user,
        preferences: prefs
          ? {
              ...prefs,
              dietary_tags: safeJsonParse(prefs.dietary_tags, []),
              allergens: safeJsonParse(prefs.allergens, []),
              favorite_cuisines: safeJsonParse(prefs.favorite_cuisines, [])
            }
          : null
      });
    }

    // 3. Customer Taste & Allergen Preferences
    if (method === 'GET' && pathname === '/api/preferences') {
      const user = await requireUser(db, req);
      const prefs = await db.prepare('SELECT * FROM taste_preferences WHERE user_id = ?').get(user.id);
      return sendJson(res, 200, {
        ok: true,
        preferences: prefs
          ? {
              ...prefs,
              dietary_tags: safeJsonParse(prefs.dietary_tags, []),
              allergens: safeJsonParse(prefs.allergens, []),
              favorite_cuisines: safeJsonParse(prefs.favorite_cuisines, [])
            }
          : {
              user_id: user.id,
              spice_level: 'medium',
              dietary_tags: [],
              allergens: [],
              favorite_cuisines: [],
              max_budget: 50
            }
      });
    }

    if (method === 'PUT' && pathname === '/api/preferences') {
      const user = await requireUser(db, req);
      const body = await readJsonBody(req);
      const allowedSpice = ['mild', 'medium', 'spicy', 'extra_hot'];
      const spice = allowedSpice.includes(body.spice_level) ? body.spice_level : 'medium';
      const dietary = Array.isArray(body.dietary_tags) ? body.dietary_tags.map((s) => sanitizeText(s, 30)).filter(Boolean) : [];
      const allergens = Array.isArray(body.allergens) ? body.allergens.map((s) => sanitizeText(s, 30)).filter(Boolean) : [];
      const cuisines = Array.isArray(body.favorite_cuisines) ? body.favorite_cuisines.map((s) => sanitizeText(s, 40)).filter(Boolean) : [];
      const maxBudget = Math.max(5, Math.min(500, Number(body.max_budget || 30)));

      await db.prepare(`
        INSERT INTO taste_preferences (user_id, spice_level, dietary_tags, allergens, favorite_cuisines, max_budget, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(user_id) DO UPDATE SET
          spice_level = excluded.spice_level,
          dietary_tags = excluded.dietary_tags,
          allergens = excluded.allergens,
          favorite_cuisines = excluded.favorite_cuisines,
          max_budget = excluded.max_budget,
          updated_at = datetime('now')
      `).run(user.id, spice, JSON.stringify(dietary), JSON.stringify(allergens), JSON.stringify(cuisines), maxBudget);

      return sendJson(res, 200, {
        ok: true,
        preferences: {
          user_id: user.id,
          spice_level: spice,
          dietary_tags: dietary,
          allergens,
          favorite_cuisines: cuisines,
          max_budget: maxBudget
        }
      });
    }

    // 4. Browse & Search Restaurants / Food
    if (method === 'GET' && pathname === '/api/restaurants') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      const cuisine = (url.searchParams.get('cuisine') || '').trim().toLowerCase();
      const rows = await db.prepare(`
        SELECT r.*, CAST((SELECT COUNT(*) FROM menu_items m WHERE m.restaurant_id = r.id AND m.is_available = 1) AS INTEGER) AS available_items,
               CAST((SELECT COUNT(*) FROM reviews v WHERE v.restaurant_id = r.id) AS INTEGER) AS review_count
        FROM restaurants r
        WHERE r.approval_status = 'approved'
        ORDER BY r.is_open DESC, r.rating DESC
      `).all();

      const filtered = rows.filter((r) => {
        if (cuisine && cuisine !== 'all' && r.cuisine.toLowerCase() !== cuisine) return false;
        if (q && !`${r.name} ${r.cuisine} ${r.description} ${r.city}`.toLowerCase().includes(q)) return false;
        return true;
      });

      return sendJson(res, 200, { ok: true, restaurants: filtered });
    }

    const restReviewsMatch = pathname.match(/^\/api\/restaurants\/(\d+)\/reviews$/);
    if (method === 'GET' && restReviewsMatch) {
      const restId = Number(restReviewsMatch[1]);
      const restaurant = await db.prepare("SELECT id, name, rating FROM restaurants WHERE id = ? AND approval_status = 'approved'").get(restId);
      if (!restaurant) throw new DomainError('Restaurant not found.', 404, 'RESTAURANT_NOT_FOUND');
      const reviews = await db.prepare(`
        SELECT id, reviewer_name, rating, comment, owner_reply, replied_at, created_at
        FROM reviews WHERE restaurant_id = ? ORDER BY id DESC LIMIT 50
      `).all(restId);
      const dist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
      for (const r of await db.prepare('SELECT rating, CAST(COUNT(*) AS INTEGER) AS n FROM reviews WHERE restaurant_id = ? GROUP BY rating').all(restId)) {
        dist[r.rating] = r.n;
      }
      const total = Object.values(dist).reduce((a, b) => a + b, 0);
      return sendJson(res, 200, { ok: true, restaurant, reviews, distribution: dist, total });
    }

    const restDetailMatch = pathname.match(/^\/api\/restaurants\/(\d+)$/);
    if (method === 'GET' && restDetailMatch) {
      const restId = Number(restDetailMatch[1]);
      const restaurant = await db.prepare('SELECT * FROM restaurants WHERE id = ?').get(restId);
      if (!restaurant) throw new DomainError('Restaurant not found.', 404, 'RESTAURANT_NOT_FOUND');

      const user = await getAuthenticatedUser(db, req);
      const prefs = user ? await db.prepare('SELECT * FROM taste_preferences WHERE user_id = ?').get(user.id) : null;
      const items = (await db.prepare('SELECT * FROM menu_items WHERE restaurant_id = ? ORDER BY category, name').all(restId))
        .map((it) => hydrateMenuItem(it, prefs));

      return sendJson(res, 200, { ok: true, restaurant, items });
    }

    if (method === 'GET' && pathname === '/api/menu') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      const cuisine = (url.searchParams.get('cuisine') || '').trim().toLowerCase();
      const spice = (url.searchParams.get('spice_level') || '').trim().toLowerCase();
      const dietary = (url.searchParams.get('dietary') || '').trim().toLowerCase();
      const safeOnly = url.searchParams.get('safe_only') === 'true';
      const maxPrice = url.searchParams.get('max_price') ? Number(url.searchParams.get('max_price')) : null;
      const sort = url.searchParams.get('sort') || 'match';

      const user = await getAuthenticatedUser(db, req);
      const prefs = user ? await db.prepare('SELECT * FROM taste_preferences WHERE user_id = ?').get(user.id) : null;

      const rawItems = await db.prepare(`
        SELECT m.*, r.name AS restaurant_name, r.cuisine AS restaurant_cuisine, r.prep_time_mins,
               r.delivery_fee, r.rating AS restaurant_rating, r.hygiene_score, r.is_open, r.menu_parity_verified
        FROM menu_items m
        JOIN restaurants r ON r.id = m.restaurant_id
        WHERE r.approval_status = 'approved'
      `).all();

      let items = rawItems.map((it) => hydrateMenuItem(it, prefs));

      items = items.filter((it) => {
        if (q && !`${it.name} ${it.description} ${it.restaurant_name} ${it.restaurant_cuisine} ${it.category}`.toLowerCase().includes(q)) return false;
        if (cuisine && cuisine !== 'all' && it.restaurant_cuisine.toLowerCase() !== cuisine) return false;
        if (spice && spice !== 'all' && it.spice_level.toLowerCase() !== spice) return false;
        if (dietary && dietary !== 'all' && !it.dietary_tags.some((t) => t.toLowerCase() === dietary)) return false;
        if (safeOnly && it.allergen_conflict) return false;
        if (maxPrice !== null && !Number.isNaN(maxPrice) && it.price > maxPrice) return false;
        return true;
      });

      if (sort === 'price_asc') items.sort((a, b) => a.price - b.price);
      else if (sort === 'price_desc') items.sort((a, b) => b.price - a.price);
      else if (sort === 'fast') items.sort((a, b) => a.prep_mins - b.prep_mins);
      else items.sort((a, b) => b.taste_match_score - a.taste_match_score);

      return sendJson(res, 200, { ok: true, items });
    }

    // 5. Wishlist
    if (method === 'GET' && pathname === '/api/wishlist') {
      const user = await requireUser(db, req);
      const prefs = await db.prepare('SELECT * FROM taste_preferences WHERE user_id = ?').get(user.id);
      const rows = await db.prepare(`
        SELECT m.*, r.name AS restaurant_name, r.cuisine AS restaurant_cuisine, r.delivery_fee, r.is_open
        FROM wishlist w
        JOIN menu_items m ON m.id = w.item_id
        JOIN restaurants r ON r.id = m.restaurant_id
        WHERE w.user_id = ?
        ORDER BY w.created_at DESC
      `).all(user.id);

      return sendJson(res, 200, { ok: true, items: rows.map((it) => hydrateMenuItem(it, prefs)) });
    }

    if (method === 'POST' && pathname === '/api/wishlist/toggle') {
      const user = await requireUser(db, req);
      const body = await readJsonBody(req);
      const itemId = Number(body.itemId);
      const item = await db.prepare('SELECT id FROM menu_items WHERE id = ?').get(itemId);
      if (!item) throw new DomainError('Menu item not found.', 404, 'ITEM_NOT_FOUND');

      const existing = await db.prepare('SELECT id FROM wishlist WHERE user_id = ? AND item_id = ?').get(user.id, itemId);
      if (existing) {
        await db.prepare('DELETE FROM wishlist WHERE id = ?').run(existing.id);
        return sendJson(res, 200, { ok: true, wishlisted: false, itemId });
      } else {
        await db.prepare('INSERT INTO wishlist (user_id, item_id) VALUES (?, ?)').run(user.id, itemId);
        return sendJson(res, 200, { ok: true, wishlisted: true, itemId });
      }
    }

    // 6. Cart Management
    if (method === 'GET' && pathname === '/api/cart') {
      const user = await requireUser(db, req);
      const rows = await db.prepare(`
        SELECT c.id AS cart_id, c.item_id, c.quantity, c.notes,
               m.name, m.price, m.image_emoji, m.image_url, m.category, m.allergens, m.is_available, m.stock_qty,
               r.id AS restaurant_id, r.name AS restaurant_name, r.delivery_fee, r.min_order
        FROM cart_items c
        JOIN menu_items m ON m.id = c.item_id
        JOIN restaurants r ON r.id = m.restaurant_id
        WHERE c.user_id = ?
        ORDER BY c.id ASC
      `).all(user.id);

      const couponCode = url.searchParams.get('coupon') || '';
      const payMethod = url.searchParams.get('pay') || null;
      const baseDelivery = rows.length ? rows[0].delivery_fee : 0;
      const totals = rows.length
        ? await calculateOrderTotals(db, rows, baseDelivery, couponCode, payMethod)
        : {
            subtotal: 0,
            delivery_fee: 0,
            base_delivery_fee: 0,
            tax_amount: 0,
            discount_amount: 0,
            hidden_fees: 0,
            total_amount: 0,
            platform_fee_transparent: 0,
            applied_coupon: null,
            coupon_error: null
          };

      return sendJson(res, 200, {
        ok: true,
        items: rows.map((r) => ({ ...r, allergens: safeJsonParse(r.allergens, []) })),
        totals
      });
    }

    if (method === 'POST' && pathname === '/api/cart') {
      const user = await requireUser(db, req);
      const body = await readJsonBody(req);
      const itemId = Number(body.itemId);
      const qty = Math.max(1, Math.min(20, Number(body.quantity || 1)));
      const notes = sanitizeText(body.notes || '', 200);
      const replaceCart = Boolean(body.replaceCart);

      const item = await db.prepare(`
        SELECT m.*, r.approval_status, r.is_open, r.name AS restaurant_name
        FROM menu_items m
        JOIN restaurants r ON r.id = m.restaurant_id
        WHERE m.id = ?
      `).get(itemId);

      if (!item) throw new DomainError('Menu item not found.', 404, 'ITEM_NOT_FOUND');
      if (item.approval_status !== 'approved' || !item.is_open) {
        throw new DomainError(`${item.restaurant_name} is currently closed.`, 409, 'RESTAURANT_CLOSED');
      }
      if (!item.is_available || item.stock_qty < qty) {
        throw new DomainError(`"${item.name}" does not have enough stock available.`, 409, 'OUT_OF_STOCK');
      }

      const existingRows = await db.prepare(`
        SELECT c.item_id, m.restaurant_id, r.name AS restaurant_name
        FROM cart_items c
        JOIN menu_items m ON m.id = c.item_id
        JOIN restaurants r ON r.id = m.restaurant_id
        WHERE c.user_id = ?
      `).all(user.id);

      if (existingRows.length > 0 && existingRows[0].restaurant_id !== item.restaurant_id) {
        if (!replaceCart) {
          throw new DomainError(
            `Your cart has items from "${existingRows[0].restaurant_name}". Clear or replace cart to order from "${item.restaurant_name}".`,
            409,
            'DIFFERENT_RESTAURANT'
          );
        }
        await db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
      }

      await db.prepare(`
        INSERT INTO cart_items (user_id, item_id, quantity, notes, updated_at)
        VALUES (?, ?, ?, ?, datetime('now'))
        ON CONFLICT(user_id, item_id) DO UPDATE SET
          quantity = CASE
            WHEN cart_items.quantity + excluded.quantity > 20 THEN 20
            ELSE cart_items.quantity + excluded.quantity
          END,
          notes = CASE WHEN excluded.notes != '' THEN excluded.notes ELSE cart_items.notes END,
          updated_at = datetime('now')
      `).run(user.id, itemId, qty, notes);

      return sendJson(res, 200, { ok: true, message: `Added "${item.name}" to cart.` });
    }

    const cartItemMatch = pathname.match(/^\/api\/cart\/(\d+)$/);
    if (method === 'PATCH' && cartItemMatch) {
      const user = await requireUser(db, req);
      const itemId = Number(cartItemMatch[1]);
      const body = await readJsonBody(req);
      const qty = Number(body.quantity);

      if (qty <= 0) {
        await db.prepare('DELETE FROM cart_items WHERE user_id = ? AND item_id = ?').run(user.id, itemId);
        return sendJson(res, 200, { ok: true, removed: true });
      }
      const item = await db.prepare('SELECT stock_qty FROM menu_items WHERE id = ?').get(itemId);
      if (!item || qty > item.stock_qty) {
        throw new DomainError('Requested quantity exceeds available stock.', 409, 'INSUFFICIENT_STOCK');
      }
      await db.prepare(`UPDATE cart_items SET quantity = ?, updated_at = datetime('now') WHERE user_id = ? AND item_id = ?`)
        .run(Math.min(20, qty), user.id, itemId);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'DELETE' && cartItemMatch) {
      const user = await requireUser(db, req);
      const itemId = Number(cartItemMatch[1]);
      await db.prepare('DELETE FROM cart_items WHERE user_id = ? AND item_id = ?').run(user.id, itemId);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'DELETE' && pathname === '/api/cart') {
      const user = await requireUser(db, req);
      await db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
      return sendJson(res, 200, { ok: true });
    }

    // 7. Delivery Addresses (Saved / Current GPS / Manual)
    if (method === 'GET' && pathname === '/api/addresses') {
      const user = await requireUser(db, req);
      const addresses = await db.prepare('SELECT * FROM addresses WHERE user_id = ? ORDER BY is_default DESC, id DESC').all(user.id);
      return sendJson(res, 200, { ok: true, addresses });
    }

    if (method === 'POST' && pathname === '/api/addresses') {
      const user = await requireUser(db, req);
      const body = await readJsonBody(req);
      const label = sanitizeText(body.label || 'Home', 30);
      const street = sanitizeText(body.street, 200);
      const city = sanitizeText(body.city, 80);
      const postal = sanitizeText(body.postal_code || '', 20);
      const landmark = sanitizeText(body.landmark || '', 120);
      const lat = body.latitude !== undefined && body.latitude !== null ? Number(body.latitude) : null;
      const lng = body.longitude !== undefined && body.longitude !== null ? Number(body.longitude) : null;
      const isDefault = Boolean(body.is_default);

      if (street.length < 4 || city.length < 2) {
        throw new DomainError('Street address and city are required.', 400, 'INVALID_ADDRESS');
      }

      if (isDefault) {
        await db.prepare('UPDATE addresses SET is_default = 0 WHERE user_id = ?').run(user.id);
      }

      const info = await db.prepare(`
        INSERT INTO addresses (user_id, label, street, city, postal_code, landmark, latitude, longitude, is_default)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(user.id, label, street, city, postal, landmark, lat, lng, isDefault ? 1 : 0);

      const address = await db.prepare('SELECT * FROM addresses WHERE id = ?').get(Number(info.lastInsertRowid));
      return sendJson(res, 201, { ok: true, address });
    }

    const addrDefaultMatch = pathname.match(/^\/api\/addresses\/(\d+)\/default$/);
    if (method === 'POST' && addrDefaultMatch) {
      const user = await requireUser(db, req);
      const id = Number(addrDefaultMatch[1]);
      const addr = await db.prepare('SELECT id FROM addresses WHERE id = ? AND user_id = ?').get(id, user.id);
      if (!addr) throw new DomainError('Address not found.', 404, 'ADDRESS_NOT_FOUND');
      await db.prepare('UPDATE addresses SET is_default = 0 WHERE user_id = ?').run(user.id);
      await db.prepare('UPDATE addresses SET is_default = 1 WHERE id = ?').run(id);
      return sendJson(res, 200, { ok: true });
    }

    const addrDelMatch = pathname.match(/^\/api\/addresses\/(\d+)$/);
    if (method === 'DELETE' && addrDelMatch) {
      const user = await requireUser(db, req);
      const id = Number(addrDelMatch[1]);
      await db.prepare('DELETE FROM addresses WHERE id = ? AND user_id = ?').run(id, user.id);
      return sendJson(res, 200, { ok: true });
    }

    // 8. Coupons & Payment Gateway Verification (Payment Actor)
    if (method === 'GET' && pathname === '/api/coupons') {
      const today = new Date().toISOString().slice(0, 10);
      const coupons = await db.prepare(`
        SELECT code, description, discount_type, discount_value, min_order, max_discount, expires_at, payment_method
        FROM coupons
        WHERE is_active = 1 AND expires_at >= ? AND used_count < usage_limit
      `).all(today);
      return sendJson(res, 200, { ok: true, coupons });
    }

    if (method === 'POST' && pathname === '/api/coupons/validate') {
      const body = await readJsonBody(req);
      const result = await validateCoupon(db, body.code, Number(body.subtotal || 0), Number(body.delivery_fee || 0));
      return sendJson(res, result.valid ? 200 : 400, { ok: result.valid, ...result });
    }

    if (method === 'POST' && pathname === '/api/payments/verify') {
      await requireUser(db, req);
      const body = await readJsonBody(req);
      const result = verifyPaymentPayload({
        method: body.method,
        amount: Number(body.amount || 0),
        paymentDetails: body.paymentDetails || {}
      });
      return sendJson(res, 200, { ok: true, ...result });
    }

    // 9. Customer Orders (Place, List, Track, Cancel, Receive Food)
    if (method === 'POST' && pathname === '/api/orders') {
      const user = await requireUser(db, req, ['customer', 'admin']);
      const body = await readJsonBody(req);
      const result = await placeOrder(db, user, body);
      await logAudit(db, user.id, 'ORDER_PLACED', `order:${result.order.id}`, `Order ${result.order.order_number} ($${result.order.total_amount})`, clientIp);
      return sendJson(res, result.deduplicated ? 200 : 201, { ok: true, ...result });
    }

    if (method === 'GET' && pathname === '/api/orders') {
      const user = await requireUser(db, req);
      const rows = await db.prepare('SELECT id FROM orders WHERE customer_id = ? ORDER BY id DESC').all(user.id);
      const orders = await Promise.all(rows.map((r) => getFullOrder(db, r.id)));
      return sendJson(res, 200, { ok: true, orders });
    }

    const orderMatch = pathname.match(/^\/api\/orders\/(\d+)$/);
    if (method === 'GET' && orderMatch) {
      const user = await requireUser(db, req);
      const order = await getFullOrder(db, Number(orderMatch[1]));
      if (!order) throw new DomainError('Order not found.', 404, 'ORDER_NOT_FOUND');
      if (order.customer_id !== user.id && order.restaurant_owner_id !== user.id && user.role !== 'admin') {
        throw new DomainError('Access denied.', 403, 'FORBIDDEN');
      }
      return sendJson(res, 200, { ok: true, order });
    }

    const cancelMatch = pathname.match(/^\/api\/orders\/(\d+)\/cancel$/);
    if (method === 'POST' && cancelMatch) {
      const user = await requireUser(db, req);
      const body = await readJsonBody(req);
      const order = await cancelOrder(db, user, Number(cancelMatch[1]), sanitizeText(body.reason || 'Cancelled by customer', 200));
      await logAudit(db, user.id, 'ORDER_CANCELLED', `order:${order.id}`, order.rejection_reason, clientIp);
      return sendJson(res, 200, { ok: true, order });
    }

    const receiveMatch = pathname.match(/^\/api\/orders\/(\d+)\/receive$/);
    if (method === 'POST' && receiveMatch) {
      const user = await requireUser(db, req);
      const body = await readJsonBody(req);
      const order = await confirmReceiveFood(db, user, Number(receiveMatch[1]), {
        rating: body.rating,
        reviewText: sanitizeText(body.review_text || '', 300)
      });
      await logAudit(db, user.id, 'ORDER_RECEIVED', `order:${order.id}`, `Confirmed receipt`, clientIp);
      return sendJson(res, 200, { ok: true, order });
    }

    const reviewMatch = pathname.match(/^\/api\/orders\/(\d+)\/review$/);
    if (method === 'POST' && reviewMatch) {
      const user = await requireUser(db, req, ['customer']);
      const body = await readJsonBody(req);
      const order = await submitReview(db, user, Number(reviewMatch[1]), {
        rating: body.rating,
        comment: sanitizeText(body.comment || '', 400)
      });
      await logAudit(db, user.id, 'REVIEW_ADDED', `order:${order.id}`, `${order.rating_given}/5 for ${order.restaurant_name}`, clientIp);
      return sendJson(res, 201, { ok: true, order });
    }

    // 10. Restaurant Owner Endpoints
    if (method === 'GET' && pathname === '/api/owner/restaurants') {
      const owner = await requireUser(db, req, ['owner', 'admin']);
      const rests = owner.role === 'admin'
        ? await db.prepare('SELECT * FROM restaurants ORDER BY id DESC').all()
        : await db.prepare('SELECT * FROM restaurants WHERE owner_id = ? ORDER BY id DESC').all(owner.id);

      const enriched = await Promise.all(rests.map(async (r) => ({
        ...r,
        items: (await db.prepare('SELECT * FROM menu_items WHERE restaurant_id = ? ORDER BY id DESC').all(r.id))
          .map((it) => hydrateMenuItem(it, null))
      })));
      return sendJson(res, 200, { ok: true, restaurants: enriched });
    }

    if (method === 'POST' && pathname === '/api/owner/restaurants') {
      const owner = await requireUser(db, req, ['owner', 'admin']);
      const body = await readJsonBody(req);
      const name = sanitizeText(body.name, 100);
      const cuisine = sanitizeText(body.cuisine, 50);
      const description = sanitizeText(body.description || '', 300);
      const address = sanitizeText(body.address, 180);
      const city = sanitizeText(body.city || 'Bengaluru', 80);
      const prepTime = Math.max(5, Math.min(120, Number(body.prep_time_mins || 20)));
      const deliveryFee = Math.max(0, Math.min(20, Number(body.delivery_fee ?? 1.5)));
      const minOrder = Math.max(0, Math.min(100, Number(body.min_order ?? 5)));
      const emoji = sanitizeText(body.image_emoji || '🍽️', 8);

      if (name.length < 3 || cuisine.length < 2 || address.length < 4) {
        throw new DomainError('Restaurant name, cuisine, and address are required.', 400, 'INVALID_RESTAURANT');
      }

      const approvalStatus = owner.role === 'admin' ? 'approved' : 'pending';
      const info = await db.prepare(`
        INSERT INTO restaurants (owner_id, name, cuisine, description, address, city, prep_time_mins, delivery_fee, min_order, approval_status, image_emoji)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(owner.id, name, cuisine, description, address, city, prepTime, deliveryFee, minOrder, approvalStatus, emoji);

      const restaurant = await db.prepare('SELECT * FROM restaurants WHERE id = ?').get(Number(info.lastInsertRowid));
      await logAudit(db, owner.id, 'RESTAURANT_CREATED', `restaurant:${restaurant.id}`, `${name} (${approvalStatus})`, clientIp);
      return sendJson(res, 201, { ok: true, restaurant });
    }

    const ownerRestPatchMatch = pathname.match(/^\/api\/owner\/restaurants\/(\d+)$/);
    if (method === 'PATCH' && ownerRestPatchMatch) {
      const owner = await requireUser(db, req, ['owner', 'admin']);
      const restId = Number(ownerRestPatchMatch[1]);
      const rest = await db.prepare('SELECT * FROM restaurants WHERE id = ?').get(restId);
      if (!rest) throw new DomainError('Restaurant not found.', 404, 'RESTAURANT_NOT_FOUND');
      if (rest.owner_id !== owner.id && owner.role !== 'admin') throw new DomainError('Access denied.', 403, 'FORBIDDEN');

      const body = await readJsonBody(req);
      const isOpen = body.is_open !== undefined ? (body.is_open ? 1 : 0) : rest.is_open;
      const prepTime = body.prep_time_mins !== undefined ? Math.max(5, Math.min(120, Number(body.prep_time_mins))) : rest.prep_time_mins;
      await db.prepare('UPDATE restaurants SET is_open = ?, prep_time_mins = ? WHERE id = ?').run(isOpen, prepTime, restId);
      const updated = await db.prepare('SELECT * FROM restaurants WHERE id = ?').get(restId);
      return sendJson(res, 200, { ok: true, restaurant: updated });
    }

    const ownerAddItemMatch = pathname.match(/^\/api\/owner\/restaurants\/(\d+)\/items$/);
    if (method === 'POST' && ownerAddItemMatch) {
      const owner = await requireUser(db, req, ['owner', 'admin']);
      const restId = Number(ownerAddItemMatch[1]);
      const rest = await db.prepare('SELECT * FROM restaurants WHERE id = ?').get(restId);
      if (!rest) throw new DomainError('Restaurant not found.', 404, 'RESTAURANT_NOT_FOUND');
      if (rest.owner_id !== owner.id && owner.role !== 'admin') throw new DomainError('Access denied.', 403, 'FORBIDDEN');

      const body = await readJsonBody(req);
      const name = sanitizeText(body.name, 100);
      const description = sanitizeText(body.description || '', 300);
      const category = sanitizeText(body.category || 'Mains', 40);
      const price = Number(body.price);
      const spice = ['mild', 'medium', 'spicy', 'extra_hot'].includes(body.spice_level) ? body.spice_level : 'medium';
      const dietary = Array.isArray(body.dietary_tags) ? body.dietary_tags : [];
      const allergens = Array.isArray(body.allergens) ? body.allergens : [];
      const calories = Math.max(50, Math.min(3000, Number(body.calories || 450)));
      const prepMins = Math.max(5, Math.min(120, Number(body.prep_mins || 15)));
      const stockQty = Math.max(0, Math.min(1000, Number(body.stock_qty ?? 30)));
      const emoji = sanitizeText(body.image_emoji || '🍲', 8);
      const imageUrl = cleanImageUrl(body.image_url);

      if (name.length < 2 || Number.isNaN(price) || price <= 0) {
        throw new DomainError('Valid dish name and positive price are required.', 400, 'INVALID_MENU_ITEM');
      }

      const info = await db.prepare(`
        INSERT INTO menu_items (restaurant_id, name, description, category, price, spice_level, dietary_tags, allergens, calories, prep_mins, is_available, stock_qty, image_emoji, image_url)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
      `).run(restId, name, description, category, price, spice, JSON.stringify(dietary), JSON.stringify(allergens), calories, prepMins, stockQty, emoji, imageUrl);

      const item = await db.prepare('SELECT * FROM menu_items WHERE id = ?').get(Number(info.lastInsertRowid));
      await logAudit(db, owner.id, 'MENU_ITEM_ADDED', `item:${item.id}`, `${name} ($${price})`, clientIp);
      return sendJson(res, 201, { ok: true, item: hydrateMenuItem(item, null) });
    }

    const ownerItemMatch = pathname.match(/^\/api\/owner\/items\/(\d+)$/);
    if (method === 'PATCH' && ownerItemMatch) {
      const owner = await requireUser(db, req, ['owner', 'admin']);
      const itemId = Number(ownerItemMatch[1]);
      const item = await db.prepare(`
        SELECT m.*, r.owner_id FROM menu_items m
        JOIN restaurants r ON r.id = m.restaurant_id
        WHERE m.id = ?
      `).get(itemId);
      if (!item) throw new DomainError('Menu item not found.', 404, 'ITEM_NOT_FOUND');
      if (item.owner_id !== owner.id && owner.role !== 'admin') throw new DomainError('Access denied.', 403, 'FORBIDDEN');

      const body = await readJsonBody(req);
      const price = body.price !== undefined ? Math.max(0.5, Number(body.price)) : item.price;
      const isAvailable = body.is_available !== undefined ? (body.is_available ? 1 : 0) : item.is_available;
      const stockQty = body.stock_qty !== undefined ? Math.max(0, Number(body.stock_qty)) : item.stock_qty;
      const name = body.name !== undefined ? sanitizeText(body.name, 100) || item.name : item.name;
      const description = body.description !== undefined ? sanitizeText(body.description, 300) : item.description;
      const category = body.category !== undefined ? sanitizeText(body.category, 40) || item.category : item.category;
      const imageUrl = body.image_url !== undefined ? cleanImageUrl(body.image_url) : item.image_url;

      await db.prepare('UPDATE menu_items SET price = ?, is_available = ?, stock_qty = ?, name = ?, description = ?, category = ?, image_url = ? WHERE id = ?')
        .run(price, isAvailable, stockQty, name, description, category, imageUrl, itemId);
      const updated = await db.prepare('SELECT * FROM menu_items WHERE id = ?').get(itemId);
      return sendJson(res, 200, { ok: true, item: hydrateMenuItem(updated, null) });
    }

    if (method === 'DELETE' && ownerItemMatch) {
      const owner = await requireUser(db, req, ['owner', 'admin']);
      const itemId = Number(ownerItemMatch[1]);
      const item = await db.prepare(`
        SELECT m.id, r.owner_id FROM menu_items m JOIN restaurants r ON r.id = m.restaurant_id WHERE m.id = ?
      `).get(itemId);
      if (!item) throw new DomainError('Menu item not found.', 404, 'ITEM_NOT_FOUND');
      if (item.owner_id !== owner.id && owner.role !== 'admin') throw new DomainError('Access denied.', 403, 'FORBIDDEN');

      await db.prepare('DELETE FROM menu_items WHERE id = ?').run(itemId);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'GET' && pathname === '/api/owner/reviews') {
      const owner = await requireUser(db, req, ['owner', 'admin']);
      const rows = await db.prepare(`
        SELECT v.*, r.name AS restaurant_name
        FROM reviews v JOIN restaurants r ON r.id = v.restaurant_id
        ${owner.role === 'admin' ? '' : 'WHERE r.owner_id = ?'}
        ORDER BY v.id DESC LIMIT 100
      `).all(...(owner.role === 'admin' ? [] : [owner.id]));
      return sendJson(res, 200, { ok: true, reviews: rows });
    }

    const ownerReplyMatch = pathname.match(/^\/api\/owner\/reviews\/(\d+)\/reply$/);
    if (method === 'POST' && ownerReplyMatch) {
      const owner = await requireUser(db, req, ['owner', 'admin']);
      const review = await db.prepare(`
        SELECT v.id, r.owner_id FROM reviews v JOIN restaurants r ON r.id = v.restaurant_id WHERE v.id = ?
      `).get(Number(ownerReplyMatch[1]));
      if (!review) throw new DomainError('Review not found.', 404, 'REVIEW_NOT_FOUND');
      if (review.owner_id !== owner.id && owner.role !== 'admin') throw new DomainError('Access denied.', 403, 'FORBIDDEN');
      const body = await readJsonBody(req);
      const reply = sanitizeText(body.reply || '', 300);
      if (reply.length < 2) throw new DomainError('Please write a short reply.', 400, 'INVALID_REPLY');
      await db.prepare("UPDATE reviews SET owner_reply = ?, replied_at = datetime('now') WHERE id = ?").run(reply, review.id);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'GET' && pathname === '/api/owner/orders') {
      const owner = await requireUser(db, req, ['owner', 'admin']);
      const rows = owner.role === 'admin'
        ? await db.prepare('SELECT id FROM orders ORDER BY id DESC LIMIT 100').all()
        : await db.prepare(`
            SELECT o.id FROM orders o
            JOIN restaurants r ON r.id = o.restaurant_id
            WHERE r.owner_id = ?
            ORDER BY o.id DESC
          `).all(owner.id);

      return sendJson(res, 200, { ok: true, orders: await Promise.all(rows.map((r) => getFullOrder(db, r.id))) });
    }

    const ownerDecisionMatch = pathname.match(/^\/api\/owner\/orders\/(\d+)\/decision$/);
    if (method === 'POST' && ownerDecisionMatch) {
      const owner = await requireUser(db, req, ['owner', 'admin']);
      const body = await readJsonBody(req);
      const order = await ownerOrderDecision(db, owner, Number(ownerDecisionMatch[1]), body.decision, body.reason);
      await logAudit(db, owner.id, 'OWNER_ORDER_DECISION', `order:${order.id}`, `${body.decision}: ${body.reason || ''}`, clientIp);
      return sendJson(res, 200, { ok: true, order });
    }

    const ownerStatusMatch = pathname.match(/^\/api\/owner\/orders\/(\d+)\/status$/);
    if (method === 'POST' && ownerStatusMatch) {
      const owner = await requireUser(db, req, ['owner', 'admin']);
      const body = await readJsonBody(req);
      const order = await advanceOrderStatus(db, owner, Number(ownerStatusMatch[1]), body.status, body.note);
      await logAudit(db, owner.id, 'ORDER_STATUS_UPDATED', `order:${order.id}`, `-> ${body.status}`, clientIp);
      return sendJson(res, 200, { ok: true, order });
    }

    // 11. Admin Endpoints (Manage Users, Manage Restaurants, Coupons, Audit & System Evaluation)
    if (method === 'GET' && pathname === '/api/admin/overview') {
      await requireUser(db, req, ['admin']);
      const stats = await db.prepare(`
        SELECT
          CAST((SELECT COUNT(*) FROM users) AS INTEGER) AS total_users,
          CAST((SELECT COUNT(*) FROM users WHERE status = 'active') AS INTEGER) AS active_users,
          CAST((SELECT COUNT(*) FROM restaurants) AS INTEGER) AS total_restaurants,
          CAST((SELECT COUNT(*) FROM restaurants WHERE approval_status = 'pending') AS INTEGER) AS pending_restaurants,
          CAST((SELECT COUNT(*) FROM orders) AS INTEGER) AS total_orders,
          (SELECT COALESCE(SUM(total_amount), 0) FROM orders WHERE status NOT IN ('CANCELLED', 'REJECTED')) AS gross_volume,
          (SELECT COALESCE(SUM(platform_fee_transparent), 0) FROM orders WHERE status NOT IN ('CANCELLED', 'REJECTED')) AS platform_revenue
      `).get();
      const avgLatencyMs = metrics.totalRequests > 0
        ? Number((metrics.totalDurationMs / metrics.totalRequests).toFixed(2))
        : 0;
      return sendJson(res, 200, {
        ok: true,
        stats,
        system: {
          uptimeSeconds: Math.floor(process.uptime()),
          totalRequests: metrics.totalRequests,
          errorResponses: metrics.errorCount,
          avgLatencyMs
        }
      });
    }

    if (method === 'GET' && pathname === '/api/admin/users') {
      await requireUser(db, req, ['admin']);
      const users = await db.prepare(`
        SELECT u.id, u.name, u.email, u.phone, u.role, u.status, u.created_at,
               CAST((SELECT COUNT(*) FROM orders o WHERE o.customer_id = u.id) AS INTEGER) AS order_count
        FROM users u
        ORDER BY u.id DESC
      `).all();
      return sendJson(res, 200, { ok: true, users });
    }

    const adminUserPatchMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/);
    if (method === 'PATCH' && adminUserPatchMatch) {
      const admin = await requireUser(db, req, ['admin']);
      const targetId = Number(adminUserPatchMatch[1]);
      if (targetId === admin.id) {
        throw new DomainError('Administrators cannot suspend or alter their own active session account.', 400, 'SELF_MODIFICATION_BLOCKED');
      }
      const target = await db.prepare('SELECT id, role, status FROM users WHERE id = ?').get(targetId);
      if (!target) throw new DomainError('User not found.', 404, 'USER_NOT_FOUND');

      const body = await readJsonBody(req);
      const status = ['active', 'suspended'].includes(body.status) ? body.status : target.status;
      const role = ['customer', 'owner', 'admin'].includes(body.role) ? body.role : target.role;

      await db.prepare('UPDATE users SET status = ?, role = ? WHERE id = ?').run(status, role, targetId);
      await logAudit(db, admin.id, 'ADMIN_USER_UPDATE', `user:${targetId}`, `status=${status}, role=${role}`, clientIp);
      const updated = await db.prepare('SELECT id, name, email, phone, role, status, created_at FROM users WHERE id = ?').get(targetId);
      return sendJson(res, 200, { ok: true, user: updated });
    }

    if (method === 'GET' && pathname === '/api/admin/restaurants') {
      await requireUser(db, req, ['admin']);
      const restaurants = await db.prepare(`
        SELECT r.*, u.name AS owner_name, u.email AS owner_email,
               CAST((SELECT COUNT(*) FROM menu_items m WHERE m.restaurant_id = r.id) AS INTEGER) AS item_count
        FROM restaurants r
        JOIN users u ON u.id = r.owner_id
        ORDER BY CASE WHEN r.approval_status = 'pending' THEN 0 ELSE 1 END, r.id DESC
      `).all();
      return sendJson(res, 200, { ok: true, restaurants });
    }

    const adminRestMatch = pathname.match(/^\/api\/admin\/restaurants\/(\d+)\/approval$/);
    if (method === 'PATCH' && adminRestMatch) {
      const admin = await requireUser(db, req, ['admin']);
      const restId = Number(adminRestMatch[1]);
      const rest = await db.prepare('SELECT * FROM restaurants WHERE id = ?').get(restId);
      if (!rest) throw new DomainError('Restaurant not found.', 404, 'RESTAURANT_NOT_FOUND');

      const body = await readJsonBody(req);
      if (!['pending', 'approved', 'suspended'].includes(body.approval_status)) {
        throw new DomainError('Invalid approval_status. Must be pending, approved, or suspended.', 400, 'INVALID_STATUS');
      }

      await db.prepare('UPDATE restaurants SET approval_status = ? WHERE id = ?').run(body.approval_status, restId);
      await logAudit(db, admin.id, 'ADMIN_RESTAURANT_APPROVAL', `restaurant:${restId}`, `status=${body.approval_status}`, clientIp);
      const updated = await db.prepare('SELECT * FROM restaurants WHERE id = ?').get(restId);
      return sendJson(res, 200, { ok: true, restaurant: updated });
    }

    if (method === 'POST' && pathname === '/api/admin/coupons') {
      const admin = await requireUser(db, req, ['admin']);
      const body = await readJsonBody(req);
      const code = sanitizeText(body.code || '', 24).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
      const description = sanitizeText(body.description || '', 150);
      const discountType = ['percent', 'flat', 'free_delivery'].includes(body.discount_type) ? body.discount_type : 'percent';
      const discountValue = Math.max(0, Number(body.discount_value || 0));
      const minOrder = Math.max(0, Number(body.min_order || 0));
      const maxDiscount = Math.max(1, Number(body.max_discount || 25));
      const expiresAt = sanitizeText(body.expires_at || '2027-12-31', 20);
      const payMethod = ['ONLINE_UPI', 'ONLINE_CARD', 'COD'].includes(body.payment_method) ? body.payment_method : null;

      if (code.length < 3 || !description) {
        throw new DomainError('Coupon code (min 3 chars) and description are required.', 400, 'INVALID_COUPON');
      }

      await db.prepare(`
        INSERT INTO coupons (code, description, discount_type, discount_value, min_order, max_discount, is_active, expires_at, payment_method)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
        ON CONFLICT(code) DO UPDATE SET
          description = excluded.description,
          discount_type = excluded.discount_type,
          discount_value = excluded.discount_value,
          min_order = excluded.min_order,
          max_discount = excluded.max_discount,
          expires_at = excluded.expires_at,
          payment_method = excluded.payment_method,
          is_active = 1
      `).run(code, description, discountType, discountValue, minOrder, maxDiscount, expiresAt, payMethod);

      await logAudit(db, admin.id, 'ADMIN_COUPON_UPSERT', `coupon:${code}`, description, clientIp);
      const coupon = await db.prepare('SELECT * FROM coupons WHERE code = ?').get(code);
      return sendJson(res, 201, { ok: true, coupon });
    }

    if (method === 'GET' && pathname === '/api/admin/audit-logs') {
      await requireUser(db, req, ['admin']);
      const logs = await db.prepare(`
        SELECT a.*, u.name AS user_name, u.email AS user_email
        FROM audit_logs a
        LEFT JOIN users u ON u.id = a.user_id
        ORDER BY a.id DESC
        LIMIT 80
      `).all();
      return sendJson(res, 200, { ok: true, logs });
    }

    return sendJson(res, 404, {
      ok: false,
      error: { code: 'NOT_FOUND', message: `Endpoint ${method} ${pathname} not found.` }
    });
  } catch (err) {
    metrics.errorCount += 1;
    if (err instanceof DomainError) {
      return sendJson(res, err.statusCode, {
        ok: false,
        error: { code: err.code, message: err.message }
      });
    }
    console.error('[API Error]', err);
    return sendJson(res, 500, {
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'An unexpected internal error occurred.' }
    });
  }
}
