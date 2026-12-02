# TasteBox — Transparent & Allergen-Aware Food Delivery System

A full-stack food ordering and restaurant management web application built from the uploaded UML Use-Case diagrams, engineered to overcome key real-world limitations of existing food delivery platforms.

## Tech Stack
- **Backend**: Node.js (`>=22`, tested on v24.18.0) using built-in `node:http`, `node:crypto`, and `node:test`, with the `pg` driver for PostgreSQL.
- **Frontend**: Responsive HTML5 + CSS3 + ES Module JavaScript SPA (`public/`) with role-based workspaces for Customer, Restaurant Owner, and Admin.
- **Database**: PostgreSQL on Supabase. Apply [`supabase-schema.sql`](./supabase-schema.sql) once in the Supabase SQL Editor; demo data is seeded at startup in development.

## Quick Start in VS Code
1. Create a Supabase project and run the complete [`supabase-schema.sql`](./supabase-schema.sql) script in its SQL Editor.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` to the Supabase Session pooler connection string. Keep the password private; never commit `.env`.
3. Open the extracted `tastebox-food-delivery` folder in **VS Code**.
4. Install dependencies, then run the server:
   ```bash
   npm install
   node src/server.js
   ```
5. Open **http://localhost:3000** in your browser.
6. To run the automated test suite (uses an isolated in-memory SQLite database only for tests):
   ```bash
   npm test
   ```
   *(Note: On Windows PowerShell, `node ...` works directly even if `npm.ps1` script execution is restricted; if using npm, use `npm.cmd start` or `npm.cmd test`.)*

## Login Screen, Currencies & Devices
- **Login screen**: after the loading screen, anyone who is not signed in sees a full-page login. It has *Sign in* and *Create account* tabs, a show/hide password button, plain-language error messages, and no demo-account shortcuts. Accounts can be created as Customer or Restaurant; admin accounts are set up by TasteBox staff. A small "Look around without signing in" link keeps guest browsing.
- **Currencies**: USD, INR, EUR, GBP, AED, AUD, CAD, SGD and JPY, chosen from the *Currency* menu on the login screen and in the header. The choice is remembered on the device. Prices are stored and charged in USD; the menu only changes how amounts are *shown*. The rates are approximate and live in `public/currency.js` (edit `rate` to update them). Restaurant and admin forms enter amounts in USD and are labelled that way.
- **All devices**: layouts adapt from phones to desktops (tabs scroll sideways on small screens, 16px form fields so phones do not zoom, 44px tap targets on touch screens, notch-safe spacing).

## Payments, Offers, Reviews & Restaurant Tools
- **Payment gateway (demo)**: checkout has three methods. *UPI* (UPI ID check, one-tap app endings), *Card* (number with Luhn check and brand detection, name, expiry and CVV are all validated; only the last 4 digits are kept) and *Cash on delivery*. A processing screen then shows a success or declined result. Test card `4111 1111 1111 1111` (any future expiry, any CVV); `4000 0000 0000 0002` and UPI `fail@upi` are declined. No real money moves.
- **Offers**: `WELCOME50`, `TASTE20`, `FLAT4`, `FREEDEL` work on any payment; `UPI10`, `CARD15` and `CASH2` only work with their payment method. See them on Home, on the Offers tab and inside checkout. Admins choose "Works with" when creating an offer.
- **Quick cart**: after adding a dish, a bar appears above the bottom menu; tap it for a cart drawer with quantity buttons and checkout. Dish cards also switch to − / + once in the cart.
- **Cancel order**: *Orders* shows a *Cancel order* button until the kitchen starts cooking (with reasons and a refund note). The restaurant sees it under *Cancelled* with the reason, gets a pop-up, and the Orders badge updates.
- **Reviews**: customers rate delivered orders (stars + comment), anyone can read a restaurant's reviews from its rating, and restaurants reply from the *Reviews* tab. Some sample reviews are seeded for the demo.
- **Restaurant side**: *Add new dish* button (dish form with category, diet labels, allergens, optional photo link), Edit, Sold out / Restock, Delete, and *Add restaurant*.
- **Food pictures**: every dish has a picture. Dishes without a photo link get a drawn illustration chosen by dish type (`public/foodart.js`). Restaurants can paste an https photo link to show a real photo.
- **More food**: 7 restaurants and 60+ dishes (new: Dosa Darbar, Burger Barn, Wok & Roll, Sweet Tooth Studio).
- **Layout**: a bottom navigation bar on every screen size (different tabs for customers, restaurants and admins) and a cleaner, calmer look (`public/clean.css`).

## Development Seed Accounts
These accounts are created by the development seed for local testing only. The deployed login screen does not provide demo shortcuts, and production passwords are rotated separately.
| Role | Email | Password |
| :--- | :--- | :--- |
| **Customer** | `customer@tastebox.app` | `Customer@123` |
| **Restaurant Owner** | `owner@tastebox.app` | `Owner@123` |
| **Admin** | `admin@tastebox.app` | `Admin@123` |

## Active Promo Codes for Testing
- `WELCOME50` — 50% off up to $8 (min order $10)
- `TASTE20` — 20% off up to $5 (min order $8)
- `FLAT4` — Flat $4 off (min order $12)
- `FREEDEL` — Free delivery (min order $6)
- `EXPIRED10` — Intentionally expired coupon to test validation error handling

## Project Structure
```
tastebox-food-delivery/
├── .vscode/                  # VS Code launch, task, and editor configs
├── public/                   # Frontend SPA (index.html, styles.css, app.js, currency.js)
├── supabase-schema.sql       # PostgreSQL schema, indexes, and RLS settings
├── src/
│   ├── app.js                # HTTP server factory + security headers + static serving
│   ├── server.js             # Entry point & graceful shutdown
│   ├── db/
│   │   ├── database.js       # PostgreSQL pool and transaction helper
│   │   └── seed.js           # Demo users, restaurants, menus, coupons, orders
│   ├── routes/
│   │   └── api.js            # REST endpoints (register also saves the delivery address) with RBAC & audit logging
│   ├── services/
│   │   ├── orderService.js   # Atomic checkout, payment verification, state machine
│   │   └── pricingService.js # Transparent billing, coupons, taste/allergen matching
│   └── utils/
│       └── security.js       # PBKDF2 hashing, HMAC-SHA256 cookies, rate limiter
├── tests/
│   └── system.test.js        # Automated functional, security, reliability & perf tests
├── SYSTEM_EVALUATION_REPORT.md
└── package.json
```


## Production Security & Deployment

**Session secret** – there is no built-in default any more. In production (`NODE_ENV=production`) the server refuses to start unless `TASTEBOX_SECRET` is set to a random string of 32+ characters (placeholders and the old default are rejected). In development a random secret is generated once and kept in `data/.dev-session-secret`.
```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

