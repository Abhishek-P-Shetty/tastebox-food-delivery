import {
  CURRENCIES,
  conversionNote,
  formatMoney,
  getCurrencyCode,
  localizeDollarText,
  setCurrency
} from '/currency.js';
import { dishPicture } from '/foodart.js';

const state = {
  user: null,
  guest: false,
  preferences: null,
  activeTab: 'browse',
  restaurants: [],
  menuItems: [],
  wishlistIds: new Set(),
  cart: { items: [], totals: null },
  addresses: [],
  coupons: [],
  orders: [],
  ownerRestaurants: [],
  ownerOrders: [],
  adminOverview: null,
  adminUsers: [],
  adminRestaurants: [],
  adminLogs: [],
  filters: {
    q: '',
    cuisine: 'all',
    spice: 'all',
    dietary: 'all',
    safeOnly: false,
    sort: 'match',
    restaurant: 'all'
  },
  orderTab: 'active',
  ownerTab: null,
  checkout: {
    deliveryMode: 'SAVED',
    addressId: null,
    customAddress: { label: 'Custom', street: '', city: '', postal_code: '', landmark: '', latitude: null, longitude: null },
    paymentMethod: 'ONLINE_UPI',
    upi_id: '',
    card_number: '',
    card_name: '',
    card_expiry: '',
    card_cvv: '',
    couponCode: '',
    customerNotes: '',
    idempotencyKey: generateIdempotencyKey()
  }
};

let pollTimer = null;

// ---------------- Theme (Light / Dark Mode) ----------------
function applyTheme(theme) {
  const mode = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', mode);
  try {
    localStorage.setItem('tastebox_theme', mode);
  } catch {
    // Ignore storage restriction
  }
  document.querySelectorAll('.js-theme-icon').forEach((el) => {
    el.textContent = mode === 'dark' ? '☀️' : '🌙';
  });
  document.querySelectorAll('.js-theme-label').forEach((el) => {
    el.textContent = mode === 'dark' ? 'Light' : 'Dark';
  });
}

function initTheme() {
  let saved = null;
  try {
    saved = localStorage.getItem('tastebox_theme');
  } catch {
    saved = null;
  }
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyTheme(saved || (prefersDark ? 'dark' : 'light'));

  document.querySelectorAll('.js-theme-toggle').forEach((btn) => {
    btn.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') || 'light';
      applyTheme(current === 'dark' ? 'light' : 'dark');
    });
  });
}

