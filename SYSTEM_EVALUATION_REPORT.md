# System Implementation & Evaluation Report — TasteBox Food Delivery System

## 1. Use-Case Diagram Traceability Matrix
Every actor and use case from the two uploaded UML Use-Case diagrams is implemented end-to-end across the database, REST API, and frontend UI:

| Actor | Diagram Use Case | Implemented Endpoints & UI Capabilities |
| :--- | :--- | :--- |
| **Customer** | Register / Login (`register`, `authenticate user`) | `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` + Login/Register Modal |
| **Customer** | Preference Food / Taste | `GET/PUT /api/preferences` — spice level, dietary tags, allergen exclusions, favorite cuisines, max budget, Taste Match % |
| **Customer** | Browse / Search Food | `GET /api/restaurants`, `GET /api/menu` — keyword search, cuisine/spice/diet filters, allergen-safe toggle, sorting |
| **Customer** | Add to Cart / Wishlist | `GET/POST /api/wishlist/toggle`, `GET/POST/PATCH/DELETE /api/cart` with single-restaurant integrity check |
| **Customer** | Enter Delivery Address / Current or Saved | `GET/POST/DELETE /api/addresses`, plus checkout modes `SAVED`, `CURRENT_GPS` (Browser Geolocation), and `MANUAL` |
| **Customer** | Place Order | `POST /api/orders` — atomic PostgreSQL transaction validating stock, restaurant open state, coupon, and address |
| **Customer & Payment** | Make Payment & Use Coupons (`verify payment`, `online payment`, `cash on delivery`) | `POST /api/coupons/validate`, `POST /api/payments/verify` — UPI, Card, and COD verification + idempotency key protection |
| **Customer** | Track Order & Order Status (`view order status`) | `GET /api/orders`, `GET /api/orders/:id` — live polling stepper + immutable `order_status_history` timeline |
| **Customer** | Cancel Order | `POST /api/orders/:id/cancel` — grace-window cancellation (`PLACED`/`CONFIRMED`) with automatic stock restoration and online refund |
| **Customer** | Receive Food | `POST /api/orders/:id/receive` — customer delivery receipt confirmation + 1–5★ rating & review |
| **Restaurant Owner** | Add Restaurant & Add Items / Manage Menu | `POST /api/owner/restaurants`, `PATCH /api/owner/restaurants/:id`, `POST /api/owner/restaurants/:id/items`, `PATCH/DELETE /api/owner/items/:id` |
| **Restaurant Owner** | View Orders, Accept / Reject, Order Status | `GET /api/owner/orders`, `POST /api/owner/orders/:id/decision`, `POST /api/owner/orders/:id/status` |
| **Admin** | Manage Restaurants | `GET /api/admin/restaurants`, `PATCH /api/admin/restaurants/:id/approval` (`pending`, `approved`, `suspended`) |
| **Admin** | Manage Users | `GET /api/admin/users`, `PATCH /api/admin/users/:id` (role management & instant active/suspended enforcement) |

---

## 2. Overcoming Current Market Limitations
1. **Hidden Junk Fees & Inflated Menus ("Dark Patterns")**:
   - *Market Problem*: Platforms add undisclosed "platform/handling/surge" fees and inflate dish prices 20–40% above dine-in rates.
   - *TasteBox Solution*: Itemized billing explicitly displays **\$0.00 hidden fees**, exact 5% tax, exact delivery fee, and `menu_parity_verified` badges.
2. **Allergen & Dietary Blindness**:
   - *Market Problem*: Allergens are buried in text descriptions, risking severe health incidents.
   - *TasteBox Solution*: Customer allergen exclusions (`Peanuts`, `Dairy`, `Gluten`, etc.) compute live warnings, filter unsafe dishes (`safe_only=true`), and automatically inject a prominent **Kitchen Allergen Alert** banner on the Restaurant Owner's order ticket.
3. **Payment Dropouts & Double Charging**:
   - *Market Problem*: Network retries or double-clicks can create duplicate orders and double charges.
   - *TasteBox Solution*: `idempotency_key` enforcement on `orders` returns the deduplicated order safely without charging twice. Declined payments (`fail@upi` / card ending `0000`) fail cleanly before stock or cart changes commit.
4. **Exploitative Restaurant Commissions (25–35%)**:
   - *Solution*: Transparent flat **5% fair platform fee** calculated per order and visible in Owner & Admin dashboards.
5. **Ambiguous Cancellations & Unverified Delivery Completion**:
   - *Solution*: Strict finite-state machine (`PLACED -> CONFIRMED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED`), automatic online `REFUNDED` status on rejection/cancellation, and explicit customer **"Receive Food"** confirmation.

---

## 3. Systematic Engineering Assessment

### A. Functionality
- All 4 actors (Customer, Restaurant Owner, Admin, Payment) and all 15+ use cases are operational and verified via automated integration tests (`tests/system.test.js`).

### B. Performance
- Built on non-blocking Node.js HTTP + Supabase PostgreSQL via the `pg` connection pool, with indexed foreign keys `idx_menu_restaurant`, `idx_orders_customer`, `idx_orders_restaurant`, `idx_orders_status`.
- Live telemetry (`/api/health` and Admin Overview) tracks request count and average API latency. Verified to handle 25 concurrent catalog requests cleanly in well under 1 second.

### C. Usability
- Responsive single-page interface with clear visual hierarchy, role-specific navigation tabs, 1-click evaluator demo logins, real-time order progress stepper, and non-blocking toast notifications.

### D. Reliability & Transaction Data Integrity
- Multi-step checkout (`cart -> stock check -> stock deduction -> coupon usage increment -> order creation -> payment record -> status history -> cart clear`) runs inside a PostgreSQL transaction on one pooled connection with automatic `ROLLBACK` on any failure.
- Order cancellations and owner rejections atomically restore `menu_items.stock_qty` and transition verified online payments to `REFUNDED`.

### E. Security
- **Password Security**: Per-user 16-byte random salt + PBKDF2-SHA512 (120,000 iterations) + constant-time `crypto.timingSafeEqual`.
- **Session & Cookie Security**: HMAC-SHA256 signed `HttpOnly; SameSite=Lax` cookies; suspended users are re-checked against PostgreSQL on every authenticated request.
- **Authorization (RBAC)**: Server-side role checks prevent privilege escalation during registration (`role` forced to `customer` or `owner`, never `admin`) and restrict Owner/Admin endpoints.
- **Injection & XSS Prevention**: 100% parameterized SQL statements; frontend escapes all dynamic text (`esc()`) and enforces `Content-Security-Policy`, `X-Frame-Options: DENY`, and `X-Content-Type-Options: nosniff`.
- **Rate Limiting & Audit Trail**: Sliding-window rate limiter on `/api/auth/login` and `/api/auth/register` plus persistent `audit_logs`.

### F. Identified Limitations & Future Enhancements
1. **Simulated Payment Gateway & Rider GPS**: Uses a deterministic gateway simulator (`fail@upi` / `0000` card test hooks) and browser Geolocation rather than live Stripe/Razorpay webhooks or WebSocket rider telemetry.
2. **Database Operations**: Supabase PostgreSQL is shared across server instances; the in-memory SQLite adapter is retained only for automated tests. The in-memory rate limiter remains process-local and would need Redis for clustered deployments.
3. **In-Memory Rate Limiter**: Resets on server restart; production clustering would back rate limits with Redis.