**Cookies** – `HttpOnly`, `SameSite=Lax` (or `Strict` via `COOKIE_SAMESITE`), `Path=/`. In production they are also `Secure` and use the `__Host-` prefix, so browsers only send them over HTTPS.

**Startup checks (production)** – strong secret, Secure cookies, valid `PORT`, and `DATABASE_URL`. Demo accounts are **disabled** in production; the first admin is created from `ADMIN_EMAIL` / `ADMIN_PASSWORD` (12+ chars, upper + lower + digit). Set `ALLOW_DEMO_DATA=true` only for a classroom demo.

**Database access** – the schema enables Row Level Security without public policies. The Node server connects using the private `DATABASE_URL`; never expose the database password or place it in `public/`. Existing SQLite data is not automatically copied; export and migrate it separately before switching production traffic.

**Other hardening** – HSTS in production, stricter CSP (`frame-ancestors 'none'`, `object-src 'none'`), Permissions-Policy, HTTP→HTTPS redirect and trusted client IPs only when `TRUST_PROXY=true`, safer path/cookie parsing.

Copy `.env.example` for the full list of settings. Run tests with `node --test tests/*.test.js`.

## Premium Responsive UI
`public/premium.css` and `public/ui-enhance.js` add: glass header and floating dock navigation (desktop) / tab bar (phone), bottom-sheet dialogs on phones, 2 / 3 / 4-column dish grids for phone / tablet / desktop, richer food cards (hover zoom, animated wishlist heart), loading skeletons, scroll-reveal animations, button spinners and reduced-motion support.