function generateIdempotencyKey() {
  return `idem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Prices are stored in US dollars; money() shows them in the currency the person picked.
function money(val) {
  return formatMoney(val);
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = localizeDollarText(message);
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4000);
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const res = await fetch(path, {
    ...options,
    headers,
    credentials: 'same-origin'
  });
  const data = await res.json().catch(() => ({ ok: false, error: { message: 'Invalid server response' } }));
  if (!res.ok || data.ok === false) {
    const err = new Error(localizeDollarText(data.error?.message || data.reason || `Request failed (${res.status})`));
    err.code = data.error?.code || 'API_ERROR';
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------------- Login screen & Session ----------------
const LOGIN_COPY = {
  login: { title: 'Welcome back', sub: 'Sign in to order food, or create a free account.' },
  register: { title: 'Create your account', sub: 'It takes about a minute. No payment details needed.' }
};

function setAuthMessage(text = '', type = 'error') {
  const el = document.getElementById('authMessage');
  if (!el) return;
  el.textContent = localizeDollarText(text);
  el.className = text ? `form-msg ${type}` : 'form-msg';
}

function setAppInert(inert) {
  document.querySelectorAll('header.topbar, .trust-banner, #mainView, footer.footer').forEach((el) => {
    el.inert = inert;
  });
}

function isLoginOpen() {
  return !document.getElementById('loginScreen').classList.contains('hidden');
}

function openAuthModal(mode = 'login', message = '') {
  const screen = document.getElementById('loginScreen');
  screen.classList.remove('hidden');
  document.body.classList.add('auth-open');
  setAppInert(true);
  switchAuthTab(mode);
  setAuthMessage(message, 'info');
  screen.scrollTop = 0;
  // Only focus automatically on devices with a real keyboard, so phones don't pop the keyboard open.
  if (window.matchMedia && window.matchMedia('(pointer: fine)').matches) {
    const first = screen.querySelector(mode === 'register' ? '#registerForm input[name="name"]' : '#loginForm input[name="email"]');
    if (first) setTimeout(() => first.focus(), 50);
  }
}

function closeAuthModal() {
  document.getElementById('loginScreen').classList.add('hidden');
  document.body.classList.remove('auth-open');
  setAppInert(false);
  setAuthMessage('');
}

function switchAuthTab(mode) {
  const isRegister = mode === 'register';
  document.getElementById('loginForm').classList.toggle('hidden', isRegister);
  document.getElementById('registerForm').classList.toggle('hidden', !isRegister);
  document.getElementById('demoBlock').classList.toggle('hidden', isRegister);

  const tabLogin = document.getElementById('tabLoginBtn');
  const tabReg = document.getElementById('tabRegisterBtn');
  tabLogin.classList.toggle('active', !isRegister);
  tabReg.classList.toggle('active', isRegister);
  tabLogin.setAttribute('aria-selected', String(!isRegister));
  tabReg.setAttribute('aria-selected', String(isRegister));

  const copy = LOGIN_COPY[isRegister ? 'register' : 'login'];
  document.getElementById('loginTitle').textContent = copy.title;
  document.getElementById('loginSub').textContent = copy.sub;
  setAuthMessage('');
}

/** Run a sign-in / sign-up request with a clear busy state and friendly inline errors. */
async function submitAuth(form, busyLabel, request, welcome) {
  const btn = form.querySelector('button[type="submit"]');
  const idleLabel = btn.textContent;
  btn.disabled = true;
  btn.textContent = busyLabel;
  setAuthMessage('');
  try {
    await request();
    await refreshSession();
    await refreshCustomerCounters();
    state.guest = false;
    closeAuthModal();
    form.reset();
    showToast(welcome(state.user), 'success');
    await renderAll();
    window.scrollTo(0, 0);
  } catch (err) {
    setAuthMessage(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = idleLabel;
  }
}

function signIn(email, password) {
  return api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
}

function wireLoginScreen() {
  document.getElementById('tabLoginBtn').addEventListener('click', () => switchAuthTab('login'));
  document.getElementById('tabRegisterBtn').addEventListener('click', () => switchAuthTab('register'));

  document.getElementById('guestBtn').addEventListener('click', async () => {
    state.guest = true;
    state.activeTab = 'browse';
    closeAuthModal();
    await renderAll();
  });

  // Show / hide password
  document.querySelectorAll('[data-pw-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = btn.parentElement.querySelector('input');
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Hide' : 'Show';
      btn.setAttribute('aria-pressed', String(show));
    });
  });

  // Restaurant owners don't need a delivery address
  document.querySelectorAll('#registerForm input[name="role"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      const isOwner = document.querySelector('#registerForm input[name="role"]:checked').value === 'owner';
      document.getElementById('addressField').classList.toggle('hidden', isOwner);
    });
  });

  // Demo accounts
  document.querySelectorAll('[data-demo-email]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const form = document.getElementById('loginForm');
      await submitAuth(
        form,
        'Signing in…',
        () => signIn(btn.dataset.demoEmail, btn.dataset.demoPass),
        (u) => `Signed in as ${u.name} (${u.role})`
      );
    });
  });

  document.getElementById('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const fd = new FormData(form);
    const email = String(fd.get('email') || '').trim();
    const password = String(fd.get('password') || '');
    if (!email) return setAuthMessage('Please type your email address.');
    if (!password) return setAuthMessage('Please type your password.');
    await submitAuth(form, 'Signing in…', () => signIn(email, password), (u) => `Welcome back, ${u.name}!`);
  });

  document.getElementById('registerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const fd = new FormData(form);
    const role = fd.get('role') === 'owner' ? 'owner' : 'customer';
    const name = String(fd.get('name') || '').trim();
    const email = String(fd.get('email') || '').trim();
    const address = String(fd.get('address') || '').trim();
    const password = String(fd.get('password') || '');

    if (name.length < 2) return setAuthMessage('Please type your name (at least 2 letters).');
    if (!/^\S+@\S+\.\S+$/.test(email)) return setAuthMessage('Please type a valid email address, like you@example.com.');
    if (role === 'customer' && address.length < 5) {
      return setAuthMessage('Please add your delivery address so we know where to bring your food.');
    }
    if (password.length < 6) return setAuthMessage('Your password needs at least 6 characters.');

    await submitAuth(
      form,
      'Creating account…',
      () =>
        api('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({
            name,
            email,
            phone: String(fd.get('phone') || '').trim(),
            address: role === 'customer' ? address : '',
            role,
            password
          })
        }),
      (u) => `Account created. Welcome, ${u.name}!`
    );
  });
}

// ---------------- Currency pickers ----------------
function setupCurrencyPickers() {
  const selects = document.querySelectorAll('[data-currency-select]');
  const symbolOf = (code) => {
    try {
      return new Intl.NumberFormat('en', { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' })
        .formatToParts(0)
        .find((p) => p.type === 'currency').value;
    } catch {
      return code;
    }
  };
  const options = CURRENCIES.map((c) => `<option value="${c.code}" title="${esc(c.name)}">${c.code} (${esc(symbolOf(c.code))})</option>`).join('');
  selects.forEach((sel) => {
    sel.innerHTML = options;
    sel.value = getCurrencyCode();
    sel.addEventListener('change', async () => {
      setCurrency(sel.value);
      selects.forEach((other) => {
        other.value = getCurrencyCode();
      });
      // Redraw the page so every price uses the new currency.
      if (!isLoginOpen()) await renderAll();
    });
  });
}

async function refreshSession() {
  const data = await api('/api/auth/me');
  state.user = data.user;
  state.preferences = data.preferences;

  if (state.user) {
    if (state.user.role === 'owner' && !['owner-orders', 'owner-menu', 'owner-reviews', 'browse'].includes(state.activeTab)) {
      state.activeTab = 'owner-orders';
    } else if (state.user.role === 'admin' && !['admin-overview', 'admin-restaurants', 'admin-users', 'admin-logs'].includes(state.activeTab)) {
      state.activeTab = 'admin-overview';
    } else if (state.user.role === 'customer' && (state.activeTab.startsWith('owner-') || state.activeTab.startsWith('admin-'))) {
      state.activeTab = 'browse';
    }
  } else {
    if (!['browse', 'offers'].includes(state.activeTab)) state.activeTab = 'browse';
  }
}

async function refreshCustomerCounters() {
  if (!state.user) {
    state.cart = { items: [], totals: null };
    state.wishlistIds = new Set();
    return;
  }
  if (state.user.role === 'owner') {
    try {
      await loadOwnerOrders();
    } catch {
      // The badge simply stays empty
    }
    return;
  }
  if (state.user.role !== 'customer') return;
  try {
    const [cartData, wishData, addrData, orderData] = await Promise.all([
      api(`/api/cart?coupon=${encodeURIComponent(state.checkout.couponCode || '')}&pay=${state.checkout.paymentMethod}`),
      api('/api/wishlist'),
      api('/api/addresses'),
      api('/api/orders')
    ]);
    state.cart = { items: cartData.items, totals: cartData.totals };
    state.wishlistIds = new Set(wishData.items.map((i) => i.id));
    state.addresses = addrData.addresses;
    state.orders = orderData.orders;
    if (!state.checkout.addressId && state.addresses.length > 0) {
      const def = state.addresses.find((a) => a.is_default) || state.addresses[0];
      state.checkout.addressId = def.id;
    }
  } catch {
    // Transient error: keep what we had
  }
}

// ---------------- Icons, dialogs and small helpers ----------------
const ICONS = {
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>',
  tag: '<path d="M20.6 13.4l-7.2 7.2a2 2 0 01-2.8 0L3 13V3h10l7.6 7.6a2 2 0 010 2.8z"/><circle cx="7.5" cy="7.5" r="1.2"/>',
  cart: '<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.7 11.4a2 2 0 002 1.6h8a2 2 0 002-1.5L21 7H6"/>',
  receipt: '<path d="M6 2h12v20l-3-2-3 2-3-2-3 2z"/><path d="M9 7h6M9 11h6"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
  book: '<path d="M4 4h12a4 4 0 014 4v12H8a4 4 0 01-4-4z"/><path d="M8 8h8M8 12h8"/>',
  star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
  store: '<path d="M3 9l1.5-5h15L21 9"/><path d="M3 9a3 3 0 006 0 3 3 0 006 0 3 3 0 006 0"/><path d="M5 12v8h14v-8"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2 20c0-3.5 3-5.5 7-5.5s7 2 7 5.5"/><path d="M17 4.5a3.5 3.5 0 010 7M18 15c2.5.5 4 2.2 4 5"/>',
  ticket: '<path d="M3 8a2 2 0 002-2h14a2 2 0 002 2v2a2 2 0 000 4v2a2 2 0 00-2 2H5a2 2 0 00-2-2v-2a2 2 0 000-4z"/>',
  bell: '<path d="M18 8a6 6 0 10-12 0c0 7-3 8-3 8h18s-3-1-3-8"/><path d="M13.7 20a2 2 0 01-3.4 0"/>',
  heart: '<path d="M20.8 5.6a5 5 0 00-7.1 0L12 7.3l-1.7-1.7a5 5 0 00-7.1 7.1l1.7 1.7L12 21l7.1-6.6 1.7-1.7a5 5 0 000-7.1z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  login: '<path d="M15 3h4a2 2 0 012 2v14a2 2 0 01-2 2h-4"/><path d="M10 17l5-5-5-5M15 12H3"/>'
};

function icon(name) {
  return `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

function starsHtml(value) {
  const n = Math.max(0, Math.min(5, Math.round(Number(value) || 0)));
  return `<span class="stars" role="img" aria-label="${n} out of 5 stars">${'★'.repeat(n)}<span class="stars-off">${'★'.repeat(5 - n)}</span></span>`;
}

function timeAgo(sqlDate) {
  const t = new Date(String(sqlDate).replace(' ', 'T') + 'Z').getTime();
  if (!Number.isFinite(t)) return '';
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  const days = Math.round(hrs / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Open a dialog / bottom sheet / side drawer. Returns a handle with close(). */
function openSheet({ title, body, variant = 'dialog', dismissible = true, onMount, onClose }) {
  const root = document.getElementById('modalRoot');
  const wrap = document.createElement('div');
  wrap.className = 'sheet-backdrop';
  wrap.innerHTML = `
    <div class="sheet sheet-${variant}" role="dialog" aria-modal="true" aria-label="${esc(title)}" tabindex="-1">
      <div class="sheet-head">
        <h2>${esc(title)}</h2>
        ${dismissible ? '<button type="button" class="sheet-close" aria-label="Close">✕</button>' : ''}
      </div>
      <div class="sheet-body">${body}</div>
    </div>`;
  root.appendChild(wrap);
  document.body.classList.add('sheet-open');
  const sheet = wrap.querySelector('.sheet');
  const bodyEl = wrap.querySelector('.sheet-body');
  const previous = document.activeElement;

  function onKey(e) {
    if (e.key === 'Escape' && dismissible && wrap === root.lastElementChild) close();
  }
  function close() {
    if (!wrap.isConnected) return;
    wrap.remove();
    document.removeEventListener('keydown', onKey);
    if (!root.children.length) document.body.classList.remove('sheet-open');
    if (previous && previous.focus) previous.focus();
    if (onClose) onClose();
  }
  const handle = {
    el: sheet,
    body: bodyEl,
    close,
    setBody(html) {
      bodyEl.innerHTML = html;
    },
    setTitle(text) {
      sheet.querySelector('.sheet-head h2').textContent = text;
    }
  };
  document.addEventListener('keydown', onKey);
  wrap.addEventListener('mousedown', (e) => {
    if (e.target === wrap && dismissible) close();
  });
  wrap.querySelector('.sheet-close')?.addEventListener('click', close);
  if (onMount) onMount(handle);
  sheet.focus();
  return handle;
}

/** Friendly yes / no question (replaces the browser's confirm box). */
function confirmDialog({ title, message, confirmLabel = 'Yes', cancelLabel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    openSheet({
      title,
      body: `<p class="sheet-msg">${esc(message)}</p>
        <div class="sheet-actions">
          <button type="button" class="btn btn-outline" data-no>${esc(cancelLabel)}</button>
          <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-yes>${esc(confirmLabel)}</button>
        </div>`,
      onMount(h) {
        h.el.querySelector('[data-yes]').addEventListener('click', () => {
          resolve(true);
          h.close();
        });
        h.el.querySelector('[data-no]').addEventListener('click', () => h.close());
      },
      onClose: () => resolve(false)
    });
  });
}

// Photos that fail to load fall back to the drawn picture
document.addEventListener(
  'error',
  (e) => {
    const img = e.target;
    if (img && img.tagName === 'IMG' && img.dataset.fallback) {
      const holder = img.parentElement;
      if (holder) holder.innerHTML = img.dataset.fallback;
    }
  },
  true
);

// ---------------- Cart helpers (used by the menu, the quick cart and checkout) ----------------
function cartQty(itemId) {
  return state.cart.items.find((i) => i.item_id === itemId)?.quantity || 0;
}

function cartCount() {
  return state.cart.items.reduce((sum, i) => sum + i.quantity, 0);
}

async function afterCartChange() {
  await refreshCustomerCounters();
  renderChrome();
  paintDishActions();
}

async function addToCart(itemId) {
  if (!state.user) {
    openAuthModal('login', 'Please sign in to add food to your cart. A demo account works too.');
    return false;
  }
  if (state.user.role !== 'customer') {
    showToast('Only customer accounts can order food. Use a customer account to try this.', 'info');
    return false;
  }
  try {
    await api('/api/cart', { method: 'POST', body: JSON.stringify({ itemId, quantity: 1 }) });
  } catch (err) {
    if (err.code === 'DIFFERENT_RESTAURANT') {
      const ok = await confirmDialog({
        title: 'Start a new cart?',
        message: `${err.message} Replace your current cart with this dish?`,
        confirmLabel: 'Start new cart'
      });
      if (!ok) return false;
      await api('/api/cart', { method: 'POST', body: JSON.stringify({ itemId, quantity: 1, replaceCart: true }) });
    } else {
      showToast(err.message, 'error');
      return false;
    }
  }
  await afterCartChange();
  bumpMiniCart();
  return true;
}

async function changeCartQty(itemId, qty) {
  try {
    await api(`/api/cart/${itemId}`, { method: 'PATCH', body: JSON.stringify({ quantity: qty }) });
    await afterCartChange();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function bumpMiniCart() {
  const el = document.getElementById('miniCart');
  el.classList.remove('bump');
  void el.offsetWidth;
  el.classList.add('bump');
}

/** Add / quantity buttons on each dish card. */
function dishActionHtml(item) {
  const soldOut = !item.is_available || item.stock_qty <= 0 || !item.is_open;
  if (soldOut) return `<button type="button" class="btn btn-outline btn-sm" disabled>Sold out</button>`;
  const q = cartQty(item.id);
  if (q > 0) {
    return `<div class="qty-stepper" role="group" aria-label="Quantity of ${esc(item.name)}">
      <button type="button" data-dec="${item.id}" aria-label="Remove one">−</button>
      <span aria-live="polite">${q}</span>
      <button type="button" data-inc="${item.id}" aria-label="Add one more">+</button>
    </div>`;
  }
  return `<button type="button" class="btn btn-primary btn-sm" data-add="${item.id}">Add</button>`;
}

function paintDishActions() {
  document.querySelectorAll('[data-action-for]').forEach((slot) => {
    const item = state.menuItems.find((i) => i.id === Number(slot.dataset.actionFor));
    if (item) slot.innerHTML = dishActionHtml(item);
  });
}

// ---------------- Quick cart (bar + drawer) ----------------
function renderMiniCart() {
  const el = document.getElementById('miniCart');
  const count = cartCount();
  const show = state.user?.role === 'customer' && count > 0 && state.activeTab !== 'cart' && !isLoginOpen();
  el.classList.toggle('hidden', !show);
  if (!show) {
    el.innerHTML = '';
    return;
  }
  const items = state.cart.items;
  const subtotal = state.cart.totals?.subtotal ?? items.reduce((s, i) => s + i.price * i.quantity, 0);
  el.innerHTML = `
    <button type="button" class="mini-cart-btn" id="miniCartBtn" aria-label="Open your cart, ${count} item${count === 1 ? '' : 's'}">
      <span class="mini-thumbs">${items.slice(0, 3).map((i) => dishPicture(i, 'mini-thumb')).join('')}</span>
      <span class="mini-info"><strong>${count} item${count === 1 ? '' : 's'} · ${money(subtotal)}</strong><small>${esc(items[0].restaurant_name)}</small></span>
      <span class="mini-go">View cart ›</span>
    </button>`;
  document.getElementById('miniCartBtn').addEventListener('click', openCartDrawer);
}

function drawerBodyHtml() {
  const items = state.cart.items;
  const t = state.cart.totals;
  if (!items.length) return `<p class="sheet-msg">Your cart is empty.</p>`;
  return `
    <div class="drawer-rest">From <strong>${esc(items[0].restaurant_name)}</strong></div>
    <div class="drawer-list">
      ${items
        .map(
          (it) => `
        <div class="drawer-row">
          ${dishPicture(it, 'drawer-thumb')}
          <div class="drawer-name"><strong>${esc(it.name)}</strong><small>${money(it.price)} each</small></div>
          <div class="qty-stepper qty-sm">
            <button type="button" data-d-dec="${it.item_id}" data-q="${it.quantity}" aria-label="Remove one ${esc(it.name)}">−</button>
            <span>${it.quantity}</span>
            <button type="button" data-d-inc="${it.item_id}" data-q="${it.quantity}" aria-label="Add one more ${esc(it.name)}">+</button>
          </div>
          <strong class="drawer-line">${money(it.price * it.quantity)}</strong>
        </div>`
        )
        .join('')}
    </div>
    <div class="drawer-total"><span>Items subtotal</span><strong>${money(t?.subtotal || 0)}</strong></div>
    <p class="muted small">Delivery, tax and offers are shown at checkout.</p>
    <div class="sheet-actions">
      <button type="button" class="btn btn-outline" data-d-clear>Clear cart</button>
      <button type="button" class="btn btn-primary" data-d-checkout>Go to checkout</button>
    </div>`;
}

function openCartDrawer() {
  openSheet({
    title: 'Your cart',
    variant: 'drawer',
    body: drawerBodyHtml(),
    onMount(h) {
      const refresh = async () => {
        const data = await api('/api/cart');
        state.cart = { items: data.items, totals: data.totals };
        renderChrome();
        paintDishActions();
        if (!state.cart.items.length) return h.close();
        h.setBody(drawerBodyHtml());
      };
      h.body.addEventListener('click', async (e) => {
        const dec = e.target.closest('[data-d-dec]');
        const inc = e.target.closest('[data-d-inc]');
        try {
          if (dec) {
            await api(`/api/cart/${dec.dataset.dDec}`, { method: 'PATCH', body: JSON.stringify({ quantity: Number(dec.dataset.q) - 1 }) });
            await refresh();
          } else if (inc) {
            await api(`/api/cart/${inc.dataset.dInc}`, { method: 'PATCH', body: JSON.stringify({ quantity: Number(inc.dataset.q) + 1 }) });
            await refresh();
          } else if (e.target.closest('[data-d-clear]')) {
            await api('/api/cart', { method: 'DELETE' });
            await refresh();
          } else if (e.target.closest('[data-d-checkout]')) {
            h.close();
            navigate('cart');
          }
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }
  });
}

// ---------------- Offers ----------------
const PAY_LABEL = { ONLINE_UPI: 'UPI', ONLINE_CARD: 'Card', COD: 'Cash' };
const PAY_ICON = { ONLINE_UPI: '⚡', ONLINE_CARD: '💳', COD: '💵' };

function offerCardHtml(c, { compact = false } = {}) {
  const applied = state.checkout.couponCode === c.code;
  return `
    <div class="offer-card ${compact ? 'offer-compact' : ''}">
      <div class="offer-top">
        <span class="offer-code">${esc(c.code)}</span>
        <span class="offer-for">${c.payment_method ? `${PAY_ICON[c.payment_method]} ${PAY_LABEL[c.payment_method]} only` : 'Any payment'}</span>
      </div>
      <p class="offer-desc">${esc(localizeDollarText(c.description))}</p>
      <div class="offer-foot">
        <small class="muted">${c.min_order > 0 ? `Min order ${money(c.min_order)} · ` : ''}Valid till ${esc(c.expires_at)}</small>
        <button type="button" class="btn ${applied ? 'btn-success' : 'btn-outline'} btn-sm" data-use-offer="${esc(c.code)}">${applied ? '✓ Selected' : 'Use offer'}</button>
      </div>
    </div>`;
}

function bindOfferButtons(root) {
  root.querySelectorAll('[data-use-offer]').forEach((btn) => {
    btn.addEventListener('click', () => useOffer(btn.dataset.useOffer));
  });
}

async function useOffer(code) {
  if (!state.user) {
    openAuthModal('login', 'Sign in to use offers on your order.');
    return;
  }
  const coupon = state.coupons.find((c) => c.code === code);
  state.checkout.couponCode = code;
  if (coupon?.payment_method) state.checkout.paymentMethod = coupon.payment_method;
  if (cartCount() > 0) {
    showToast(`Offer ${code} selected. Check the total at checkout.`, 'success');
    await navigate('cart');
  } else {
    showToast(`Offer ${code} saved. Add some food to your cart and it will be applied.`, 'success');
    await renderAll();
  }
}

// ---------------- Reviews ----------------
async function openReviews(restaurantId) {
  const data = await api(`/api/restaurants/${restaurantId}/reviews`);
  const maxCount = Math.max(1, ...Object.values(data.distribution));
  openSheet({
    title: data.restaurant.name,
    variant: 'dialog',
    body: `
      <div class="review-summary">
        <div class="review-score"><strong>${Number(data.restaurant.rating).toFixed(1)}</strong>${starsHtml(data.restaurant.rating)}<small>${data.total} review${data.total === 1 ? '' : 's'}</small></div>
        <div class="review-bars">
          ${[5, 4, 3, 2, 1].map((n) => `<div class="bar-row"><span>${n}★</span><div class="bar"><i style="width:${(data.distribution[n] / maxCount) * 100}%"></i></div><span>${data.distribution[n]}</span></div>`).join('')}
        </div>
      </div>
      <div class="review-list">
        ${data.reviews.length
          ? data.reviews.map((r) => reviewItemHtml(r)).join('')
          : '<p class="muted">No reviews yet. Be the first to order and review!</p>'}
      </div>`
  });
}

function reviewItemHtml(r, { withReply = false } = {}) {
  return `
    <article class="review-item">
      <div class="review-head"><strong>${esc(r.reviewer_name)}</strong>${starsHtml(r.rating)}<small class="muted">${esc(timeAgo(r.created_at))}</small></div>
      ${r.comment ? `<p>${esc(r.comment)}</p>` : '<p class="muted">Rated without a comment.</p>'}
      ${r.owner_reply ? `<div class="owner-reply"><strong>Reply from the restaurant</strong><p>${esc(r.owner_reply)}</p></div>` : ''}
      ${withReply ? '' : ''}
    </article>`;
}

function bottomTabsForRole(role) {
  if (role === 'owner') {
    const newOrders = state.ownerOrders.filter((o) => o.status === 'PLACED').length;
    return [
      { id: 'owner-orders', label: 'Orders', icon: 'bell', count: newOrders },
      { id: 'owner-menu', label: 'Menu', icon: 'book' },
      { id: 'owner-reviews', label: 'Reviews', icon: 'star' },
      { id: 'browse', label: 'Storefront', icon: 'store' }
    ];
  }
  if (role === 'admin') {
    return [
      { id: 'admin-overview', label: 'Overview', icon: 'chart' },
      { id: 'admin-restaurants', label: 'Restaurants', icon: 'store' },
      { id: 'admin-users', label: 'Users', icon: 'users' },
      { id: 'admin-logs', label: 'Offers', icon: 'ticket' }
    ];
  }
  if (role === 'customer') {
    const active = state.orders.filter((o) => !['DELIVERED', 'CANCELLED', 'REJECTED'].includes(o.status)).length;
    return [
      { id: 'browse', label: 'Home', icon: 'home' },
      { id: 'offers', label: 'Offers', icon: 'tag' },
      { id: 'cart', label: 'Cart', icon: 'cart', count: cartCount() },
      { id: 'orders', label: 'Orders', icon: 'receipt', count: active },
      { id: 'preferences', label: 'Profile', icon: 'user' }
    ];
  }
  return [
    { id: 'browse', label: 'Home', icon: 'home' },
    { id: 'offers', label: 'Offers', icon: 'tag' },
    { id: 'signin', label: 'Sign in', icon: 'login' }
  ];
}

function renderChrome() {
  const authArea = document.getElementById('authArea');
  const bottomNav = document.getElementById('bottomNav');
  const role = state.user?.role || 'guest';
  document.body.dataset.role = role;

  const tabs = bottomTabsForRole(role);
  bottomNav.innerHTML = tabs
    .map(
      (t) => `
      <button type="button" class="bn-item ${state.activeTab === t.id ? 'active' : ''}" data-tab="${t.id}" ${state.activeTab === t.id ? 'aria-current="page"' : ''}>
        <span class="bn-icon">${icon(t.icon)}${t.count ? `<span class="bn-badge">${t.count > 9 ? '9+' : t.count}</span>` : ''}</span>
        <span class="bn-label">${t.label}</span>
      </button>`
    )
    .join('');
  bottomNav.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.tab === 'signin') openAuthModal('login');
      else navigate(btn.dataset.tab);
    });
  });

  if (state.user) {
    authArea.innerHTML = `
      <div class="user-pill">
        <span class="user-avatar" aria-hidden="true">${esc(state.user.name.trim().charAt(0).toUpperCase())}</span>
        <span class="user-name">${esc(state.user.name)}</span>
        <span class="role-chip">${esc(state.user.role)}</span>
      </div>
      <button class="btn btn-outline btn-sm" id="logoutBtn">Sign out</button>
    `;
    document.getElementById('logoutBtn').addEventListener('click', async () => {
      await api('/api/auth/logout', { method: 'POST' });
      state.user = null;
      state.guest = false;
      state.preferences = null;
      state.activeTab = 'browse';
      state.orders = [];
      state.ownerOrders = [];
      await refreshCustomerCounters();
      await renderAll();
      openAuthModal('login');
      showToast('You have signed out.');
    });
  } else {
    authArea.innerHTML = `
      <button class="btn btn-outline btn-sm" id="openLoginBtn">Sign in</button>
      <button class="btn btn-primary btn-sm" id="openRegBtn">Register</button>
    `;
    document.getElementById('openLoginBtn').addEventListener('click', () => openAuthModal('login'));
    document.getElementById('openRegBtn').addEventListener('click', () => openAuthModal('register'));
  }
  renderMiniCart();
}

async function navigate(tabId) {
  if (!state.user && ['preferences', 'wishlist', 'cart', 'orders'].includes(tabId)) {
    openAuthModal('login', 'Please sign in to use this part of TasteBox. A demo account works too.');
    return;
  }
  state.activeTab = tabId;
  await renderAll();
  window.scrollTo({ top: 0 });
}

// ---------------- Views ----------------
async function renderBrowseView(main) {
  const f = state.filters;
  const params = new URLSearchParams({
    q: f.q,
    cuisine: f.cuisine,
    spice_level: f.spice,
    dietary: f.dietary,
    safe_only: String(f.safeOnly),
    sort: f.sort
  });

  const [restData, menuData, couponData] = await Promise.all([
    api('/api/restaurants'),
    api(`/api/menu?${params.toString()}`),
    api('/api/coupons')
  ]);
  state.restaurants = restData.restaurants;
  state.coupons = couponData.coupons;
  state.menuItems = menuData.items;

  const visibleItems = f.restaurant === 'all'
    ? state.menuItems
    : state.menuItems.filter((it) => String(it.restaurant_id) === String(f.restaurant));
  const chosenRest = state.restaurants.find((r) => String(r.id) === String(f.restaurant));

  const groupMap = new Map();
  for (const it of visibleItems) {
    const key = it.category || 'Other';
    if (!groupMap.has(key)) groupMap.set(key, []);
    groupMap.get(key).push(it);
  }
  const menuGroups = [...groupMap.entries()].map(([name, items]) => ({
    name,
    items,
    slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'other'
  }));

  const cuisines = [...new Set(state.restaurants.map((r) => r.cuisine))];
  const firstName = state.user ? state.user.name.split(' ')[0] : '';
  const allergenNote = state.preferences?.allergens?.length
    ? `Allergen guard is on for: <strong>${esc(state.preferences.allergens.join(', '))}</strong>`
    : 'Honest prices, clear allergen labels and fast delivery.';
  const filtersActive = [f.spice !== 'all', f.dietary !== 'all', f.safeOnly, f.sort !== 'match'].filter(Boolean).length;

  main.innerHTML = `
    <section class="home-head">
      <div>
        <h1>${state.user ? `Hungry, ${esc(firstName)}?` : 'What would you like to eat?'}</h1>
        <p class="muted">${allergenNote}</p>
      </div>
      ${state.user?.role === 'customer' ? `<div class="home-actions">
        <button class="btn btn-outline btn-sm" id="goWishBtn">${icon('heart')} Saved <span class="count-pill">${state.wishlistIds.size}</span></button>
        <button class="btn btn-outline btn-sm" id="goPrefsBtn">Taste &amp; allergies</button>
      </div>` : ''}
    </section>

    <div class="searchbar">
      ${icon('search')}
      <input type="search" id="searchInput" placeholder="Search dishes or restaurants" value="${esc(f.q)}" aria-label="Search dishes or restaurants" />
      <button type="button" class="filter-toggle ${filtersActive ? 'on' : ''}" id="filterToggle" aria-expanded="false" aria-controls="filterPanel">Filters${filtersActive ? ` · ${filtersActive}` : ''}</button>
    </div>

    <div class="filter-panel hidden" id="filterPanel">
      <label><span>Spice</span>
        <select id="spiceFilter">
          <option value="all">Any</option>
          ${['mild', 'medium', 'spicy', 'extra_hot'].map((s) => `<option value="${s}" ${f.spice === s ? 'selected' : ''}>${s.replace('_', ' ')}</option>`).join('')}
        </select>
      </label>
      <label><span>Diet</span>
        <select id="dietFilter">
          <option value="all">Any</option>
          ${['Veg', 'Vegan', 'High-Protein', 'Gluten-Free', 'Halal', 'Keto'].map((d) => `<option value="${d}" ${f.dietary === d ? 'selected' : ''}>${d}</option>`).join('')}
        </select>
      </label>
      <label><span>Sort by</span>
        <select id="sortFilter">
          <option value="match" ${f.sort === 'match' ? 'selected' : ''}>Best taste match</option>
          <option value="price_asc" ${f.sort === 'price_asc' ? 'selected' : ''}>Price: low to high</option>
          <option value="price_desc" ${f.sort === 'price_desc' ? 'selected' : ''}>Price: high to low</option>
          <option value="fast" ${f.sort === 'fast' ? 'selected' : ''}>Fastest</option>
        </select>
      </label>
      <label class="chip-check"><input type="checkbox" id="safeOnlyCheck" ${f.safeOnly ? 'checked' : ''} /><span>Hide dishes with my allergens</span></label>
    </div>

    <div class="chips-row" aria-label="Cuisines">
      <button type="button" class="cuisine-chip ${f.cuisine === 'all' ? 'active' : ''}" data-cuisine="all">All</button>
      ${cuisines.map((c) => `<button type="button" class="cuisine-chip ${f.cuisine === c ? 'active' : ''}" data-cuisine="${esc(c)}">${esc(c)}</button>`).join('')}
    </div>

    ${state.coupons.length ? `
    <div class="section-title"><h2>Offers for you</h2><button type="button" class="link-btn" id="allOffersBtn">See all</button></div>
    <div class="offers-strip">${state.coupons.map((c) => offerCardHtml(c, { compact: true })).join('')}</div>` : ''}

    <div class="section-title"><h2>Restaurants</h2><span class="muted small">${state.restaurants.length} near you</span></div>
    <div class="rest-strip">
      ${state.restaurants.map((r) => `
        <article class="rest-card ${String(f.restaurant) === String(r.id) ? 'selected' : ''} ${r.is_open ? '' : 'is-closed'}">
          <button type="button" class="rest-cover" data-pick-rest="${r.id}" aria-label="Show the menu of ${esc(r.name)}">
            <span class="rest-emoji">${esc(r.image_emoji)}</span>
            <span class="rest-state ${r.is_open ? 'open' : 'closed'}">${r.is_open ? 'Open' : 'Closed'}</span>
          </button>
          <div class="rest-body">
            <div class="rest-name">${esc(r.name)}</div>
            <div class="muted small">${esc(r.cuisine)} · ${esc(r.city)}</div>
            <div class="rest-meta">
              <button type="button" class="rating-pill" data-reviews="${r.id}" aria-label="Read ${r.review_count} reviews of ${esc(r.name)}">★ ${Number(r.rating).toFixed(1)} <small>(${r.review_count})</small></button>
              <span>⏱ ${r.prep_time_mins} min</span>
              <span>🚚 ${money(r.delivery_fee)}</span>
            </div>
          </div>
        </article>`).join('')}
    </div>

    <div class="section-title">
      <h2>${chosenRest ? esc(chosenRest.name) : 'Menu'} <span class="muted small">· ${visibleItems.length} dishes</span></h2>
      ${chosenRest ? '<button type="button" class="link-btn" id="clearRestBtn">Show all restaurants</button>' : ''}
    </div>
    ${visibleItems.length === 0
      ? `<div class="card">No dishes matched. Try clearing a filter or the search.</div>`
      : `
      <nav class="category-nav" id="categoryNav" aria-label="Menu categories">
        ${menuGroups.map((g) => `<button type="button" class="cat-chip" data-jump-cat="${esc(g.slug)}">${esc(g.name)} <span class="cat-count">${g.items.length}</span></button>`).join('')}
      </nav>
      ${menuGroups.map((g) => `
        <section class="menu-section" id="cat-${esc(g.slug)}">
          <h3 class="menu-section-title">${esc(g.name)}</h3>
          <div class="dish-grid">
            ${g.items.map((item) => dishCardHtml(item)).join('')}
          </div>
        </section>`).join('')}`}
  `;

  paintDishActions();
  bindOfferButtons(main);
  bindBrowseEvents(main, chosenRest);
}

function dishCardHtml(item) {
  const inWish = state.wishlistIds.has(item.id);
  const soldOut = !item.is_available || item.stock_qty <= 0 || !item.is_open;
  const showMatch = state.user?.role === 'customer';
  return `
    <article class="dish-card2 ${item.allergen_conflict ? 'allergen-danger' : ''} ${soldOut ? 'is-soldout' : ''}">
      <div class="dish-media">
        ${dishPicture(item)}
        <button type="button" class="wish-btn ${inWish ? 'on' : ''}" data-wish="${item.id}" aria-pressed="${inWish}" aria-label="${inWish ? 'Remove from' : 'Save to'} favourites">${icon('heart')}</button>
        ${showMatch ? `<span class="match-pill">${item.taste_match_score}% match</span>` : ''}
        ${soldOut ? '<span class="soldout-ribbon">Sold out</span>' : ''}
      </div>
      <div class="dish-info">
        <h4 class="dish-title">${esc(item.name)}</h4>
        <div class="muted small">${esc(item.restaurant_name)} · ★ ${Number(item.restaurant_rating).toFixed(1)} · ⏱ ${item.prep_mins} min</div>
        <p class="dish-desc">${esc(item.description)}</p>
        <div class="tags">
          <span class="tag tag-spice">🌶 ${esc(item.spice_level.replace('_', ' '))}</span>
          ${item.dietary_tags.slice(0, 3).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}
        </div>
        ${item.allergen_conflict
          ? `<div class="alert-box alert-danger">⚠️ Contains ${esc(item.conflicting_allergens.join(', '))}</div>`
          : item.allergens.length
          ? `<div class="muted small">Allergens: ${esc(item.allergens.join(', '))}</div>`
          : `<div class="muted small">✅ No common allergens</div>`}
      </div>
      <div class="dish-foot">
        <div class="price">${money(item.price)}</div>
        <div data-action-for="${item.id}"></div>
      </div>
    </article>`;
}

function bindBrowseEvents(main, chosenRest) {
  document.getElementById('goPrefsBtn')?.addEventListener('click', () => navigate('preferences'));
  document.getElementById('goWishBtn')?.addEventListener('click', () => navigate('wishlist'));
  document.getElementById('allOffersBtn')?.addEventListener('click', () => navigate('offers'));
  document.getElementById('clearRestBtn')?.addEventListener('click', () => {
    state.filters.restaurant = 'all';
    renderBrowseView(main);
  });

  const toggle = document.getElementById('filterToggle');
  toggle.addEventListener('click', () => {
    const panel = document.getElementById('filterPanel');
    const open = panel.classList.toggle('hidden') === false;
    toggle.setAttribute('aria-expanded', String(open));
  });

  const searchEl = document.getElementById('searchInput');
  if (state.filters.q && state.searchFocused) {
    searchEl.focus();
    searchEl.setSelectionRange(searchEl.value.length, searchEl.value.length);
  }
  searchEl.addEventListener('input', (e) => {
    state.filters.q = e.target.value;
    state.searchFocused = true;
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(async () => {
      await renderBrowseView(main);
      const el = document.getElementById('searchInput');
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    }, 300);
  });
  searchEl.addEventListener('blur', () => {
    state.searchFocused = false;
  });

  main.querySelectorAll('[data-cuisine]').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.filters.cuisine = chip.dataset.cuisine;
      state.filters.restaurant = 'all';
      renderBrowseView(main);
    });
  });
  main.querySelectorAll('[data-pick-rest]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.pickRest;
      state.filters.restaurant = String(state.filters.restaurant) === id ? 'all' : id;
      renderBrowseView(main).then(() => {
        document.querySelector('.menu-section, .section-title:last-of-type')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  });
  main.querySelectorAll('[data-reviews]').forEach((btn) => {
    btn.addEventListener('click', () => openReviews(btn.dataset.reviews).catch((e) => showToast(e.message, 'error')));
  });
  main.querySelectorAll('[data-jump-cat]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const target = document.getElementById(`cat-${chip.dataset.jumpCat}`);
      if (target) {
        const top = target.getBoundingClientRect().top + window.scrollY - 130;
        window.scrollTo({ top, behavior: 'smooth' });
      }
      main.querySelectorAll('.cat-chip').forEach((c) => c.classList.toggle('active', c === chip));
    });
  });

  const bindSelect = (id, key) =>
    document.getElementById(id).addEventListener('change', (e) => {
      state.filters[key] = e.target.value;
      renderBrowseView(main);
    });
  bindSelect('spiceFilter', 'spice');
  bindSelect('dietFilter', 'dietary');
  bindSelect('sortFilter', 'sort');
  document.getElementById('safeOnlyCheck').addEventListener('change', (e) => {
    state.filters.safeOnly = e.target.checked;
    renderBrowseView(main);
  });

  // One listener handles the heart, Add, + and − buttons on every dish
  main.onclick = async (e) => {
    const add = e.target.closest('[data-add]');
    const inc = e.target.closest('[data-inc]');
    const dec = e.target.closest('[data-dec]');
    const wish = e.target.closest('[data-wish]');
    if (add) {
      add.disabled = true;
      await addToCart(Number(add.dataset.add));
      paintDishActions();
    } else if (inc) {
      const id = Number(inc.dataset.inc);
      await changeCartQty(id, cartQty(id) + 1);
    } else if (dec) {
      const id = Number(dec.dataset.dec);
      await changeCartQty(id, cartQty(id) - 1);
    } else if (wish) {
      if (!state.user) return openAuthModal('login', 'Sign in to save dishes you love.');
      try {
        const res = await api('/api/wishlist/toggle', { method: 'POST', body: JSON.stringify({ itemId: Number(wish.dataset.wish) }) });
        if (res.wishlisted) state.wishlistIds.add(res.itemId);
        else state.wishlistIds.delete(res.itemId);
        wish.classList.toggle('on', res.wishlisted);
        wish.setAttribute('aria-pressed', String(res.wishlisted));
        showToast(res.wishlisted ? 'Saved to favourites.' : 'Removed from favourites.');
      } catch (err) {
        showToast(err.message, 'error');
      }
    }
  };
}

