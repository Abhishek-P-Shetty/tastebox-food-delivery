import path from 'node:path';
import fs from 'node:fs';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './database.js';
import { hashPassword } from '../utils/security.js';

export async function seedDatabase(db) {
  const existingUsers = await db.prepare('SELECT COUNT(*) as count FROM users').get();
  if (Number(existingUsers.count) > 0) {
    const topUp = await seedMoreMenuItems(db);
    await seedOffersAndReviews(db);
    return { seeded: false, extraItemsAdded: topUp.added };
  }

  const insertUser = db.prepare(
    'INSERT INTO users (name, email, phone, password_hash, role, status) VALUES (?, ?, ?, ?, ?, ?)'
  );

  const customerInfo = await insertUser.run(
    'Aarav Sharma',
    'customer@tastebox.app',
    '+91-9876543210',
    hashPassword('Customer@123'),
    'customer',
    'active'
  );
  const owner1Info = await insertUser.run(
    'Chef Meera Kapoor',
    'owner@tastebox.app',
    '+91-9811122233',
    hashPassword('Owner@123'),
    'owner',
    'active'
  );
  const owner2Info = await insertUser.run(
    'Marco Rossi',
    'marco@tastebox.app',
    '+91-9822233344',
    hashPassword('Owner@123'),
    'owner',
    'active'
  );
  const adminInfo = await insertUser.run(
    'System Admin',
    'admin@tastebox.app',
    '+91-9900011122',
    hashPassword('Admin@123'),
    'admin',
    'active'
  );

  const customerId = Number(customerInfo.lastInsertRowid);
  const owner1Id = Number(owner1Info.lastInsertRowid);
  const owner2Id = Number(owner2Info.lastInsertRowid);
  const adminId = Number(adminInfo.lastInsertRowid);

  // Customer taste & allergen preference
  await db.prepare(`
    INSERT INTO taste_preferences (user_id, spice_level, dietary_tags, allergens, favorite_cuisines, max_budget)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    customerId,
    'spicy',
    JSON.stringify(['High-Protein', 'Veg']),
    JSON.stringify(['Peanuts']),
    JSON.stringify(['Indian', 'Mediterranean']),
    25.0
  );

  // Saved delivery addresses
  const insertAddr = db.prepare(`
    INSERT INTO addresses (user_id, label, street, city, postal_code, landmark, latitude, longitude, is_default)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  await insertAddr.run(customerId, 'Home', '42 Indiranagar 100ft Rd', 'Bengaluru', '560038', 'Near Metro Pillar 64', 12.9784, 77.6408, 1);
  await insertAddr.run(customerId, 'Work', 'Tower B, Tech Park Outer Ring Rd', 'Bengaluru', '560103', 'Opposite EcoSpace', 12.9279, 77.6812, 0);

  // Restaurants (3 approved, 1 pending admin review)
  const insertRest = db.prepare(`
    INSERT INTO restaurants (owner_id, name, cuisine, description, address, city, prep_time_mins, delivery_fee, min_order, rating, hygiene_score, is_open, approval_status, menu_parity_verified, image_emoji)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const r1 = Number((await insertRest.run(
    owner1Id,
    'Spice & Ember Kitchen',
    'Indian',
    'Freshly stone-ground spices, transparent nutrition labels, and dine-in menu price parity.',
    '18 Church Street',
    'Bengaluru',
    20,
    1.50,
    6.00,
    4.8,
    98,
    1,
    'approved',
    1,
    '🍛'
  )).lastInsertRowid);

  const r2 = Number((await insertRest.run(
    owner1Id,
    'GreenBowl NutriLab',
    'Mediterranean',
    'Macro-balanced bowls with strict allergen isolation and zero seed oils.',
    '77 Koramangala 4th Block',
    'Bengaluru',
    15,
    1.00,
    5.00,
    4.7,
    99,
    1,
    'approved',
    1,
    '🥗'
  )).lastInsertRowid);

  const r3 = Number((await insertRest.run(
    owner2Id,
    'Napoli Woodfire & Craft',
    'Italian',
    '48-hour sourdough Neapolitan pizzas and fresh handmade pasta.',
    '109 Lavelle Road',
    'Bengaluru',
    25,
    2.00,
    8.00,
    4.6,
    96,
    1,
    'approved',
    1,
    '🍕'
  )).lastInsertRowid);

  const r4 = Number((await insertRest.run(
    owner2Id,
    'Tokyo Umami Express',
    'Japanese',
    'Artisanal ramen & sushi bowls (awaiting Admin hygiene verification).',
    '12 MG Road',
    'Bengaluru',
    22,
    2.00,
    10.00,
    4.5,
    94,
    1,
    'pending',
    1,
    '🍜'
  )).lastInsertRowid);

  const insertItem = db.prepare(`
    INSERT INTO menu_items (restaurant_id, name, description, category, price, spice_level, dietary_tags, allergens, calories, prep_mins, is_available, stock_qty, image_emoji)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // Spice & Ember Kitchen items
  const i1 = Number((await insertItem.run(r1, 'Smoked Paneer Tikka Bowl', 'Char-grilled cottage cheese with mint chutney and saffron rice.', 'Bowls', 10.50, 'spicy', JSON.stringify(['Veg', 'High-Protein', 'Gluten-Free']), JSON.stringify(['Dairy']), 540, 18, 1, 30, '🍲')).lastInsertRowid);
  await insertItem.run(r1, 'Guntur Fiery Chicken Biryani', 'Slow-cooked aromatic basmati rice with roasted chilies and herbs.', 'Biryani', 12.90, 'extra_hot', JSON.stringify(['Halal', 'High-Protein', 'Gluten-Free']), JSON.stringify([]), 680, 22, 1, 25, '🍛');
  await insertItem.run(r1, 'Peanut Masala Crispy Okra', 'Crispy spiced bhindi tossed with roasted crushed peanuts.', 'Starters', 6.50, 'medium', JSON.stringify(['Veg', 'Vegan', 'Gluten-Free']), JSON.stringify(['Peanuts']), 310, 12, 1, 40, '🌶️');
  await insertItem.run(r1, 'Dal Tadka & Garlic Naan', 'Slow-simmered yellow lentils with double-roasted garlic flatbread.', 'Mains', 8.50, 'mild', JSON.stringify(['Veg']), JSON.stringify(['Dairy', 'Gluten']), 590, 15, 1, 35, '🫓');

  // GreenBowl NutriLab items
  const i5 = Number((await insertItem.run(r2, 'Harissa Chickpea Power Bowl', 'Roasted chickpeas, quinoa, avocado, cucumber, and lemon herb dressing.', 'Power Bowls', 9.90, 'spicy', JSON.stringify(['Veg', 'Vegan', 'High-Protein', 'Gluten-Free']), JSON.stringify([]), 460, 12, 1, 40, '🥗')).lastInsertRowid);
  await insertItem.run(r2, 'Peri-Peri Grilled Chicken Salad', 'Lean spiced chicken breast with greens, olives, and tahini drizzle.', 'Salads', 11.50, 'spicy', JSON.stringify(['High-Protein', 'Keto', 'Gluten-Free', 'Halal']), JSON.stringify(['Sesame']), 410, 14, 1, 30, '🥙');
  await insertItem.run(r2, 'Thai Satay Tofu Bento', 'Grilled tofu with rich creamy peanut satay sauce and brown rice.', 'Bento', 10.20, 'medium', JSON.stringify(['Veg', 'Vegan', 'High-Protein']), JSON.stringify(['Peanuts', 'Soy']), 490, 15, 1, 20, '🍱');
  await insertItem.run(r2, 'Zero-Sugar Berry Chia Parfait', 'Cold-pressed almond milk chia pudding topped with fresh berries.', 'Desserts', 5.20, 'mild', JSON.stringify(['Veg', 'Vegan', 'Gluten-Free']), JSON.stringify(['Tree Nuts']), 220, 5, 1, 25, '🫐');

  // Napoli Woodfire & Craft items
  await insertItem.run(r3, 'Diavola Spicy Sourdough Pizza', 'Woodfired pizza with crushed chilies, mozzarella, and basil.', 'Pizza', 13.50, 'spicy', JSON.stringify(['Veg']), JSON.stringify(['Dairy', 'Gluten']), 760, 20, 1, 20, '🍕');
  await insertItem.run(r3, 'Truffle Mushroom Risotto', 'Creamy Arborio rice with wild mushrooms and aged parmesan.', 'Pasta & Risotto', 14.00, 'mild', JSON.stringify(['Veg', 'Gluten-Free']), JSON.stringify(['Dairy']), 640, 22, 1, 15, '🍄');
  await insertItem.run(r3, 'Garlic Herb Focaccia', 'Warm olive oil rosemary sourdough bread.', 'Sides', 4.90, 'mild', JSON.stringify(['Veg', 'Vegan']), JSON.stringify(['Gluten']), 320, 10, 1, 30, '🥖');

  // Pending restaurant item
  await insertItem.run(r4, 'Spicy Miso Ramen', 'Rich miso broth with handmade noodles and soft egg.', 'Ramen', 12.00, 'spicy', JSON.stringify(['High-Protein']), JSON.stringify(['Soy', 'Gluten']), 580, 18, 1, 20, '🍜');

  // Wishlist starter item
  await db.prepare('INSERT INTO wishlist (user_id, item_id) VALUES (?, ?)').run(customerId, i5);

  // Coupons (including 1 expired coupon for validation tests)
  const insertCoupon = db.prepare(`
    INSERT INTO coupons (code, description, discount_type, discount_value, min_order, max_discount, is_active, expires_at, usage_limit, used_count)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  await insertCoupon.run('WELCOME50', '50% off up to $8 on orders above $10', 'percent', 50, 10, 8, 1, '2027-12-31', 500, 1);
  await insertCoupon.run('TASTE20', '20% off up to $5 on orders above $8', 'percent', 20, 8, 5, 1, '2027-12-31', 1000, 0);
  await insertCoupon.run('FLAT4', 'Flat $4 off on orders $12+', 'flat', 4, 12, 4, 1, '2027-12-31', 500, 0);
  await insertCoupon.run('FREEDEL', 'Free delivery on any order $6+', 'free_delivery', 0, 6, 10, 1, '2027-12-31', 1000, 0);
  await insertCoupon.run('EXPIRED10', 'Legacy expired promo code', 'flat', 10, 5, 10, 1, '2023-01-01', 100, 0);

  // Seed one active order and one delivered order for realistic initial history
  const ord1 = Number((await db.prepare(`
    INSERT INTO orders (order_number, customer_id, restaurant_id, address_snapshot, delivery_mode, subtotal, delivery_fee, tax_amount, discount_amount, total_amount, platform_fee_transparent, coupon_code, status, customer_notes, allergen_alert, customer_confirmed_receipt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'TB-2026-1001',
    customerId,
    r2,
    JSON.stringify({ label: 'Home', street: '42 Indiranagar 100ft Rd', city: 'Bengaluru', postal_code: '560038' }),
    'SAVED',
    9.90,
    1.00,
    0.50,
    0.00,
    11.40,
    0.50,
    null,
    'OUT_FOR_DELIVERY',
    'Extra lemon wedge please',
    'Customer Allergies: Peanuts',
    0
  )).lastInsertRowid);

  await db.prepare(`
    INSERT INTO order_items (order_id, item_id, item_name, unit_price, quantity, line_total, allergens_snapshot)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(ord1, i5, 'Harissa Chickpea Power Bowl', 9.90, 1, 9.90, JSON.stringify([]));

  await db.prepare(`
    INSERT INTO payments (order_id, user_id, method, amount, status, transaction_ref, verified_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
  `).run(ord1, customerId, 'ONLINE_UPI', 11.40, 'VERIFIED', 'UPI-TXN-884120');

  const hist = db.prepare(`
    INSERT INTO order_status_history (order_id, status, actor_id, actor_role, note)
    VALUES (?, ?, ?, ?, ?)
  `);
  await hist.run(ord1, 'PLACED', customerId, 'customer', 'Order placed via UPI');
  await hist.run(ord1, 'CONFIRMED', owner1Id, 'owner', 'Kitchen accepted order (allergen note reviewed)');
  await hist.run(ord1, 'PREPARING', owner1Id, 'owner', 'Fresh bowl preparation started');
  await hist.run(ord1, 'OUT_FOR_DELIVERY', owner1Id, 'owner', 'Dispatched with rider #14');

  // Seed one historical delivered order
  const ord2 = Number((await db.prepare(`
    INSERT INTO orders (order_number, customer_id, restaurant_id, address_snapshot, delivery_mode, subtotal, delivery_fee, tax_amount, discount_amount, total_amount, platform_fee_transparent, coupon_code, status, customer_notes, allergen_alert, customer_confirmed_receipt, rating_given, review_text)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'TB-2026-1000',
    customerId,
    r1,
    JSON.stringify({ label: 'Home', street: '42 Indiranagar 100ft Rd', city: 'Bengaluru', postal_code: '560038' }),
    'SAVED',
    21.00,
    1.50,
    1.05,
    5.00,
    18.55,
    1.05,
    'WELCOME50',
    'DELIVERED',
    'Keep spicy',
    'Customer Allergies: Peanuts',
    1,
    5,
    'Hot, fresh, zero hidden fees!'
  )).lastInsertRowid);

  await db.prepare(`
    INSERT INTO order_items (order_id, item_id, item_name, unit_price, quantity, line_total, allergens_snapshot)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(ord2, i1, 'Smoked Paneer Tikka Bowl', 10.50, 2, 21.00, JSON.stringify(['Dairy']));

  await db.prepare(`
    INSERT INTO payments (order_id, user_id, method, amount, status, transaction_ref, coupon_code, verified_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `).run(ord2, customerId, 'ONLINE_CARD', 18.55, 'VERIFIED', 'CARD-TXN-771004', 'WELCOME50');

  await hist.run(ord2, 'PLACED', customerId, 'customer', 'Order placed via Card');
  await hist.run(ord2, 'DELIVERED', customerId, 'customer', 'Customer confirmed food received');

  await db.prepare(`
    INSERT INTO audit_logs (user_id, action, resource, details, ip_address)
    VALUES (?, ?, ?, ?, ?)
  `).run(adminId, 'SYSTEM_SEED', 'database', 'Initial TasteBox catalog and demo accounts seeded', '127.0.0.1');

  const topUp = await seedMoreMenuItems(db);
  await seedOffersAndReviews(db);
  return { seeded: true, extraItemsAdded: topUp.added, customerId, owner1Id, owner2Id, adminId };
}

/**
 * Idempotent catalog top-up: adds extra dishes to the approved demo restaurants.
 * Safe to run on an existing database (skips dishes that already exist by name).
 */
export async function seedMoreMenuItems(db) {
  const find = db.prepare('SELECT id FROM restaurants WHERE name = ?');
  const exists = db.prepare('SELECT 1 FROM menu_items WHERE restaurant_id = ? AND name = ?');
  const insert = db.prepare(`
    INSERT INTO menu_items (restaurant_id, name, description, category, price, spice_level, dietary_tags, allergens, calories, prep_mins, is_available, stock_qty, image_emoji)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);

  const catalog = {
    'Spice & Ember Kitchen': [
      ['Amritsari Samosa Chaat', 'Crisp samosas crushed over chickpeas, yogurt and tamarind chutney.', 'Starters', 5.50, 'medium', ['Veg'], ['Gluten', 'Dairy'], 380, 10, 40, '🥟'],
      ['Tandoori Chicken Tikka', 'Smoky yogurt-marinated chicken skewers with mint dip.', 'Starters', 9.20, 'spicy', ['Halal', 'High-Protein', 'Gluten-Free'], ['Dairy'], 350, 16, 35, '🍢'],
      ['Butter Chicken & Jeera Rice', 'Velvety tomato-butter gravy with tender chicken and cumin rice.', 'Mains', 12.40, 'medium', ['Halal', 'High-Protein'], ['Dairy'], 720, 20, 30, '🍗'],
      ['Chole Bhature', 'Slow-cooked chickpea curry with fluffy fried bread.', 'Mains', 8.90, 'spicy', ['Veg'], ['Gluten'], 760, 15, 30, '🫘'],
      ['Hyderabadi Veg Biryani', 'Fragrant saffron basmati layered with garden vegetables.', 'Biryani', 10.20, 'medium', ['Veg', 'Gluten-Free'], [], 610, 20, 28, '🍚'],
      ['Mango Lassi', 'Chilled alphonso mango yogurt drink.', 'Drinks', 3.80, 'mild', ['Veg', 'Gluten-Free'], ['Dairy'], 210, 4, 60, '🥭'],
      ['Gulab Jamun (2 pcs)', 'Warm milk dumplings soaked in rose cardamom syrup.', 'Desserts', 4.20, 'mild', ['Veg'], ['Dairy', 'Gluten'], 330, 6, 45, '🍮']
    ],
    'GreenBowl NutriLab': [
      ['Falafel Hummus Wrap', 'Crisp falafel, pickled slaw and garlic hummus in a whole-wheat wrap.', 'Wraps', 8.60, 'mild', ['Veg', 'Vegan'], ['Gluten', 'Sesame'], 520, 10, 35, '🌯'],
      ['Grilled Salmon Quinoa Bowl', 'Herb-grilled salmon over quinoa, greens and lemon-dill sauce.', 'Power Bowls', 13.90, 'mild', ['High-Protein', 'Gluten-Free'], [], 580, 16, 20, '🐟'],
      ['Greek Feta Garden Salad', 'Cucumber, olives, tomato and feta with oregano vinaigrette.', 'Salads', 7.90, 'mild', ['Veg', 'Gluten-Free'], ['Dairy'], 290, 8, 40, '🥒'],
      ['Shawarma Chicken Plate', 'Spiced shawarma chicken, turmeric rice and garlic toum.', 'Bento', 11.20, 'spicy', ['Halal', 'High-Protein'], [], 640, 15, 25, '🍗'],
      ['Green Detox Smoothie', 'Spinach, apple, cucumber and ginger cold-pressed blend.', 'Drinks', 4.90, 'mild', ['Vegan', 'Gluten-Free', 'Veg'], [], 140, 5, 50, '🥤'],
      ['Dark Chocolate Date Bites', 'Sugar-free date and cacao energy bites.', 'Desserts', 4.50, 'mild', ['Vegan', 'Veg', 'Gluten-Free'], ['Tree Nuts'], 240, 4, 40, '🍫']
    ],
    'Napoli Woodfire & Craft': [
      ['Margherita Sourdough Pizza', 'San Marzano tomato, fior di latte and fresh basil.', 'Pizza', 11.50, 'mild', ['Veg'], ['Dairy', 'Gluten'], 690, 18, 25, '🍕'],
      ['Quattro Formaggi Pizza', 'Mozzarella, gorgonzola, parmesan and fontina.', 'Pizza', 14.20, 'mild', ['Veg'], ['Dairy', 'Gluten'], 820, 20, 20, '🧀'],
      ['Penne Arrabbiata', 'Fiery tomato-garlic sauce with penne and parsley.', 'Pasta & Risotto', 10.80, 'spicy', ['Veg', 'Vegan'], ['Gluten'], 610, 16, 30, '🍝'],
      ['Creamy Mushroom Fettuccine', 'Fresh fettuccine in white-wine mushroom cream.', 'Pasta & Risotto', 12.60, 'mild', ['Veg'], ['Dairy', 'Gluten'], 740, 18, 25, '🍜'],
      ['Caprese Salad', 'Heirloom tomato, buffalo mozzarella, basil and olive oil.', 'Sides', 7.40, 'mild', ['Veg', 'Gluten-Free'], ['Dairy'], 310, 6, 30, '🍅'],
      ['Tiramisu', 'Mascarpone cream layered with espresso-soaked savoiardi.', 'Desserts', 6.20, 'mild', ['Veg'], ['Dairy', 'Gluten', 'Eggs'], 430, 5, 30, '🍰'],
      ['Italian Lemonade', 'Sparkling lemon, mint and a hint of elderflower.', 'Drinks', 3.60, 'mild', ['Vegan', 'Veg', 'Gluten-Free'], [], 120, 3, 60, '🍋']
    ]
  };

  // A few more dishes for the original restaurants
  catalog['Spice & Ember Kitchen'].push(
    ['Palak Paneer & Roti', 'Creamy spinach gravy with cottage cheese and whole-wheat roti.', 'Mains', 9.60, 'mild', ['Veg'], ['Dairy', 'Gluten'], 560, 18, 30, '🥬'],
    ['Masala Chai', 'Cardamom and ginger tea simmered with milk.', 'Drinks', 2.50, 'mild', ['Veg', 'Gluten-Free'], ['Dairy'], 90, 4, 80, '☕']
  );
  catalog['Napoli Woodfire & Craft'].push(
    ['Smoked Chicken Pizza', 'Smoked chicken, caramelised onion, mozzarella and chilli oil.', 'Pizza', 14.60, 'medium', ['High-Protein'], ['Dairy', 'Gluten'], 800, 20, 20, '🍕']
  );
  catalog['GreenBowl NutriLab'].push(
    ['Mango Chia Smoothie Bowl', 'Mango, banana and chia topped with seeds and coconut.', 'Power Bowls', 7.60, 'mild', ['Vegan', 'Veg', 'Gluten-Free'], [], 330, 6, 30, '🥭']
  );

  // New restaurants, so the app has more to browse
  const owner1 = await db.prepare('SELECT id FROM users WHERE email = ?').get('owner@tastebox.app');
  const owner2 = await db.prepare('SELECT id FROM users WHERE email = ?').get('marco@tastebox.app');
  const insertRest = db.prepare(`
    INSERT INTO restaurants (owner_id, name, cuisine, description, address, city, prep_time_mins, delivery_fee, min_order, rating, hygiene_score, is_open, approval_status, menu_parity_verified, image_emoji)
    VALUES (?, ?, ?, ?, ?, 'Bengaluru', ?, ?, ?, ?, ?, 1, 'approved', 1, ?)
  `);
  const newRestaurants = [
    [owner1?.id, 'Dosa Darbar', 'South Indian', 'Crisp dosas, fluffy idlis and filter coffee from a family kitchen.', '24 Jayanagar 4th Block', 18, 1.2, 5, 4.7, 97, '🥞'],
    [owner2?.id, 'Burger Barn', 'American', 'Smash burgers, loaded fries and thick shakes made to order.', '31 Indiranagar 12th Main', 16, 1.8, 7, 4.5, 95, '🍔'],
    [owner2?.id, 'Wok & Roll', 'Chinese', 'Wok-fired noodles, momos and Indo-Chinese favourites.', '5 HSR Layout Sector 2', 20, 1.6, 7, 4.4, 95, '🥡'],
    [owner1?.id, 'Sweet Tooth Studio', 'Desserts', 'Small-batch cakes, brownies and ice creams, baked every morning.', '9 Whitefield Main Road', 12, 1.0, 4, 4.8, 98, '🍰']
  ];
  for (const r of newRestaurants) {
    if (r[0] && !(await find.get(r[1]))) await insertRest.run(...r);
  }

  Object.assign(catalog, {
    'Dosa Darbar': [
      ['Masala Dosa', 'Crisp rice crepe filled with spiced potato, served with sambar and chutneys.', 'Dosas', 6.50, 'medium', ['Veg'], [], 420, 14, 40, '🥞'],
      ['Mysore Rava Dosa', 'Semolina dosa with red chilli chutney and onions.', 'Dosas', 7.20, 'spicy', ['Veg'], ['Gluten'], 450, 15, 35, '🥞'],
      ['Ghee Podi Idli (3 pcs)', 'Soft idlis tossed in ghee and gunpowder spice.', 'Idli & Vada', 5.20, 'spicy', ['Veg'], ['Dairy'], 360, 10, 40, '🍥'],
      ['Medu Vada (2 pcs)', 'Crisp lentil doughnuts with coconut chutney.', 'Idli & Vada', 4.80, 'mild', ['Veg', 'Vegan', 'Gluten-Free'], [], 300, 10, 40, '🍩'],
      ['Ven Pongal & Sambar', 'Peppery rice and lentil porridge with tempered ghee.', 'Mains', 6.40, 'mild', ['Veg'], ['Dairy'], 480, 12, 30, '🍚'],
      ['Bisi Bele Bath', 'Hot lentil rice with vegetables and house spice blend.', 'Mains', 7.60, 'medium', ['Veg'], ['Dairy'], 520, 15, 30, '🍛'],
      ['Filter Coffee', 'Strong decoction coffee with frothy milk.', 'Drinks', 2.80, 'mild', ['Veg', 'Gluten-Free'], ['Dairy'], 110, 3, 80, '☕'],
      ['Kesari Bath', 'Saffron semolina sweet with cashews.', 'Desserts', 3.90, 'mild', ['Veg'], ['Dairy', 'Gluten', 'Tree Nuts'], 340, 5, 40, '🍮']
    ],
    'Burger Barn': [
      ['Classic Smash Burger', 'Two smashed patties, cheddar, pickles and house sauce in a toasted bun.', 'Burgers', 9.80, 'medium', ['High-Protein'], ['Gluten', 'Dairy', 'Eggs'], 780, 14, 30, '🍔'],
      ['Crispy Chicken Burger', 'Buttermilk fried chicken, slaw and chilli mayo.', 'Burgers', 10.40, 'spicy', ['Halal'], ['Gluten', 'Eggs'], 760, 15, 30, '🍔'],
      ['Aloo Tikki Veg Burger', 'Spiced potato patty, mint mayo and onions.', 'Burgers', 7.90, 'medium', ['Veg'], ['Gluten', 'Eggs'], 560, 12, 35, '🍔'],
      ['Loaded Cheese Fries', 'Crinkle fries with cheese sauce, jalapeño and herbs.', 'Sides', 6.20, 'mild', ['Veg'], ['Dairy'], 640, 10, 40, '🍟'],
      ['Peri Peri Fries', 'Skin-on fries dusted with peri-peri seasoning.', 'Sides', 4.80, 'spicy', ['Veg', 'Vegan', 'Gluten-Free'], [], 420, 8, 50, '🍟'],
      ['BBQ Chicken Wings (6 pcs)', 'Smoky barbecue glazed wings with ranch dip.', 'Starters', 8.60, 'medium', ['Halal', 'High-Protein', 'Gluten-Free'], ['Dairy'], 520, 16, 25, '🍗'],
      ['Chocolate Thick Shake', 'Hand-spun chocolate milkshake with whipped cream.', 'Drinks', 5.40, 'mild', ['Veg'], ['Dairy'], 520, 5, 40, '🥤']
    ],
    'Wok & Roll': [
      ['Veg Hakka Noodles', 'Wok-tossed noodles with crunchy vegetables and soy.', 'Noodles', 7.80, 'medium', ['Veg'], ['Gluten', 'Soy'], 540, 14, 40, '🍜'],
      ['Chicken Schezwan Fried Rice', 'Fiery schezwan fried rice with egg and chicken.', 'Rice', 9.10, 'spicy', ['Halal'], ['Soy', 'Eggs'], 650, 16, 30, '🍚'],
      ['Chilli Chicken Dry', 'Crisp chicken tossed with peppers, spring onion and chilli.', 'Starters', 9.40, 'spicy', ['Halal', 'High-Protein'], ['Soy'], 480, 16, 30, '🌶️'],
      ['Paneer Manchurian', 'Fried paneer in a tangy garlic soy sauce.', 'Starters', 8.70, 'spicy', ['Veg'], ['Dairy', 'Soy'], 520, 15, 30, '🥘'],
      ['Steamed Veg Momos (6 pcs)', 'Hand-pleated dumplings with garlic chilli dip.', 'Momos', 6.20, 'mild', ['Veg'], ['Gluten', 'Soy'], 290, 12, 40, '🥟'],
      ['Crispy Veg Spring Rolls', 'Golden rolls stuffed with cabbage and glass noodles.', 'Starters', 5.60, 'mild', ['Veg', 'Vegan'], ['Gluten', 'Soy'], 340, 10, 40, '🥠'],
      ['Hot & Sour Soup', 'Peppery tangy broth with mushrooms and tofu.', 'Soups', 4.60, 'spicy', ['Veg', 'Vegan'], ['Soy'], 120, 8, 40, '🍲']
    ],
    'Sweet Tooth Studio': [
      ['Belgian Chocolate Brownie', 'Fudgy brownie with a molten centre.', 'Desserts', 4.80, 'mild', ['Veg'], ['Gluten', 'Dairy', 'Eggs'], 420, 6, 40, '🍫'],
      ['Red Velvet Slice', 'Cocoa sponge layered with cream cheese frosting.', 'Desserts', 5.60, 'mild', ['Veg'], ['Gluten', 'Dairy', 'Eggs'], 460, 5, 30, '🍰'],
      ['Blueberry Cheesecake Jar', 'Creamy baked cheesecake with blueberry compote.', 'Desserts', 5.90, 'mild', ['Veg'], ['Gluten', 'Dairy', 'Eggs'], 410, 5, 30, '🫐'],
      ['Vanilla Bean Ice Cream (2 scoops)', 'Slow-churned Madagascan vanilla ice cream.', 'Ice Cream', 4.20, 'mild', ['Veg', 'Gluten-Free'], ['Dairy'], 280, 3, 50, '🍨'],
      ['Fresh Fruit Waffle', 'Warm waffle with seasonal fruit and maple syrup.', 'Waffles & Crepes', 6.80, 'mild', ['Veg'], ['Gluten', 'Dairy', 'Eggs'], 480, 10, 30, '🧇'],
      ['Hazelnut Chocolate Crepe', 'Thin crepe folded with hazelnut chocolate spread.', 'Waffles & Crepes', 6.20, 'mild', ['Veg'], ['Gluten', 'Dairy', 'Tree Nuts'], 450, 10, 30, '🥞'],
      ['Iced Cold Coffee', 'Chilled coffee blended with milk and ice cream.', 'Drinks', 4.40, 'mild', ['Veg', 'Gluten-Free'], ['Dairy'], 260, 4, 60, '🧋']
    ]
  });

  let added = 0;
  for (const [restName, dishes] of Object.entries(catalog)) {
    const rest = await find.get(restName);
    if (!rest) continue;
    for (const d of dishes) {
      if (await exists.get(rest.id, d[0])) continue;
      await insert.run(rest.id, d[0], d[1], d[2], d[3], d[4], JSON.stringify(d[5]), JSON.stringify(d[6]), d[7], d[8], d[9], d[10]);
      added += 1;
    }
  }
  return { added };
}

/**
 * Idempotent: payment offers and sample reviews for the demo data.
 */
export async function seedOffersAndReviews(db) {
  // Offers that only work with one payment method
  const insertCoupon = db.prepare(`
    INSERT OR IGNORE INTO coupons (code, description, discount_type, discount_value, min_order, max_discount, is_active, expires_at, usage_limit, used_count, payment_method)
    VALUES (?, ?, ?, ?, ?, ?, 1, '2027-12-31', 2000, 0, ?)
  `);
  await insertCoupon.run('UPI10', '10% off up to $3 when you pay with UPI', 'percent', 10, 8, 3, 'ONLINE_UPI');
  await insertCoupon.run('CARD15', '15% off up to $6 on card payments above $15', 'percent', 15, 15, 6, 'ONLINE_CARD');
  await insertCoupon.run('CASH2', 'Flat $2 off when you pay cash on delivery ($10+)', 'flat', 2, 10, 2, 'COD');

  // Ratings already given on orders become reviews
  const rated = await db.prepare(`
    SELECT o.id, o.restaurant_id, o.customer_id, o.rating_given, o.review_text, u.name
    FROM orders o JOIN users u ON u.id = o.customer_id
    WHERE o.rating_given IS NOT NULL AND NOT EXISTS (SELECT 1 FROM reviews v WHERE v.order_id = o.id)
  `).all();
  const insertReview = db.prepare(`
    INSERT INTO reviews (restaurant_id, customer_id, order_id, reviewer_name, rating, comment, owner_reply, replied_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const o of rated) {
    await insertReview.run(o.restaurant_id, o.customer_id, o.id, o.name, o.rating_given, o.review_text || '', '', null);
  }

  // Sample reviews from other diners, so the review screens are not empty in a demo
  const samples = {
    'Spice & Ember Kitchen': [
      ['Priya N.', 5, 'The biryani was properly spicy and still hot when it arrived.', 'Thank you Priya! We pack the biryani sealed to keep the heat in.'],
      ['Rahul K.', 4, 'Great flavours. Portions are generous, delivery took a little longer than quoted.', '']
    ],
    'GreenBowl NutriLab': [
      ['Sneha R.', 5, 'Fresh, filling and the allergen labels made ordering stress free.', ''],
      ['Arjun M.', 4, 'Loved the chickpea bowl. Dressing could be a bit lighter.', 'Thanks Arjun, noted. You can ask for dressing on the side.']
    ],
    'Napoli Woodfire & Craft': [
      ['Fatima S.', 5, 'Crisp base, proper char on the crust. Best pizza on the app.', ''],
      ['Karthik V.', 4, 'Tiramisu was lovely. Pizza arrived slightly warm rather than hot.', '']
    ],
    'Dosa Darbar': [
      ['Lakshmi B.', 5, 'Tastes like home. The dosa stayed crisp all the way.', 'Happy to hear that, Lakshmi!'],
      ['Vikram S.', 5, 'Filter coffee and ghee podi idli, perfect breakfast order.', '']
    ],
    'Burger Barn': [
      ['Ishaan P.', 4, 'Juicy smash burger and really good peri peri fries.', ''],
      ['Neha D.', 4, 'The veg burger was better than I expected. Shake was thick, just how I like it.', '']
    ],
    'Wok & Roll': [
      ['Rohan G.', 4, 'Hakka noodles had real wok flavour. Momos were soft and fresh.', ''],
      ['Divya T.', 5, 'Schezwan fried rice is excellent, very spicy.', 'Thanks Divya!']
    ],
    'Sweet Tooth Studio': [
      ['Ananya C.', 5, 'The brownie was fudgy and gooey. Arrived beautifully packed.', ''],
      ['Manoj R.', 5, 'Red velvet slice was soft and not too sweet.', '']
    ]
  };
  const findRest = db.prepare('SELECT id FROM restaurants WHERE name = ?');
  const hasSamples = db.prepare('SELECT COUNT(*) AS n FROM reviews WHERE restaurant_id = ? AND customer_id IS NULL');
  for (const [name, list] of Object.entries(samples)) {
    const rest = await findRest.get(name);
    if (!rest || Number((await hasSamples.get(rest.id)).n) > 0) continue;
    for (const [who, stars, text, reply] of list) {
      await insertReview.run(rest.id, null, null, who, stars, text, reply, reply ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null);
    }
  }

  // Keep each restaurant's displayed rating in line with its reviews
  await db.exec(`
    UPDATE restaurants
    SET rating = ROUND((SELECT AVG(rating) FROM reviews v WHERE v.restaurant_id = restaurants.id), 1)
    WHERE EXISTS (SELECT 1 FROM reviews v WHERE v.restaurant_id = restaurants.id)
  `);
}

// Allow running directly via `node src/db/seed.js`
const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(currentFile)) {
  if (fs.existsSync('.env')) loadEnvFile();
  const db = await openDatabase();
  const res = await seedDatabase(db);
  console.log('Seed result:', res);
  await db.close();
}