async function renderOffersView(main) {
  const data = await api('/api/coupons');
  state.coupons = data.coupons;
  const byMethod = (m) => state.coupons.filter((c) => c.payment_method === m);
  const general = state.coupons.filter((c) => !c.payment_method);
  const group = (title, hint, list) =>
    list.length
      ? `<section class="offer-group"><h2>${title}</h2><p class="muted small">${hint}</p><div class="offers-grid">${list.map((c) => offerCardHtml(c)).join('')}</div></section>`
      : '';
  main.innerHTML = `
    <section class="home-head">
      <div><h1>Offers</h1><p class="muted">Pick an offer, then choose how you pay at checkout. Some offers only work with one payment method.</p></div>
    </section>
    ${group('On any order', 'Works with every payment method.', general)}
    ${group(`${PAY_ICON.ONLINE_UPI} Pay with UPI`, 'Pay with any UPI app to unlock these.', byMethod('ONLINE_UPI'))}
    ${group(`${PAY_ICON.ONLINE_CARD} Pay with a card`, 'Works with credit and debit cards.', byMethod('ONLINE_CARD'))}
    ${group(`${PAY_ICON.COD} Pay with cash`, 'Pay the rider when your food arrives.', byMethod('COD'))}
    ${state.coupons.length ? '' : '<div class="card">No offers right now. Please check back soon.</div>'}
  `;
  bindOfferButtons(main);
}

async function renderPreferencesView(main) {
  const [prefData, addrData] = await Promise.all([api('/api/preferences'), api('/api/addresses')]);
  state.preferences = prefData.preferences;
  state.addresses = addrData.addresses;
  const p = state.preferences;

  const dietOptions = ['Veg', 'Vegan', 'High-Protein', 'Gluten-Free', 'Halal', 'Keto'];
  const allergenOptions = ['Peanuts', 'Dairy', 'Gluten', 'Soy', 'Sesame', 'Tree Nuts', 'Shellfish'];
  const cuisineOptions = ['Indian', 'Mediterranean', 'Italian', 'Japanese'];

  main.innerHTML = `
    <div class="section-header">
      <div>
        <h1>Taste Preferences &amp; Delivery Addresses</h1>
        <div class="muted">Overcome allergen blindness &amp; save delivery addresses for one-tap checkout.</div>
      </div>
    </div>

    <div class="grid-2">
      <form class="card stack" id="prefsForm">
        <h2 style="margin:0;">🌶️ Preference Food / Taste Profile</h2>
        <label>
          <span>Preferred Spice Level</span>
          <select name="spice_level">
            <option value="mild" ${p.spice_level === 'mild' ? 'selected' : ''}>Mild</option>
            <option value="medium" ${p.spice_level === 'medium' ? 'selected' : ''}>Medium</option>
            <option value="spicy" ${p.spice_level === 'spicy' ? 'selected' : ''}>Spicy</option>
            <option value="extra_hot" ${p.spice_level === 'extra_hot' ? 'selected' : ''}>Extra Hot</option>
          </select>
        </label>

        <div>
          <div style="font-size:13px; font-weight:600; margin-bottom:6px;">Dietary Preferences</div>
          <div class="chip-group">
            ${dietOptions
              .map(
                (tag) => `
              <label class="chip-check">
                <input type="checkbox" name="dietary_tags" value="${tag}" ${p.dietary_tags.includes(tag) ? 'checked' : ''} />
                <span>${tag}</span>
              </label>
            `
              )
              .join('')}
          </div>
        </div>

        <div>
          <div style="font-size:13px; font-weight:600; margin-bottom:6px; color: var(--danger);">⚠️ Allergens to Exclude / Flag</div>
          <div class="chip-group">
            ${allergenOptions
              .map(
                (a) => `
              <label class="chip-check">
                <input type="checkbox" name="allergens" value="${a}" ${p.allergens.includes(a) ? 'checked' : ''} />
                <span>${a}</span>
              </label>
            `
              )
              .join('')}
          </div>
        </div>

        <div>
          <div style="font-size:13px; font-weight:600; margin-bottom:6px;">Favorite Cuisines</div>
          <div class="chip-group">
            ${cuisineOptions
              .map(
                (c) => `
              <label class="chip-check">
                <input type="checkbox" name="favorite_cuisines" value="${c}" ${p.favorite_cuisines.includes(c) ? 'checked' : ''} />
                <span>${c}</span>
              </label>
            `
              )
              .join('')}
          </div>
        </div>

        <label>
          <span>Comfort Max Dish Budget (USD)</span>
          <input type="number" name="max_budget" min="5" max="200" step="1" value="${p.max_budget || 25}" />
        </label>

        <button type="submit" class="btn btn-primary">Save Taste &amp; Allergen Profile</button>
      </form>

      <div class="stack">
        <div class="card stack">
          <div class="row-between">
            <h2 style="margin:0;">📍 Saved Delivery Addresses</h2>
            <button type="button" class="btn btn-outline btn-sm" id="useGpsSaveBtn">📡 Use Current GPS</button>
          </div>
          ${
            state.addresses.length === 0
              ? `<div class="muted">No saved addresses yet. Add one below.</div>`
              : state.addresses
                  .map(
                    (a) => `
                <div class="row-between" style="padding:10px; border:1px solid var(--border); border-radius:10px;">
                  <div>
                    <div style="font-weight:700;">${esc(a.label)} ${a.is_default ? '<span class="tag tag-match">Default</span>' : ''}</div>
                    <div class="muted">${esc(a.street)}, ${esc(a.city)} ${esc(a.postal_code)}</div>
                    ${a.landmark ? `<div class="muted" style="font-size:12px;">Landmark: ${esc(a.landmark)}</div>` : ''}
                  </div>
                  <div class="row">
                    ${!a.is_default ? `<button class="btn btn-outline btn-sm" data-def-addr="${a.id}">Set Default</button>` : ''}
                    <button class="btn btn-outline btn-sm" data-del-addr="${a.id}">Delete</button>
                  </div>
                </div>
              `
                  )
                  .join('')
          }
        </div>

        <form class="card stack" id="addAddrForm">
          <h3 style="margin:0;">Add New Delivery Address</h3>
          <div class="grid-2">
            <label>
              <span>Label</span>
              <input type="text" name="label" value="Home" required />
            </label>
            <label>
              <span>City</span>
              <input type="text" name="city" value="Bengaluru" required />
            </label>
          </div>
          <label>
            <span>Street / Apartment</span>
            <input type="text" name="street" placeholder="123 MG Road, Apt 4B" required />
          </label>
          <div class="grid-2">
            <label>
              <span>Postal Code</span>
              <input type="text" name="postal_code" placeholder="560001" />
            </label>
            <label>
              <span>Landmark</span>
              <input type="text" name="landmark" placeholder="Near Central Park" />
            </label>
          </div>
          <button type="submit" class="btn btn-secondary">Save Address</button>
        </form>
      </div>
    </div>
  `;

  document.getElementById('prefsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/preferences', {
        method: 'PUT',
        body: JSON.stringify({
          spice_level: fd.get('spice_level'),
          dietary_tags: fd.getAll('dietary_tags'),
          allergens: fd.getAll('allergens'),
          favorite_cuisines: fd.getAll('favorite_cuisines'),
          max_budget: Number(fd.get('max_budget'))
        })
      });
      state.preferences = res.preferences;
      showToast('Taste & Allergen profile updated!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('useGpsSaveBtn').addEventListener('click', () => {
    captureGpsLocation(async (coords) => {
      try {
        await api('/api/addresses', {
          method: 'POST',
          body: JSON.stringify({
            label: 'Current GPS',
            street: `GPS Pin (${coords.latitude.toFixed(4)}, ${coords.longitude.toFixed(4)})`,
            city: 'Bengaluru',
            postal_code: '560001',
            landmark: 'Captured via Device GPS',
            latitude: coords.latitude,
            longitude: coords.longitude,
            is_default: true
          })
        });
        showToast('Current GPS location saved as default address!', 'success');
        await renderPreferencesView(main);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  document.getElementById('addAddrForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/addresses', {
        method: 'POST',
        body: JSON.stringify({
          label: fd.get('label'),
          street: fd.get('street'),
          city: fd.get('city'),
          postal_code: fd.get('postal_code'),
          landmark: fd.get('landmark'),
          is_default: true
        })
      });
      showToast('Delivery address saved!', 'success');
      await renderPreferencesView(main);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  main.querySelectorAll('[data-def-addr]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/addresses/${btn.dataset.defAddr}/default`, { method: 'POST' });
      showToast('Default address updated.');
      await renderPreferencesView(main);
    });
  });

  main.querySelectorAll('[data-del-addr]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/addresses/${btn.dataset.delAddr}`, { method: 'DELETE' });
      showToast('Address deleted.');
      await renderPreferencesView(main);
    });
  });
}

function captureGpsLocation(onCoords) {
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (pos) => onCoords({ latitude: pos.coords.latitude, longitude: pos.coords.longitude }),
      () => {
        // Fallback coordinates if browser denies geolocation permission in local test environment
        onCoords({ latitude: 12.9716, longitude: 77.5946 });
        showToast('GPS permission unavailable — using approximate local coordinates.', 'info');
      },
      { timeout: 3500 }
    );
  } else {
    onCoords({ latitude: 12.9716, longitude: 77.5946 });
  }
}

async function renderWishlistView(main) {
  const data = await api('/api/wishlist');
  state.wishlistIds = new Set(data.items.map((i) => i.id));
  renderChrome();

  main.innerHTML = `
    <div class="section-header">
      <div>
        <h1>❤️ Your Food Wishlist</h1>
        <div class="muted">Quickly move favorite safe dishes into your cart.</div>
      </div>
      <button class="btn btn-outline btn-sm" id="backBrowseBtn">Browse More Dishes</button>
    </div>
    ${
      data.items.length === 0
        ? `<div class="card">Your wishlist is empty. Tap the heart icon on any dish while browsing!</div>`
        : `<div class="grid-3">
          ${data.items
            .map(
              (item) => `
              <div class="card dish-card">
                <div class="stack" style="gap: 8px;">
                  <div class="row-between">
                    ${dishPicture(item)}
                    <span class="tag tag-match">${item.taste_match_score}% match</span>
                  </div>
                  <div style="font-weight:800;">${esc(item.name)}</div>
                  <div class="muted">${esc(item.restaurant_name)} · ${money(item.price)}</div>
                  ${
                    item.allergen_conflict
                      ? `<div class="alert-box alert-danger">⚠️ Contains ${esc(item.conflicting_allergens.join(', '))}</div>`
                      : ''
                  }
                </div>
                <div class="row-between">
                  <button class="btn btn-outline btn-sm" data-remove-wish="${item.id}">Remove</button>
                  <button class="btn btn-primary btn-sm" data-wish-cart="${item.id}">+ Add to Cart</button>
                </div>
              </div>
            `
            )
            .join('')}
        </div>`
    }
  `;

  document.getElementById('backBrowseBtn').addEventListener('click', () => navigate('browse'));
  main.querySelectorAll('[data-remove-wish]').forEach((b) => {
    b.addEventListener('click', async () => {
      await api('/api/wishlist/toggle', { method: 'POST', body: JSON.stringify({ itemId: Number(b.dataset.removeWish) }) });
      await renderWishlistView(main);
    });
  });
  main.querySelectorAll('[data-wish-cart]').forEach((b) => {
    b.addEventListener('click', () => addToCart(Number(b.dataset.wishCart)));
  });
}

// ---------------- Cart, offers and the payment gateway ----------------
const UPI_RE = /^[a-z0-9._-]{2,}@[a-z][a-z0-9]{1,}$/i;
const UPI_APPS = [
  { name: 'Google Pay', handle: 'okaxis' },
  { name: 'PhonePe', handle: 'ybl' },
  { name: 'Paytm', handle: 'paytm' },
  { name: 'BHIM', handle: 'upi' }
];

function luhnOk(digits) {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = Number(digits[i]);
    if (dbl) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function cardBrand(digits) {
  if (/^4/.test(digits)) return 'Visa';
  if (/^(5[1-5]|2(2[2-9]|[3-6]\d|7[01]|720))/.test(digits)) return 'Mastercard';
  if (/^3[47]/.test(digits)) return 'Amex';
  if (/^(60|65|81|82|508)/.test(digits)) return 'RuPay';
  return '';
}

function setPayError(text) {
  const el = document.getElementById('payError');
  if (!el) return;
  el.textContent = text;
  el.className = text ? 'form-msg error' : 'form-msg';
  if (text) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function validateCheckoutInputs() {
  const ch = state.checkout;
  if (ch.deliveryMode === 'SAVED') {
    if (!ch.addressId) return 'Please choose a delivery address (step 2).';
  } else if (!ch.customAddress.street.trim() || !ch.customAddress.city.trim()) {
    return 'Please enter the street and city for delivery (step 2).';
  }
  if (ch.paymentMethod === 'ONLINE_UPI') {
    if (!UPI_RE.test(ch.upi_id.trim())) return 'Please enter a valid UPI ID, for example name@okaxis.';
  }
  if (ch.paymentMethod === 'ONLINE_CARD') {
    const digits = ch.card_number.replace(/\D/g, '');
    if (digits.length < 13 || digits.length > 19 || !luhnOk(digits)) return 'That card number does not look right. Please check it.';
    if (ch.card_name.trim().length < 2) return 'Please enter the name printed on the card.';
    const m = ch.card_expiry.match(/^(\d{2})\s*\/\s*(\d{2})$/);
    const now = new Date();
    const mm = m ? Number(m[1]) : 0;
    const yy = m ? 2000 + Number(m[2]) : 0;
    if (!m || mm < 1 || mm > 12 || yy < now.getFullYear() || (yy === now.getFullYear() && mm < now.getMonth() + 1)) {
      return 'The expiry date is not valid. Use MM/YY, for example 08/29.';
    }
    if (!/^\d{3,4}$/.test(ch.card_cvv)) return 'Please enter the 3 or 4 digit security code (CVV) from the back of the card.';
  }
  return '';
}

function paymentPanelHtml(t) {
  const ch = state.checkout;
  if (ch.paymentMethod === 'ONLINE_UPI') {
    return `
      <label><span>Your UPI ID</span>
        <input type="text" id="upiInput" value="${esc(ch.upi_id)}" placeholder="name@okaxis" autocomplete="off" autocapitalize="none" spellcheck="false" inputmode="email" />
        <small class="field-hint">Tap your UPI app to add its ending. To see a declined payment, try fail@upi.</small>
      </label>
      <div class="upi-apps">${UPI_APPS.map((a) => `<button type="button" class="upi-app" data-upi-handle="${a.handle}">${esc(a.name)}</button>`).join('')}</div>`;
  }
  if (ch.paymentMethod === 'ONLINE_CARD') {
    const brand = cardBrand(ch.card_number.replace(/\D/g, ''));
    return `
      <label><span>Card number ${brand ? `<em class="brand-tag">${brand}</em>` : ''}</span>
        <input type="text" id="cardInput" value="${esc(ch.card_number)}" placeholder="1234 5678 9012 3456" inputmode="numeric" autocomplete="cc-number" maxlength="23" />
      </label>
      <label><span>Name on card</span>
        <input type="text" id="cardName" value="${esc(ch.card_name)}" placeholder="As printed on the card" autocomplete="cc-name" />
      </label>
      <div class="grid-2">
        <label><span>Expiry (MM/YY)</span><input type="text" id="cardExpiry" value="${esc(ch.card_expiry)}" placeholder="08/29" inputmode="numeric" autocomplete="cc-exp" maxlength="5" /></label>
        <label><span>CVV</span><input type="password" id="cardCvv" value="${esc(ch.card_cvv)}" placeholder="•••" inputmode="numeric" autocomplete="cc-csc" maxlength="4" /></label>
      </div>
      <small class="field-hint">Test card: 4111 1111 1111 1111 with any future expiry and any CVV. 4000 0000 0000 0002 is declined.</small>`;
  }
  return `<div class="alert-box alert-info">Pay <strong>${money(t.total_amount)}</strong> in cash to the rider when your food arrives. Please keep the exact amount ready. You can cancel until the kitchen starts cooking.</div>`;
}

async function renderCartCheckoutView(main) {
  const ch = state.checkout;
  const fetchAll = () =>
    Promise.all([
      api(`/api/cart?coupon=${encodeURIComponent(ch.couponCode || '')}&pay=${ch.paymentMethod}`),
      api('/api/coupons'),
      api('/api/addresses')
    ]);
  let [cartData, couponData, addrData] = await fetchAll();
  state.coupons = couponData.coupons;
  // An offer for one payment method is dropped when another method is chosen
  const picked = state.coupons.find((c) => c.code === ch.couponCode);
  if (picked?.payment_method && picked.payment_method !== ch.paymentMethod) {
    showToast(`${picked.code} works with ${PAY_LABEL[picked.payment_method]} only, so it was removed.`, 'info');
    ch.couponCode = '';
    [cartData, couponData, addrData] = await fetchAll();
  }
  state.cart = { items: cartData.items, totals: cartData.totals };
  state.addresses = addrData.addresses;
  if (!ch.addressId && state.addresses.length > 0) {
    ch.addressId = (state.addresses.find((a) => a.is_default) || state.addresses[0]).id;
  }
  renderChrome();

  if (state.cart.items.length === 0) {
    main.innerHTML = `
      <section class="home-head"><div><h1>Your cart</h1></div></section>
      <div class="card empty-state">
        <div class="empty-art" aria-hidden="true">🛒</div>
        <h2>Your cart is empty</h2>
        <p class="muted">Add something tasty from the menu and it will show up here.</p>
        <button class="btn btn-primary" id="browseEmptyCartBtn">Browse food</button>
      </div>`;
    document.getElementById('browseEmptyCartBtn').addEventListener('click', () => navigate('browse'));
    return;
  }

  const t = state.cart.totals;
  const restName = state.cart.items[0].restaurant_name;
  const relevantOffers = [...state.coupons].sort((a, b) => Number(Boolean(b.payment_method === ch.paymentMethod)) - Number(Boolean(a.payment_method === ch.paymentMethod)));
  const payLabel = ch.paymentMethod === 'COD' ? 'Place order (pay cash on delivery)' : `Pay ${money(t.total_amount)}`;

  main.innerHTML = `
    <section class="home-head">
      <div><h1>Checkout</h1><p class="muted">Ordering from <strong>${esc(restName)}</strong></p></div>
      <button class="btn btn-outline btn-sm" id="clearCartBtn">Clear cart</button>
    </section>

    <div class="checkout-grid">
      <div class="stack">
        <div class="card stack">
          <h2 class="step-title"><span class="step-no">1</span>Your items</h2>
          ${state.cart.items.map((it) => `
            <div class="cart-row">
              ${dishPicture(it, 'cart-thumb')}
              <div class="cart-name"><strong>${esc(it.name)}</strong><small class="muted">${money(it.price)} each${it.allergens.length ? ` · Allergens: ${esc(it.allergens.join(', '))}` : ''}</small></div>
              <div class="qty-stepper qty-sm">
                <button type="button" data-qty-dec="${it.item_id}" data-qty="${it.quantity}" aria-label="Remove one ${esc(it.name)}">−</button>
                <span>${it.quantity}</span>
                <button type="button" data-qty-inc="${it.item_id}" data-qty="${it.quantity}" aria-label="Add one more ${esc(it.name)}">+</button>
              </div>
              <strong class="cart-line">${money(it.price * it.quantity)}</strong>
            </div>`).join('')}
          <label>
            <span>Note for the kitchen (optional)</span>
            <input type="text" id="orderNotesInput" value="${esc(ch.customerNotes)}" placeholder="For example: no peanuts, ring the doorbell" />
          </label>
        </div>

        <div class="card stack">
          <h2 class="step-title"><span class="step-no">2</span>Delivery address</h2>
          <div class="seg">
            ${[['SAVED', 'Saved address'], ['CURRENT_GPS', 'My location'], ['MANUAL', 'New address']].map(([v, l]) => `
              <label class="seg-item"><input type="radio" name="delMode" value="${v}" ${ch.deliveryMode === v ? 'checked' : ''} /><span>${l}</span></label>`).join('')}
          </div>
          ${ch.deliveryMode === 'SAVED'
            ? state.addresses.length
              ? `<select id="savedAddrSelect" aria-label="Saved addresses">
                  ${state.addresses.map((a) => `<option value="${a.id}" ${Number(ch.addressId) === a.id ? 'selected' : ''}>${esc(a.label)} — ${esc(a.street)}, ${esc(a.city)}</option>`).join('')}
                 </select>`
              : `<div class="alert-box alert-info">You have no saved address yet. Choose "New address" to type one.</div>`
            : `<div class="stack">
                ${ch.deliveryMode === 'CURRENT_GPS'
                  ? `<div class="row"><button type="button" class="btn btn-outline btn-sm" id="detectGpsBtn">📡 Use my current location</button><span class="muted small">${ch.customAddress.latitude ? `Location saved (${ch.customAddress.latitude.toFixed(3)}, ${ch.customAddress.longitude.toFixed(3)})` : 'Tap the button to detect'}</span></div>`
                  : ''}
                <div class="grid-2">
                  <input type="text" id="custStreet" placeholder="House no. and street" value="${esc(ch.customAddress.street)}" aria-label="House number and street" />
                  <input type="text" id="custCity" placeholder="City" value="${esc(ch.customAddress.city || 'Bengaluru')}" aria-label="City" />
                </div>
                <div class="grid-2">
                  <input type="text" id="custPostal" placeholder="PIN / postal code" value="${esc(ch.customAddress.postal_code)}" aria-label="Postal code" />
                  <input type="text" id="custLandmark" placeholder="Landmark (optional)" value="${esc(ch.customAddress.landmark)}" aria-label="Landmark" />
                </div>
              </div>`}
        </div>

        <div class="card stack">
          <h2 class="step-title"><span class="step-no">3</span>Payment</h2>
          <div class="pay-tabs" role="radiogroup" aria-label="Payment method">
            ${['ONLINE_UPI', 'ONLINE_CARD', 'COD'].map((m) => `
              <label class="pay-tab ${ch.paymentMethod === m ? 'active' : ''}">
                <input type="radio" name="payMethod" value="${m}" ${ch.paymentMethod === m ? 'checked' : ''} />
                <span class="pay-ic" aria-hidden="true">${PAY_ICON[m]}</span>
                <span class="pay-name">${PAY_LABEL[m]}</span>
                <small>${m === 'COD' ? 'Pay on delivery' : 'Pay now'}</small>
              </label>`).join('')}
          </div>
          <div class="pay-panel stack">${paymentPanelHtml(t)}</div>

          <div class="pay-offers">
            <div class="pay-offers-title">Offers</div>
            <div class="offers-strip">${relevantOffers.map((c) => `<div class="${c.payment_method && c.payment_method !== ch.paymentMethod ? 'offer-dim' : ''}">${offerCardHtml(c, { compact: true })}</div>`).join('')}</div>
          </div>
          <p class="secure-note">🔒 This is a demo payment gateway. No real money is taken and card numbers are never stored.</p>
          <p class="form-msg" id="payError" role="alert" aria-live="assertive"></p>
        </div>
      </div>

      <aside class="card stack summary-card">
        <h2 style="margin:0;">Bill summary</h2>
        <div class="row">
          <input type="text" id="couponInput" value="${esc(ch.couponCode)}" placeholder="Offer code" style="flex:1;" aria-label="Offer code" autocapitalize="characters" />
          <button type="button" class="btn btn-secondary btn-sm" id="applyCouponBtn">Apply</button>
        </div>
        ${t.coupon_error
          ? `<div class="alert-box alert-danger">${esc(t.coupon_error)} <button type="button" class="link-btn" id="removeCouponBtn">Remove offer</button></div>`
          : t.applied_coupon
          ? `<div class="alert-box alert-info">🎟️ <strong>${esc(t.applied_coupon)}</strong> applied. You save ${money(t.discount_amount)}. <button type="button" class="link-btn" id="removeCouponBtn">Remove</button></div>`
          : ''}
        <hr class="divider" />
        <div class="row-between"><span>Items subtotal</span><strong>${money(t.subtotal)}</strong></div>
        <div class="row-between"><span>Delivery fee</span><strong>${money(t.delivery_fee)}</strong></div>
        <div class="row-between"><span>Tax (5% GST)</span><strong>${money(t.tax_amount)}</strong></div>
        <div class="row-between save"><span>Hidden fees</span><strong>${money(0)}</strong></div>
        ${t.discount_amount > 0 ? `<div class="row-between save"><span>Offer discount</span><strong>−${money(t.discount_amount)}</strong></div>` : ''}
        <hr class="divider" />
        <div class="row-between total-row"><strong>Total</strong><strong>${money(t.total_amount)}</strong></div>
        ${conversionNote() ? `<div class="muted small">${esc(conversionNote())}</div>` : ''}
        <button type="button" class="btn btn-primary btn-full btn-lg" id="placeOrderBtn" ${t.coupon_error ? 'disabled' : ''}>${payLabel}</button>
        ${t.coupon_error ? '<small class="muted">Remove the offer above to continue.</small>' : ''}
      </aside>
    </div>`;

  bindOfferButtons(main);
  bindCheckoutEvents(main);
}

function bindCheckoutEvents(main) {
  const ch = state.checkout;
  const rerender = () => renderCartCheckoutView(main);

  document.getElementById('clearCartBtn').addEventListener('click', async () => {
    await api('/api/cart', { method: 'DELETE' });
    await refreshCustomerCounters();
    rerender();
  });

  main.querySelectorAll('[data-qty-dec]').forEach((b) =>
    b.addEventListener('click', async () => {
      await api(`/api/cart/${b.dataset.qtyDec}`, { method: 'PATCH', body: JSON.stringify({ quantity: Number(b.dataset.qty) - 1 }) });
      rerender();
    })
  );
  main.querySelectorAll('[data-qty-inc]').forEach((b) =>
    b.addEventListener('click', async () => {
      try {
        await api(`/api/cart/${b.dataset.qtyInc}`, { method: 'PATCH', body: JSON.stringify({ quantity: Number(b.dataset.qty) + 1 }) });
        rerender();
      } catch (err) {
        showToast(err.message, 'error');
      }
    })
  );

  document.getElementById('orderNotesInput').addEventListener('input', (e) => (ch.customerNotes = e.target.value));
  main.querySelectorAll('input[name="delMode"]').forEach((r) =>
    r.addEventListener('change', (e) => {
      ch.deliveryMode = e.target.value;
      rerender();
    })
  );
  document.getElementById('savedAddrSelect')?.addEventListener('change', (e) => (ch.addressId = Number(e.target.value)));
  document.getElementById('custStreet')?.addEventListener('input', (e) => (ch.customAddress.street = e.target.value));
  document.getElementById('custCity')?.addEventListener('input', (e) => (ch.customAddress.city = e.target.value));
  document.getElementById('custPostal')?.addEventListener('input', (e) => (ch.customAddress.postal_code = e.target.value));
  document.getElementById('custLandmark')?.addEventListener('input', (e) => (ch.customAddress.landmark = e.target.value));
  document.getElementById('detectGpsBtn')?.addEventListener('click', () => {
    captureGpsLocation((coords) => {
      ch.customAddress.latitude = coords.latitude;
      ch.customAddress.longitude = coords.longitude;
      if (!ch.customAddress.street) ch.customAddress.street = `My location (${coords.latitude.toFixed(4)}, ${coords.longitude.toFixed(4)})`;
      if (!ch.customAddress.city) ch.customAddress.city = 'Bengaluru';
      showToast('Location added to your order.', 'success');
      rerender();
    });
  });

  main.querySelectorAll('input[name="payMethod"]').forEach((r) =>
    r.addEventListener('change', (e) => {
      ch.paymentMethod = e.target.value;
      rerender();
    })
  );

  // UPI
  const upi = document.getElementById('upiInput');
  upi?.addEventListener('input', (e) => (ch.upi_id = e.target.value));
  main.querySelectorAll('[data-upi-handle]').forEach((b) =>
    b.addEventListener('click', () => {
      const name = ch.upi_id.split('@')[0].trim();
      if (!name) {
        upi.focus();
        return showToast('Type your UPI name first, then tap your app.', 'info');
      }
      ch.upi_id = `${name}@${b.dataset.upiHandle}`;
      upi.value = ch.upi_id;
    })
  );

  // Card
  const cardInput = document.getElementById('cardInput');
  cardInput?.addEventListener('input', (e) => {
    const digits = e.target.value.replace(/\D/g, '').slice(0, 19);
    ch.card_number = digits.replace(/(.{4})/g, '$1 ').trim();
    e.target.value = ch.card_number;
    const label = e.target.closest('label').querySelector('span');
    const brand = cardBrand(digits);
    label.innerHTML = `Card number ${brand ? `<em class="brand-tag">${brand}</em>` : ''}`;
  });
  document.getElementById('cardName')?.addEventListener('input', (e) => (ch.card_name = e.target.value));
  document.getElementById('cardExpiry')?.addEventListener('input', (e) => {
    let v = e.target.value.replace(/[^\d]/g, '').slice(0, 4);
    if (v.length >= 3) v = `${v.slice(0, 2)}/${v.slice(2)}`;
    ch.card_expiry = v;
    e.target.value = v;
  });
  document.getElementById('cardCvv')?.addEventListener('input', (e) => {
    ch.card_cvv = e.target.value.replace(/\D/g, '').slice(0, 4);
    e.target.value = ch.card_cvv;
  });

  // Offers
  const applyTyped = () => {
    ch.couponCode = document.getElementById('couponInput').value.trim().toUpperCase();
    rerender();
  };
  document.getElementById('applyCouponBtn').addEventListener('click', applyTyped);
  document.getElementById('couponInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') applyTyped();
  });
  document.getElementById('removeCouponBtn')?.addEventListener('click', () => {
    ch.couponCode = '';
    rerender();
  });

  document.getElementById('placeOrderBtn').addEventListener('click', () => startPayment(main));
}

function paymentSummaryLine() {
  const ch = state.checkout;
  if (ch.paymentMethod === 'ONLINE_UPI') return `UPI · ${ch.upi_id.trim()}`;
  if (ch.paymentMethod === 'ONLINE_CARD') return `Card · •••• ${ch.card_number.replace(/\D/g, '').slice(-4)}`;
  return 'Cash on delivery';
}

async function startPayment(main) {
  const problem = validateCheckoutInputs();
  if (problem) return setPayError(problem);
  setPayError('');

  const ch = state.checkout;
  const total = state.cart.totals.total_amount;
  const method = ch.paymentMethod;
  const summary = paymentSummaryLine();
  const payload = {
    deliveryMode: ch.deliveryMode,
    addressId: ch.addressId,
    customAddress: ch.customAddress,
    paymentMethod: method,
    paymentDetails: {
      upi_id: ch.upi_id.trim(),
      card_number: ch.card_number,
      card_name: ch.card_name.trim(),
      card_expiry: ch.card_expiry,
      card_cvv: ch.card_cvv
    },
    couponCode: ch.couponCode,
    customerNotes: ch.customerNotes,
    idempotencyKey: ch.idempotencyKey
  };

  const gateway = openSheet({
    title: method === 'COD' ? 'Placing your order' : 'Secure payment',
    variant: 'dialog',
    dismissible: false,
    body: `<div class="pay-result"><div class="spinner" aria-hidden="true"></div>
      <h3>${method === 'COD' ? 'Confirming your order…' : `Processing ${money(total)}…`}</h3>
      <p class="muted">${esc(summary)}</p><p class="muted small">Please do not close or refresh this page.</p></div>`
  });

  await sleep(method === 'COD' ? 700 : 1800);
  try {
    const res = await api('/api/orders', { method: 'POST', body: JSON.stringify(payload) });
    ch.idempotencyKey = generateIdempotencyKey();
    ch.couponCode = '';
    ch.card_number = '';
    ch.card_name = '';
    ch.card_expiry = '';
    ch.card_cvv = '';
    await refreshCustomerCounters();
    const o = res.order;
    gateway.setTitle(method === 'COD' ? 'Order placed' : 'Payment successful');
    gateway.setBody(`
      <div class="pay-result ok">
        <div class="check-anim" aria-hidden="true">✓</div>
        <h3>${money(o.total_amount)}</h3>
        <p>Your order <strong>${esc(o.order_number)}</strong> has been sent to ${esc(o.restaurant_name)}.</p>
        <dl class="pay-facts">
          <div><dt>Paid with</dt><dd>${esc(summary)}</dd></div>
          <div><dt>Reference</dt><dd>${esc(o.payment?.transaction_ref || '')}</dd></div>
          ${o.discount_amount > 0 ? `<div><dt>You saved</dt><dd>${money(o.discount_amount)}${o.coupon_code ? ` with ${esc(o.coupon_code)}` : ''}</dd></div>` : ''}
        </dl>
      </div>
      <div class="sheet-actions">
        <button type="button" class="btn btn-outline" data-go-browse>Order more</button>
        <button type="button" class="btn btn-primary" data-go-track>Track my order</button>
      </div>`);
    gateway.el.querySelector('[data-go-track]').addEventListener('click', () => {
      gateway.close();
      navigate('orders');
    });
    gateway.el.querySelector('[data-go-browse]').addEventListener('click', () => {
      gateway.close();
      navigate('browse');
    });
    renderChrome();
  } catch (err) {
    ch.card_cvv = '';
    const declined = err.code === 'PAYMENT_DECLINED';
    gateway.setTitle(declined ? 'Payment declined' : 'Could not place order');
    gateway.setBody(`
      <div class="pay-result fail">
        <div class="cross-anim" aria-hidden="true">!</div>
        <h3>${declined ? 'Your payment was declined' : 'Something went wrong'}</h3>
        <p>${esc(err.message)}</p>
        ${declined ? '<p class="muted small">No money was taken. You can try again or use a different payment method.</p>' : ''}
      </div>
      <div class="sheet-actions">
        <button type="button" class="btn btn-primary" data-retry>Back to checkout</button>
      </div>`);
    gateway.el.querySelector('[data-retry]').addEventListener('click', () => {
      gateway.close();
      renderCartCheckoutView(main);
    });
  }
}

function renderOrderStepper(status) {
  if (['CANCELLED', 'REJECTED'].includes(status)) {
    return `<div class="alert-box alert-danger">Order Status: ${esc(status)}</div>`;
  }
  const steps = ['PLACED', 'CONFIRMED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
  const idx = steps.indexOf(status);
  return `
    <div class="stepper">
      ${steps
        .map((s, i) => {
          const cls = i < idx ? 'done' : i === idx ? 'current' : '';
          return `<div class="step-node ${cls}">${esc(s.replace(/_/g, ' '))}</div>`;
        })
        .join('')}
    </div>
  `;
}

// ---------------- Customer orders: cancel, confirm, review ----------------
const CANCEL_REASONS = ['I changed my mind', 'I ordered by mistake', 'It is taking too long', 'I want to change my order', 'Something else'];

function refundNote(o) {
  const method = o.payment?.method;
  if (method === 'COD') return 'You chose cash on delivery, so nothing was charged.';
  return `Your payment of ${money(o.payment?.amount ?? o.total_amount)} will be refunded automatically.`;
}

function openCancelDialog(order, main) {
  openSheet({
    title: 'Cancel this order?',
    body: `
      <p class="sheet-msg"><strong>${esc(order.order_number)}</strong> from ${esc(order.restaurant_name)}. ${esc(refundNote(order))}</p>
      <form id="cancelForm" class="stack">
        <fieldset class="reason-list">
          <legend>Why are you cancelling?</legend>
          ${CANCEL_REASONS.map((r, i) => `<label class="reason"><input type="radio" name="reason" value="${esc(r)}" ${i === 0 ? 'checked' : ''} /><span>${esc(r)}</span></label>`).join('')}
        </fieldset>
        <label id="cancelOtherWrap" class="hidden"><span>Tell us more (optional)</span><input type="text" name="other" maxlength="120" /></label>
        <p class="form-msg" id="cancelError" role="alert"></p>
        <div class="sheet-actions">
          <button type="button" class="btn btn-outline" data-keep>Keep my order</button>
          <button type="submit" class="btn btn-danger">Yes, cancel order</button>
        </div>
      </form>`,
    onMount(h) {
      const form = h.el.querySelector('#cancelForm');
      form.addEventListener('change', () => {
        const val = new FormData(form).get('reason');
        h.el.querySelector('#cancelOtherWrap').classList.toggle('hidden', val !== 'Something else');
      });
      h.el.querySelector('[data-keep]').addEventListener('click', () => h.close());
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        let reason = String(fd.get('reason'));
        if (reason === 'Something else' && String(fd.get('other') || '').trim()) reason = String(fd.get('other')).trim();
        const btn = form.querySelector('button[type="submit"]');
        btn.disabled = true;
        btn.textContent = 'Cancelling…';
        try {
          await api(`/api/orders/${order.id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) });
          h.close();
          showToast('Order cancelled. The restaurant has been told.', 'success');
          await renderOrdersView(main);
        } catch (err) {
          btn.disabled = false;
          btn.textContent = 'Yes, cancel order';
          const msg = h.el.querySelector('#cancelError');
          msg.textContent = err.message;
          msg.className = 'form-msg error';
        }
      });
    }
  });
}

function openReviewDialog(order, main) {
  let stars = 0;
  const quick = ['Tasty', 'Hot and fresh', 'On time', 'Good packaging', 'Great value'];
  openSheet({
    title: `Rate ${order.restaurant_name}`,
    body: `
      <form id="reviewForm" class="stack">
        <p class="muted">How was order <strong>${esc(order.order_number)}</strong>?</p>
        <div class="star-input" role="radiogroup" aria-label="Rating">
          ${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="star-btn" data-star="${n}" role="radio" aria-checked="false" aria-label="${n} star${n > 1 ? 's' : ''}">★</button>`).join('')}
        </div>
        <div class="star-caption muted" id="starCaption">Tap a star</div>
        <div class="chips-row wrap">${quick.map((q) => `<button type="button" class="cuisine-chip" data-quick="${esc(q)}">${esc(q)}</button>`).join('')}</div>
        <label><span>Tell others about it (optional)</span><textarea name="comment" rows="3" maxlength="400" placeholder="What did you like? What could be better?"></textarea></label>
        <p class="form-msg" id="reviewError" role="alert"></p>
        <div class="sheet-actions">
          <button type="button" class="btn btn-outline" data-later>Maybe later</button>
          <button type="submit" class="btn btn-primary">Post review</button>
        </div>
      </form>`,
    onMount(h) {
      const captions = ['', 'Poor', 'Could be better', 'Okay', 'Good', 'Loved it'];
      const paint = () => {
        h.el.querySelectorAll('[data-star]').forEach((b) => {
          const on = Number(b.dataset.star) <= stars;
          b.classList.toggle('on', on);
          b.setAttribute('aria-checked', String(Number(b.dataset.star) === stars));
        });
        h.el.querySelector('#starCaption').textContent = stars ? captions[stars] : 'Tap a star';
      };
      h.el.querySelectorAll('[data-star]').forEach((b) =>
        b.addEventListener('click', () => {
          stars = Number(b.dataset.star);
          paint();
        })
      );
      const form = h.el.querySelector('#reviewForm');
      h.el.querySelectorAll('[data-quick]').forEach((b) =>
        b.addEventListener('click', () => {
          const ta = form.elements.comment;
          const word = b.dataset.quick;
          if (!ta.value.includes(word)) ta.value = `${ta.value.trim()}${ta.value.trim() ? '. ' : ''}${word}`;
          b.classList.add('active');
        })
      );
      h.el.querySelector('[data-later]').addEventListener('click', () => h.close());
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const err = h.el.querySelector('#reviewError');
        if (!stars) {
          err.textContent = 'Please tap a star to rate your order.';
          err.className = 'form-msg error';
          return;
        }
        const btn = form.querySelector('button[type="submit"]');
        btn.disabled = true;
        try {
          await api(`/api/orders/${order.id}/review`, { method: 'POST', body: JSON.stringify({ rating: stars, comment: form.elements.comment.value }) });
          h.close();
          showToast('Thank you! Your review is live.', 'success');
          await renderOrdersView(main);
        } catch (ex) {
          btn.disabled = false;
          err.textContent = ex.message;
          err.className = 'form-msg error';
        }
      });
    }
  });
}

async function renderOrdersView(main) {
  const data = await api('/api/orders');
  state.orders = data.orders;
  renderChrome();
  const isActive = (o) => !['DELIVERED', 'CANCELLED', 'REJECTED'].includes(o.status);
  const activeCount = state.orders.filter(isActive).length;
  if (state.orderTab === 'active' && activeCount === 0 && state.orders.length) state.orderTab = 'past';
  const shown = state.orders.filter((o) => (state.orderTab === 'active' ? isActive(o) : !isActive(o)));

  main.innerHTML = `
    <section class="home-head">
      <div><h1>Your orders</h1><p class="muted">Track your food, cancel before cooking starts, and rate what you ate.</p></div>
      <button class="btn btn-outline btn-sm" id="refreshOrdersBtn">↻ Refresh</button>
    </section>
    <div class="seg seg-wide" role="tablist">
      <label class="seg-item"><input type="radio" name="ordTab" value="active" ${state.orderTab === 'active' ? 'checked' : ''} /><span>Active${activeCount ? ` (${activeCount})` : ''}</span></label>
      <label class="seg-item"><input type="radio" name="ordTab" value="past" ${state.orderTab === 'past' ? 'checked' : ''} /><span>Past orders</span></label>
    </div>
    ${shown.length === 0
      ? `<div class="card empty-state"><div class="empty-art" aria-hidden="true">🧾</div><h2>${state.orderTab === 'active' ? 'No active orders' : 'No past orders yet'}</h2><p class="muted">Hungry? Pick something from the menu.</p><button class="btn btn-primary" id="orderNowBtn">Browse food</button></div>`
      : `<div class="stack">${shown.map((o) => orderCardHtml(o)).join('')}</div>`}
  `;

  document.getElementById('refreshOrdersBtn').addEventListener('click', () => renderOrdersView(main));
  document.getElementById('orderNowBtn')?.addEventListener('click', () => navigate('browse'));
  main.querySelectorAll('input[name="ordTab"]').forEach((r) =>
    r.addEventListener('change', (e) => {
      state.orderTab = e.target.value;
      renderOrdersView(main);
    })
  );

  const find = (id) => state.orders.find((o) => o.id === Number(id));
  main.querySelectorAll('[data-cancel-order]').forEach((b) => b.addEventListener('click', () => openCancelDialog(find(b.dataset.cancelOrder), main)));
  main.querySelectorAll('[data-review-order]').forEach((b) => b.addEventListener('click', () => openReviewDialog(find(b.dataset.reviewOrder), main)));
  main.querySelectorAll('[data-receive-order]').forEach((b) =>
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        await api(`/api/orders/${b.dataset.receiveOrder}/receive`, { method: 'POST', body: JSON.stringify({}) });
        showToast('Thanks for confirming!', 'success');
        await renderOrdersView(main);
        const o = find(b.dataset.receiveOrder);
        const fresh = state.orders.find((x) => x.id === Number(b.dataset.receiveOrder));
        if (fresh && !fresh.rating_given) openReviewDialog(fresh, main);
        else if (o) renderChrome();
      } catch (err) {
        b.disabled = false;
        showToast(err.message, 'error');
      }
    })
  );
}

function orderCardHtml(o) {
  const canCancel = ['PLACED', 'CONFIRMED'].includes(o.status);
  const cookingStarted = ['PREPARING', 'OUT_FOR_DELIVERY'].includes(o.status);
  const canReceive = ['OUT_FOR_DELIVERY', 'DELIVERED'].includes(o.status) && !o.customer_confirmed_receipt;
  const canReview = o.status === 'DELIVERED' && !o.rating_given;
  const closed = ['CANCELLED', 'REJECTED'].includes(o.status);
  return `
    <article class="card stack order-card ${closed ? 'is-closed' : ''}">
      <div class="row-between order-head">
        <div class="row">
          <span class="order-emoji" aria-hidden="true">${esc(o.restaurant_emoji)}</span>
          <div>
            <div class="order-title">${esc(o.restaurant_name)}</div>
            <div class="muted small">${esc(o.order_number)} · ${esc(timeAgo(o.created_at))}</div>
          </div>
        </div>
        <div class="order-status">
          <span class="tag-status status-${esc(o.status)}">${esc(o.status.replace(/_/g, ' '))}</span>
          <strong>${money(o.total_amount)}</strong>
        </div>
      </div>

      ${closed ? '' : renderOrderStepper(o.status)}

      ${o.status === 'CANCELLED' ? `<div class="alert-box alert-danger">You cancelled this order${o.rejection_reason ? `: ${esc(o.rejection_reason)}` : ''}. ${esc(o.payment?.status === 'REFUNDED' ? 'Your payment was refunded.' : '')}</div>` : ''}
      ${o.status === 'REJECTED' ? `<div class="alert-box alert-danger">The restaurant could not accept this order${o.rejection_reason ? `: ${esc(o.rejection_reason)}` : ''}. ${esc(o.payment?.status === 'REFUNDED' ? 'Your payment was refunded.' : '')}</div>` : ''}

      <div class="order-items">
        ${o.items.map((it) => `<div class="row-between"><span>${it.quantity} × ${esc(it.item_name)}</span><span>${money(it.line_total)}</span></div>`).join('')}
        <div class="muted small order-pay">Paid by ${esc(PAY_LABEL[o.payment?.method] || 'N/A')} · ${esc(o.payment?.status || '')}${o.discount_amount > 0 ? ` · Saved ${money(o.discount_amount)}` : ''}</div>
        <div class="muted small">Deliver to: ${esc(o.address_snapshot.street || '')}, ${esc(o.address_snapshot.city || '')}</div>
      </div>

      ${o.rating_given ? `<div class="your-review">Your rating: ${starsHtml(o.rating_given)} ${o.review_text ? `<span class="muted">“${esc(o.review_text)}”</span>` : ''}</div>` : ''}

      <details class="order-history"><summary>Order history</summary>
        ${o.history.map((h) => `<div class="small">• <strong>${esc(h.status.replace(/_/g, ' '))}</strong> · ${esc(h.note)}</div>`).join('')}
      </details>

      ${closed ? '' : `
      <div class="order-actions">
        ${canCancel ? `<button class="btn btn-danger-outline" data-cancel-order="${o.id}">Cancel order</button>` : ''}
        ${cookingStarted ? `<button class="btn btn-outline" disabled>Cancel not available</button><span class="muted small">The kitchen has started cooking, so this order can no longer be cancelled.</span>` : ''}
        ${canReceive ? `<button class="btn btn-success" data-receive-order="${o.id}">I received my food</button>` : ''}
        ${canReview ? `<button class="btn btn-primary" data-review-order="${o.id}">★ Rate this order</button>` : ''}
      </div>`}
    </article>`;
}

// ---------------- Restaurant side ----------------
let ownerLastCancelled = null;

async function loadOwnerOrders({ announce = false } = {}) {
  const data = await api('/api/owner/orders');
  const cancelled = data.orders.filter((o) => o.status === 'CANCELLED');
  if (ownerLastCancelled && announce) {
    for (const o of cancelled) {
      if (!ownerLastCancelled.has(o.id)) {
        showToast(`${o.order_number} was cancelled by the customer.`, 'error');
      }
    }
  }
  const newOnes = data.orders.filter((o) => o.status === 'PLACED');
  if (ownerLastCancelled && announce && newOnes.some((o) => !state.ownerOrders.some((p) => p.id === o.id))) {
    showToast('You have a new order!', 'success');
  }
  ownerLastCancelled = new Set(cancelled.map((o) => o.id));
  state.ownerOrders = data.orders;
  return data.orders;
}

const OWNER_GROUPS = {
  new: { label: 'New', statuses: ['PLACED'] },
  progress: { label: 'In progress', statuses: ['CONFIRMED', 'PREPARING', 'OUT_FOR_DELIVERY'] },
  done: { label: 'Delivered', statuses: ['DELIVERED'] },
  cancelled: { label: 'Cancelled', statuses: ['CANCELLED', 'REJECTED'] }
};

async function renderOwnerOrdersView(main) {
  await loadOwnerOrders();
  renderChrome();
  const count = (g) => state.ownerOrders.filter((o) => OWNER_GROUPS[g].statuses.includes(o.status)).length;
  if (!state.ownerTab) state.ownerTab = count('new') ? 'new' : 'progress';
  const list = state.ownerOrders.filter((o) => OWNER_GROUPS[state.ownerTab].statuses.includes(o.status));

  main.innerHTML = `
    <section class="home-head">
      <div><h1>Kitchen orders</h1><p class="muted">Accept new orders, update their progress and see cancellations.</p></div>
      <button class="btn btn-outline btn-sm" id="refreshOwnerOrders">↻ Refresh</button>
    </section>
    <div class="seg seg-wide">
      ${Object.entries(OWNER_GROUPS).map(([key, g]) => `
        <label class="seg-item ${key === 'cancelled' && count(key) ? 'has-alert' : ''}"><input type="radio" name="ownerTab" value="${key}" ${state.ownerTab === key ? 'checked' : ''} /><span>${g.label}${count(key) ? ` (${count(key)})` : ''}</span></label>`).join('')}
    </div>
    ${list.length === 0
      ? `<div class="card empty-state"><div class="empty-art" aria-hidden="true">📭</div><h2>Nothing here right now</h2><p class="muted">New orders show up automatically.</p></div>`
      : `<div class="stack">${list.map((o) => ownerOrderHtml(o)).join('')}</div>`}
  `;

  document.getElementById('refreshOwnerOrders').addEventListener('click', () => renderOwnerOrdersView(main));
  main.querySelectorAll('input[name="ownerTab"]').forEach((r) =>
    r.addEventListener('change', (e) => {
      state.ownerTab = e.target.value;
      renderOwnerOrdersView(main);
    })
  );

  const act = async (fn, okMsg) => {
    try {
      await fn();
      if (okMsg) showToast(okMsg, 'success');
      await renderOwnerOrdersView(main);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
  main.querySelectorAll('[data-owner-accept]').forEach((b) =>
    b.addEventListener('click', () => {
      state.ownerTab = 'progress';
      act(() => api(`/api/owner/orders/${b.dataset.ownerAccept}/decision`, { method: 'POST', body: JSON.stringify({ decision: 'accept', reason: 'Accepted by kitchen' }) }), 'Order accepted.');
    })
  );
  main.querySelectorAll('[data-owner-reject]').forEach((b) =>
    b.addEventListener('click', () => {
      openSheet({
        title: 'Reject this order?',
        body: `<form id="rejectForm" class="stack">
          <label><span>Reason (the customer will see this)</span>
            <select name="reason"><option>An ingredient is out of stock</option><option>The kitchen is too busy</option><option>We are closing soon</option><option>Delivery area is too far</option></select>
          </label>
          <div class="sheet-actions"><button type="button" class="btn btn-outline" data-no>Back</button><button type="submit" class="btn btn-danger">Reject order</button></div>
        </form>`,
        onMount(h) {
          h.el.querySelector('[data-no]').addEventListener('click', () => h.close());
          h.el.querySelector('#rejectForm').addEventListener('submit', (e) => {
            e.preventDefault();
            const reason = new FormData(e.target).get('reason');
            h.close();
            act(() => api(`/api/owner/orders/${b.dataset.ownerReject}/decision`, { method: 'POST', body: JSON.stringify({ decision: 'reject', reason }) }), 'Order rejected. The customer is refunded.');
          });
        }
      });
    })
  );
  main.querySelectorAll('[data-owner-advance]').forEach((b) =>
    b.addEventListener('click', () =>
      act(() => api(`/api/owner/orders/${b.dataset.ownerAdvance}/status`, { method: 'POST', body: JSON.stringify({ status: b.dataset.nextStatus }) }), `Order marked ${b.dataset.nextStatus.replace(/_/g, ' ').toLowerCase()}.`)
    )
  );
}

function ownerOrderHtml(o) {
  const nextMap = {
    CONFIRMED: { next: 'PREPARING', label: '🔥 Start cooking' },
    PREPARING: { next: 'OUT_FOR_DELIVERY', label: '🛵 Send with rider' },
    OUT_FOR_DELIVERY: { next: 'DELIVERED', label: '📦 Mark delivered' }
  };
  const next = nextMap[o.status];
  const cancelNote = o.history.filter((h) => h.status === 'CANCELLED').pop();
  return `
    <article class="card stack order-card ${o.status === 'CANCELLED' ? 'is-cancelled' : ''}">
      <div class="row-between order-head">
        <div>
          <div class="order-title">${esc(o.order_number)} · ${esc(o.customer_name)}</div>
          <div class="muted small">${esc(o.restaurant_name)} · ${esc(timeAgo(o.created_at))}</div>
        </div>
        <div class="order-status"><span class="tag-status status-${esc(o.status)}">${esc(o.status.replace(/_/g, ' '))}</span><strong>${money(o.total_amount)}</strong></div>
      </div>
      ${o.status === 'CANCELLED' ? `<div class="alert-box alert-danger"><strong>Cancelled by the customer.</strong> Reason: ${esc(cancelNote?.note || o.rejection_reason || 'Not given')}. Please stop preparing this order. ${o.payment?.status === 'REFUNDED' ? 'The payment was refunded.' : 'No payment was taken.'}</div>` : ''}
      ${o.status === 'REJECTED' ? `<div class="alert-box alert-info">You rejected this order${o.rejection_reason ? `: ${esc(o.rejection_reason)}` : ''}.</div>` : ''}
      ${o.allergen_alert && !['CANCELLED', 'REJECTED', 'DELIVERED'].includes(o.status) ? `<div class="alert-box alert-danger">🛡️ Allergen alert: ${esc(o.allergen_alert)}</div>` : ''}
      ${o.customer_notes ? `<div class="alert-box alert-info">📝 Customer note: ${esc(o.customer_notes)}</div>` : ''}
      <div class="order-items">
        ${o.items.map((it) => `<div class="row-between"><span>${it.quantity} × ${esc(it.item_name)}</span><span>${money(it.line_total)}</span></div>`).join('')}
        <div class="muted small order-pay">${esc(PAY_LABEL[o.payment?.method] || '')} · ${esc(o.payment?.status || '')} · 5% platform fee ${money(o.platform_fee_transparent)}</div>
      </div>
      ${o.status === 'PLACED' || next ? `<div class="order-actions">
        ${o.status === 'PLACED'
          ? `<button class="btn btn-success" data-owner-accept="${o.id}">✅ Accept order</button><button class="btn btn-danger-outline" data-owner-reject="${o.id}">Reject</button>`
          : `<button class="btn btn-primary" data-owner-advance="${o.id}" data-next-status="${next.next}">${next.label}</button>`}
      </div>` : ''}
    </article>`;
}

// ---- Menu management ----
const DIET_TAGS = ['Veg', 'Vegan', 'Gluten-Free', 'Halal', 'Keto', 'High-Protein'];
const ALLERGEN_LIST = ['Dairy', 'Gluten', 'Peanuts', 'Tree Nuts', 'Soy', 'Eggs', 'Sesame', 'Fish', 'Shellfish'];

function chipChecks(name, options) {
  return `<div class="chips-row wrap">${options.map((o) => `<label class="chip-check"><input type="checkbox" name="${name}" value="${esc(o)}" /><span>${esc(o)}</span></label>`).join('')}</div>`;
}

function openDishForm({ restaurantId = null, item = null } = {}) {
  const rests = state.ownerRestaurants;
  if (!item && rests.length === 0) {
    showToast('Add your restaurant first, then you can add dishes.', 'info');
    return openRestaurantForm();
  }
  const categories = [...new Set(rests.flatMap((r) => r.items.map((i) => i.category)).filter(Boolean))];
  const editing = Boolean(item);
  openSheet({
    title: editing ? `Edit ${item.name}` : 'Add a new dish',
    variant: 'dialog',
    body: `
      <form id="dishForm" class="stack" novalidate>
        <div class="dish-form-preview" id="dishPreview">${dishPicture({ name: item?.name || 'New dish', category: item?.category || '', image_url: item?.image_url || '' })}<small class="muted">Picture preview. Customers see this on the menu.</small></div>
        ${editing ? '' : `<label><span>Restaurant</span>
          <select name="restaurant_id" required>
            ${rests.map((r) => `<option value="${r.id}" ${Number(restaurantId) === r.id ? 'selected' : ''}>${esc(r.name)}${r.approval_status !== 'approved' ? ` (${esc(r.approval_status)})` : ''}</option>`).join('')}
          </select></label>`}
        <div class="grid-2">
          <label><span>Dish name</span><input type="text" name="name" required maxlength="100" placeholder="Paneer Butter Masala" value="${esc(item?.name || '')}" /></label>
          <label><span>Price (USD)</span><input type="number" name="price" step="0.1" min="0.5" required value="${item ? item.price : '8.50'}" /><small class="field-hint">Customers see it in their own currency.</small></label>
        </div>
        <div class="grid-2">
          <label><span>Category</span><input type="text" name="category" list="catList" placeholder="Mains, Starters, Desserts…" value="${esc(item?.category || '')}" /><datalist id="catList">${categories.map((c) => `<option value="${esc(c)}"></option>`).join('')}</datalist></label>
          <label><span>Stock (portions)</span><input type="number" name="stock_qty" min="0" value="${item ? item.stock_qty : 25}" /></label>
        </div>
        <label><span>Short description</span><input type="text" name="description" maxlength="300" placeholder="Rich tomato gravy with fresh herbs" value="${esc(item?.description || '')}" /></label>
        <label><span>Photo link (optional)</span><input type="url" name="image_url" placeholder="https://…" value="${esc(item?.image_url || '')}" /><small class="field-hint">Paste a link that starts with https. If you leave it empty, TasteBox draws a picture for the dish.</small></label>
        ${editing ? '' : `
        <div class="grid-3">
          <label><span>Spice</span><select name="spice_level"><option value="mild">Mild</option><option value="medium" selected>Medium</option><option value="spicy">Spicy</option><option value="extra_hot">Extra hot</option></select></label>
          <label><span>Prep time (min)</span><input type="number" name="prep_mins" min="5" max="120" value="15" /></label>
          <label><span>Calories</span><input type="number" name="calories" min="50" max="3000" value="450" /></label>
        </div>
        <div><div class="field-label">Diet labels</div>${chipChecks('dietary', DIET_TAGS)}</div>
        <div><div class="field-label">Contains (allergens)</div>${chipChecks('allergens', ALLERGEN_LIST)}</div>`}
        <p class="form-msg" id="dishError" role="alert"></p>
        <div class="sheet-actions">
          <button type="button" class="btn btn-outline" data-cancel>Cancel</button>
          <button type="submit" class="btn btn-primary">${editing ? 'Save changes' : 'Add dish to menu'}</button>
        </div>
      </form>`,
    onMount(h) {
      const form = h.el.querySelector('#dishForm');
      const preview = h.el.querySelector('#dishPreview');
      const refreshPreview = () => {
        preview.innerHTML = `${dishPicture({ name: form.elements.name.value || 'New dish', category: form.elements.category.value, image_url: form.elements.image_url.value.trim() })}<small class="muted">Picture preview. Customers see this on the menu.</small>`;
      };
      ['name', 'category', 'image_url'].forEach((n) => form.elements[n].addEventListener('change', refreshPreview));
      form.elements.name.addEventListener('input', refreshPreview);
      h.el.querySelector('[data-cancel]').addEventListener('click', () => h.close());

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const err = h.el.querySelector('#dishError');
        const fd = new FormData(form);
        const name = String(fd.get('name') || '').trim();
        const price = Number(fd.get('price'));
        if (name.length < 2) return ((err.textContent = 'Please type the dish name.'), (err.className = 'form-msg error'));
        if (!(price > 0)) return ((err.textContent = 'Please enter a price above zero.'), (err.className = 'form-msg error'));
        const photo = String(fd.get('image_url') || '').trim();
        if (photo && !/^https:\/\//i.test(photo)) return ((err.textContent = 'The photo link must start with https://'), (err.className = 'form-msg error'));

        const btn = form.querySelector('button[type="submit"]');
        btn.disabled = true;
        try {
          if (editing) {
            await api(`/api/owner/items/${item.id}`, {
              method: 'PATCH',
              body: JSON.stringify({ name, price, category: String(fd.get('category') || '').trim() || item.category, stock_qty: Number(fd.get('stock_qty')), description: fd.get('description'), image_url: photo })
            });
            showToast('Dish updated.', 'success');
          } else {
            const restId = fd.get('restaurant_id');
            await api(`/api/owner/restaurants/${restId}/items`, {
              method: 'POST',
              body: JSON.stringify({
                name,
                price,
                category: String(fd.get('category') || '').trim() || 'Mains',
                description: fd.get('description'),
                spice_level: fd.get('spice_level'),
                prep_mins: Number(fd.get('prep_mins')),
                calories: Number(fd.get('calories')),
                stock_qty: Number(fd.get('stock_qty')),
                image_url: photo,
                dietary_tags: fd.getAll('dietary'),
                allergens: fd.getAll('allergens')
              })
            });
            showToast(`“${name}” added to your menu.`, 'success');
          }
          h.close();
          await renderOwnerMenuView(document.getElementById('mainView'));
        } catch (ex) {
          btn.disabled = false;
          err.textContent = ex.message;
          err.className = 'form-msg error';
        }
      });
    }
  });
}

function openRestaurantForm() {
  openSheet({
    title: 'Add your restaurant',
    body: `
      <form id="restForm" class="stack">
        <p class="muted">New restaurants are checked by an admin before customers can see them.</p>
        <div class="grid-2">
          <label><span>Restaurant name</span><input type="text" name="name" required placeholder="Coastal Curry House" /></label>
          <label><span>Cuisine</span><input type="text" name="cuisine" required placeholder="Indian" /></label>
        </div>
        <label><span>Short description</span><input type="text" name="description" placeholder="Fresh coastal spices" /></label>
        <div class="grid-2">
          <label><span>Street address</span><input type="text" name="address" required placeholder="55 Brigade Road" /></label>
          <label><span>City</span><input type="text" name="city" value="Bengaluru" required /></label>
        </div>
        <div class="grid-3">
          <label><span>Prep time (min)</span><input type="number" name="prep_time_mins" value="20" min="5" /></label>
          <label><span>Delivery fee (USD)</span><input type="number" name="delivery_fee" value="1.50" step="0.5" min="0" /></label>
          <label><span>Emoji</span><input type="text" name="image_emoji" value="🍲" maxlength="4" /></label>
        </div>
        <p class="form-msg" id="restError" role="alert"></p>
        <div class="sheet-actions"><button type="button" class="btn btn-outline" data-cancel>Cancel</button><button type="submit" class="btn btn-primary">Submit restaurant</button></div>
      </form>`,
    onMount(h) {
      h.el.querySelector('[data-cancel]').addEventListener('click', () => h.close());
      h.el.querySelector('#restForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await api('/api/owner/restaurants', {
            method: 'POST',
            body: JSON.stringify({
              name: fd.get('name'), cuisine: fd.get('cuisine'), description: fd.get('description'), address: fd.get('address'), city: fd.get('city'),
              prep_time_mins: Number(fd.get('prep_time_mins')), delivery_fee: Number(fd.get('delivery_fee')), image_emoji: fd.get('image_emoji')
            })
          });
          h.close();
          showToast('Restaurant submitted. It will go live after admin approval.', 'success');
          await renderOwnerMenuView(document.getElementById('mainView'));
        } catch (err) {
          const msg = h.el.querySelector('#restError');
          msg.textContent = err.message;
          msg.className = 'form-msg error';
        }
      });
    }
  });
}

async function renderOwnerMenuView(main) {
  const data = await api('/api/owner/restaurants');
  state.ownerRestaurants = data.restaurants;
  renderChrome();

  main.innerHTML = `
    <section class="home-head">
      <div><h1>Your menu</h1><p class="muted">Add dishes, change prices and mark things sold out.</p></div>
      <div class="home-actions">
        <button class="btn btn-primary" id="addDishBtn">＋ Add new dish</button>
        <button class="btn btn-outline" id="addRestBtn">＋ Add restaurant</button>
      </div>
    </section>

    ${state.ownerRestaurants.length === 0 ? `<div class="card empty-state"><div class="empty-art" aria-hidden="true">🏪</div><h2>No restaurant yet</h2><p class="muted">Add your restaurant to start building a menu.</p></div>` : ''}

    <div class="stack">
      ${state.ownerRestaurants.map((r) => `
        <section class="card stack">
          <div class="row-between owner-rest-head">
            <div class="row"><span class="order-emoji" aria-hidden="true">${esc(r.image_emoji)}</span>
              <div><strong class="order-title">${esc(r.name)}</strong><div class="muted small">${esc(r.cuisine)} · ${esc(r.address)}, ${esc(r.city)}</div></div>
            </div>
            <div class="row">
              <span class="tag ${r.approval_status === 'approved' ? 'tag-match' : 'tag-spice'}">${esc(r.approval_status)}</span>
              <button class="btn btn-outline btn-sm" data-toggle-open="${r.id}" data-open="${r.is_open ? 1 : 0}">${r.is_open ? '🟢 Open' : '🔴 Closed'}</button>
              <button class="btn btn-primary btn-sm" data-add-dish="${r.id}">＋ Add dish</button>
            </div>
          </div>
          ${r.approval_status !== 'approved' ? '<div class="alert-box alert-info">This restaurant is waiting for admin approval. Customers will see its dishes once it is approved.</div>' : ''}
          ${r.items.length === 0 ? '<p class="muted">No dishes yet. Tap “Add dish” to create the first one.</p>' : `
          <div class="owner-dishes">
            ${r.items.map((it) => `
              <div class="owner-dish ${it.is_available ? '' : 'is-soldout'}">
                ${dishPicture(it, 'owner-thumb')}
                <div class="owner-dish-info">
                  <strong>${esc(it.name)}</strong>
                  <span class="muted small">${esc(it.category)} · ${money(it.price)} · ${it.stock_qty} left</span>
                  <span>${it.is_available ? '<span class="tag tag-match">Available</span>' : '<span class="tag tag-allergen">Sold out</span>'}</span>
                </div>
                <div class="owner-dish-actions">
                  <button class="btn btn-outline btn-sm" data-edit-item="${it.id}">Edit</button>
                  <button class="btn btn-outline btn-sm" data-toggle-item="${it.id}" data-avail="${it.is_available ? 1 : 0}">${it.is_available ? 'Mark sold out' : 'Restock'}</button>
                  <button class="btn btn-danger-outline btn-sm" data-del-item="${it.id}">Delete</button>
                </div>
              </div>`).join('')}
          </div>`}
        </section>`).join('')}
    </div>`;

  document.getElementById('addDishBtn').addEventListener('click', () => openDishForm({ restaurantId: state.ownerRestaurants[0]?.id }));
  document.getElementById('addRestBtn').addEventListener('click', () => openRestaurantForm());
  main.querySelectorAll('[data-add-dish]').forEach((b) => b.addEventListener('click', () => openDishForm({ restaurantId: b.dataset.addDish })));
  main.querySelectorAll('[data-edit-item]').forEach((b) =>
    b.addEventListener('click', () => {
      const item = state.ownerRestaurants.flatMap((r) => r.items).find((i) => i.id === Number(b.dataset.editItem));
      if (item) openDishForm({ item });
    })
  );
  main.querySelectorAll('[data-toggle-open]').forEach((b) =>
    b.addEventListener('click', async () => {
      await api(`/api/owner/restaurants/${b.dataset.toggleOpen}`, { method: 'PATCH', body: JSON.stringify({ is_open: b.dataset.open !== '1' }) });
      await renderOwnerMenuView(main);
    })
  );
  main.querySelectorAll('[data-toggle-item]').forEach((b) =>
    b.addEventListener('click', async () => {
      await api(`/api/owner/items/${b.dataset.toggleItem}`, { method: 'PATCH', body: JSON.stringify({ is_available: b.dataset.avail !== '1' }) });
      await renderOwnerMenuView(main);
    })
  );
  main.querySelectorAll('[data-del-item]').forEach((b) =>
    b.addEventListener('click', async () => {
      const ok = await confirmDialog({ title: 'Delete this dish?', message: 'It will be removed from your menu. This cannot be undone.', confirmLabel: 'Delete dish', cancelLabel: 'Keep it', danger: true });
      if (!ok) return;
      await api(`/api/owner/items/${b.dataset.delItem}`, { method: 'DELETE' });
      showToast('Dish deleted.');
      await renderOwnerMenuView(main);
    })
  );
}

async function renderOwnerReviewsView(main) {
  const data = await api('/api/owner/reviews');
  renderChrome();
  const reviews = data.reviews;
  const avg = reviews.length ? reviews.reduce((s, r) => s + r.rating, 0) / reviews.length : 0;
  const unanswered = reviews.filter((r) => !r.owner_reply).length;
  main.innerHTML = `
    <section class="home-head">
      <div><h1>Customer reviews</h1><p class="muted">Reply to reviews to show customers you care.</p></div>
      ${reviews.length ? `<div class="review-score inline"><strong>${avg.toFixed(1)}</strong>${starsHtml(avg)}<small>${reviews.length} reviews${unanswered ? ` · ${unanswered} to answer` : ''}</small></div>` : ''}
    </section>
    ${reviews.length === 0
      ? `<div class="card empty-state"><div class="empty-art" aria-hidden="true">⭐</div><h2>No reviews yet</h2><p class="muted">Reviews appear here after customers rate their delivered orders.</p></div>`
      : `<div class="stack">${reviews.map((r) => `
        <article class="card stack review-item">
          <div class="review-head"><strong>${esc(r.reviewer_name)}</strong>${starsHtml(r.rating)}<small class="muted">${esc(r.restaurant_name)} · ${esc(timeAgo(r.created_at))}</small></div>
          ${r.comment ? `<p>${esc(r.comment)}</p>` : '<p class="muted">Rated without a comment.</p>'}
          ${r.owner_reply
            ? `<div class="owner-reply"><strong>Your reply</strong><p>${esc(r.owner_reply)}</p></div>`
            : `<form class="reply-form" data-reply-form="${r.id}"><input type="text" name="reply" maxlength="300" placeholder="Write a short reply" aria-label="Reply to ${esc(r.reviewer_name)}" /><button class="btn btn-primary btn-sm" type="submit">Reply</button></form>`}
        </article>`).join('')}</div>`}`;

  main.querySelectorAll('[data-reply-form]').forEach((form) =>
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const reply = new FormData(form).get('reply');
      try {
        await api(`/api/owner/reviews/${form.dataset.replyForm}/reply`, { method: 'POST', body: JSON.stringify({ reply }) });
        showToast('Reply posted.', 'success');
        await renderOwnerReviewsView(main);
      } catch (err) {
        showToast(err.message, 'error');
      }
    })
  );
}

// ---------------- Admin Views ----------------
async function renderAdminOverview(main) {
  const data = await api('/api/admin/overview');
  const s = data.stats;
  const sys = data.system;

  main.innerHTML = `
    <div class="section-header">
      <div>
        <h1>🛡️ Admin Overview &amp; System Evaluation Metrics</h1>
        <div class="muted">Real-time operational health, transaction totals, latency, and reliability telemetry.</div>
      </div>
      <button class="btn btn-outline btn-sm" id="refreshAdminOverview">↻ Refresh</button>
    </div>

    <div class="grid-4" style="margin-bottom:20px;">
      <div class="kpi-card"><div class="muted">Total Users (Active)</div><div class="kpi-value">${s.total_users} (${s.active_users})</div></div>
      <div class="kpi-card"><div class="muted">Restaurants (Pending)</div><div class="kpi-value">${s.total_restaurants} (${s.pending_restaurants})</div></div>
      <div class="kpi-card"><div class="muted">Completed/Active Orders</div><div class="kpi-value">${s.total_orders}</div></div>
      <div class="kpi-card"><div class="muted">Gross Volume / 5% Fair Fee</div><div class="kpi-value">${money(s.gross_volume)} <span class="muted" style="font-size:13px;">(${money(s.platform_revenue)})</span></div></div>
    </div>

    <div class="card stack">
      <h2 style="margin:0;">Performance &amp; Reliability Telemetry</h2>
      <div class="grid-4">
        <div><div class="muted">Server Uptime</div><strong>${sys.uptimeSeconds}s</strong></div>
        <div><div class="muted">Handled HTTP Requests</div><strong>${sys.totalRequests}</strong></div>
        <div><div class="muted">Average API Latency</div><strong>${sys.avgLatencyMs} ms</strong></div>
        <div><div class="muted">Error Responses (4xx/5xx)</div><strong>${sys.errorResponses}</strong></div>
      </div>
    </div>
  `;

  document.getElementById('refreshAdminOverview').addEventListener('click', () => renderAdminOverview(main));
}

async function renderAdminRestaurants(main) {
  const data = await api('/api/admin/restaurants');
  main.innerHTML = `
    <div class="section-header">
      <div>
        <h1>🏪 Manage Restaurants</h1>
        <div class="muted">Approve new restaurant onboarding requests or suspend non-compliant kitchens.</div>
      </div>
    </div>
    <div class="card table-wrap">
      <table>
        <thead><tr><th>Restaurant</th><th>Owner</th><th>Cuisine</th><th>Items</th><th>Hygiene</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>
          ${data.restaurants
            .map(
              (r) => `
              <tr>
                <td>${esc(r.image_emoji)} <strong>${esc(r.name)}</strong><div class="muted">${esc(r.address)}</div></td>
                <td>${esc(r.owner_name)}<div class="muted">${esc(r.owner_email)}</div></td>
                <td>${esc(r.cuisine)}</td>
                <td>${r.item_count}</td>
                <td>${r.hygiene_score}/100</td>
                <td><span class="tag ${r.approval_status === 'approved' ? 'tag-match' : r.approval_status === 'pending' ? 'tag-spice' : 'tag-allergen'}">${esc(r.approval_status)}</span></td>
                <td class="row">
                  ${r.approval_status !== 'approved' ? `<button class="btn btn-success btn-sm" data-approve-rest="${r.id}" data-status="approved">Approve</button>` : ''}
                  ${r.approval_status !== 'suspended' ? `<button class="btn btn-danger btn-sm" data-approve-rest="${r.id}" data-status="suspended">Suspend</button>` : ''}
                </td>
              </tr>
            `
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  main.querySelectorAll('[data-approve-rest]').forEach((b) => {
    b.addEventListener('click', async () => {
      await api(`/api/admin/restaurants/${b.dataset.approveRest}/approval`, {
        method: 'PATCH',
        body: JSON.stringify({ approval_status: b.dataset.status })
      });
      showToast(`Restaurant marked ${b.dataset.status}.`, 'success');
      await renderAdminRestaurants(main);
    });
  });
}

async function renderAdminUsers(main) {
  const data = await api('/api/admin/users');
  main.innerHTML = `
    <div class="section-header">
      <div>
        <h1>👥 Manage Users</h1>
        <div class="muted">Monitor accounts, roles, order counts, and enforce access control.</div>
      </div>
    </div>
    <div class="card table-wrap">
      <table>
        <thead><tr><th>User</th><th>Email</th><th>Role</th><th>Orders</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>
          ${data.users
            .map(
              (u) => `
              <tr>
                <td><strong>${esc(u.name)}</strong></td>
                <td>${esc(u.email)}</td>
                <td><span class="role-chip">${esc(u.role)}</span></td>
                <td>${u.order_count}</td>
                <td><span class="tag ${u.status === 'active' ? 'tag-match' : 'tag-allergen'}">${esc(u.status)}</span></td>
                <td>
                  ${
                    u.id === state.user.id
                      ? '<span class="muted">Current Admin</span>'
                      : u.status === 'active'
                      ? `<button class="btn btn-danger btn-sm" data-user-status="${u.id}" data-next="suspended">Suspend</button>`
                      : `<button class="btn btn-success btn-sm" data-user-status="${u.id}" data-next="active">Activate</button>`
                  }
                </td>
              </tr>
            `
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  main.querySelectorAll('[data-user-status]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await api(`/api/admin/users/${b.dataset.userStatus}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: b.dataset.next })
        });
        showToast(`User account ${b.dataset.next}.`, 'success');
        await renderAdminUsers(main);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

async function renderAdminLogs(main) {
  const [couponsData, logsData] = await Promise.all([api('/api/coupons'), api('/api/admin/audit-logs')]);
  main.innerHTML = `
    <div class="section-header">
      <div>
        <h1>🎟️ Coupons &amp; Security Audit Logs</h1>
        <div class="muted">Create promo codes and audit security/transactional events.</div>
      </div>
    </div>

    <div class="grid-2" style="margin-bottom:20px;">
      <form class="card stack" id="adminCouponForm">
        <h2 style="margin:0;">Create / Update Coupon</h2>
        <div class="grid-2">
          <label><span>Code</span><input type="text" name="code" required placeholder="SAVE30" /></label>
          <label>
            <span>Type</span>
            <select name="discount_type">
              <option value="percent">Percent (%)</option>
              <option value="flat">Flat (USD)</option>
              <option value="free_delivery">Free Delivery</option>
            </select>
          </label>
        </div>
        <label><span>Description</span><input type="text" name="description" required placeholder="30% off up to 10 USD" /></label>
        <div class="grid-3" style="grid-template-columns: repeat(3, 1fr);">
          <label><span>Value</span><input type="number" name="discount_value" value="30" min="0" /></label>
          <label><span>Min Order (USD)</span><input type="number" name="min_order" value="10" min="0" /></label>
          <label><span>Max Disc (USD)</span><input type="number" name="max_discount" value="10" min="1" /></label>
        </div>
        <label><span>Works with</span>
          <select name="payment_method">
            <option value="">Any payment method</option>
            <option value="ONLINE_UPI">UPI only</option>
            <option value="ONLINE_CARD">Card only</option>
            <option value="COD">Cash on delivery only</option>
          </select>
        </label>
        <button type="submit" class="btn btn-primary">Save Coupon</button>
      </form>

      <div class="card stack">
        <h2 style="margin:0;">Active Platform Coupons</h2>
        ${couponsData.coupons
          .map((c) => `<div><strong>${esc(c.code)}</strong> — ${esc(localizeDollarText(c.description))} (Min ${money(c.min_order)}, Exp ${esc(c.expires_at)})</div>`)
          .join('')}
      </div>
    </div>

    <div class="card table-wrap">
      <h2 style="margin:0 0 10px 0;">Recent Security &amp; Transaction Audit Logs</h2>
      <table>
        <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Resource</th><th>Details</th></tr></thead>
        <tbody>
          ${logsData.logs
            .map(
              (l) => `
              <tr>
                <td class="muted">${esc(l.created_at)}</td>
                <td>${esc(l.user_name || 'Guest')}</td>
                <td><strong>${esc(l.action)}</strong></td>
                <td>${esc(l.resource)}</td>
                <td>${esc(l.details)}</td>
              </tr>
            `
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  document.getElementById('adminCouponForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/admin/coupons', {
        method: 'POST',
        body: JSON.stringify({
          code: fd.get('code'),
          description: fd.get('description'),
          discount_type: fd.get('discount_type'),
          discount_value: Number(fd.get('discount_value')),
          min_order: Number(fd.get('min_order')),
          max_discount: Number(fd.get('max_discount')),
          payment_method: fd.get('payment_method') || null
        })
      });
      showToast('Coupon saved!', 'success');
      await renderAdminLogs(main);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

// ---------------- Render Coordinator & Polling ----------------
function managePolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (!state.user) return;
  const main = document.getElementById('mainView');
  const sheetOpen = () => Boolean(document.querySelector('.sheet-backdrop'));
  if (state.user.role === 'owner') {
    // Keeps the new-order badge fresh and tells the kitchen when a customer cancels
    pollTimer = setInterval(async () => {
      if (document.hidden) return;
      try {
        await loadOwnerOrders({ announce: true });
        if (state.activeTab === 'owner-orders' && !sheetOpen()) await renderOwnerOrdersView(main);
        else renderChrome();
      } catch {
        // try again on the next tick
      }
    }, 10000);
  } else if (state.user.role === 'customer' && state.activeTab === 'orders') {
    pollTimer = setInterval(() => {
      if (!document.hidden && !sheetOpen()) renderOrdersView(main).catch(() => {});
    }, 10000);
  }
}

async function renderAll() {
  renderChrome();
  managePolling();
  const main = document.getElementById('mainView');
  main.onclick = null;
  try {
    switch (state.activeTab) {
      case 'offers':
        await renderOffersView(main);
        break;
      case 'owner-reviews':
        await renderOwnerReviewsView(main);
        break;
      case 'browse':
        await renderBrowseView(main);
        break;
      case 'preferences':
        await renderPreferencesView(main);
        break;
      case 'wishlist':
        await renderWishlistView(main);
        break;
      case 'cart':
        await renderCartCheckoutView(main);
        break;
      case 'orders':
        await renderOrdersView(main);
        break;
      case 'owner-orders':
        await renderOwnerOrdersView(main);
        break;
      case 'owner-menu':
        await renderOwnerMenuView(main);
        break;
      case 'admin-overview':
        await renderAdminOverview(main);
        break;
      case 'admin-restaurants':
        await renderAdminRestaurants(main);
        break;
      case 'admin-users':
        await renderAdminUsers(main);
        break;
      case 'admin-logs':
        await renderAdminLogs(main);
        break;
      default:
        await renderBrowseView(main);
    }
  } catch (err) {
    main.innerHTML = `<div class="card alert-danger">${esc(err.message)}</div>`;
  }
}

async function updateHealthBadge() {
  try {
    const h = await api('/api/health');
    document.getElementById('healthBadge').textContent =
      `System: ${h.status.toUpperCase()} · DB: ${h.database} · Avg Latency: ${h.metrics.avgLatencyMs}ms`;
  } catch {
    document.getElementById('healthBadge').textContent = 'System: Offline';
  }
}

// ---------------- Bootstrap ----------------
document.addEventListener('DOMContentLoaded', async () => {
  initTheme();
  setupCurrencyPickers();
  wireLoginScreen();
  document.getElementById('brandHome').addEventListener('click', () => navigate('browse'));

  const loaderStart = performance.now();
  try {
    await refreshSession();
    await refreshCustomerCounters();
    await renderAll();
    // Nobody signed in yet: the login screen waits underneath the loading screen.
    if (!state.user) openAuthModal('login');
  } catch (err) {
    const main = document.getElementById('mainView');
    if (main) main.innerHTML = `<div class="card alert-danger">Could not load TasteBox: ${esc(err.message)}</div>`;
  }
  // Keep the loading screen visible briefly so the animation feels intentional
  const minShowMs = 1400;
  const wait = Math.max(0, minShowMs - (performance.now() - loaderStart));
  setTimeout(hideSplash, wait);

  await updateHealthBadge();
  setInterval(updateHealthBadge, 15000);
});

function hideSplash() {
  const splash = document.getElementById('splash');
  if (!splash) return;
  splash.classList.add('splash-hide');
  setTimeout(() => splash.remove(), 700);
}
