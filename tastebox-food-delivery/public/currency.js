// TasteBox currency support.
//
// All prices are stored and charged in US dollars (the base currency). This module only changes
// how amounts are SHOWN to the person using the site.
//
// To update the exchange rates, edit the `rate` values below (units of that currency per 1 USD).
// They are approximate display rates, not live market rates.

export const BASE_CURRENCY = 'USD';

export const CURRENCIES = [
  { code: 'USD', name: 'US Dollar', rate: 1, locale: 'en-US' },
  { code: 'INR', name: 'Indian Rupee', rate: 88, locale: 'en-IN' },
  { code: 'EUR', name: 'Euro', rate: 0.86, locale: 'en-IE' },
  { code: 'GBP', name: 'British Pound', rate: 0.75, locale: 'en-GB' },
  { code: 'AED', name: 'UAE Dirham', rate: 3.67, locale: 'en-AE' },
  { code: 'AUD', name: 'Australian Dollar', rate: 1.52, locale: 'en-AU' },
  { code: 'CAD', name: 'Canadian Dollar', rate: 1.4, locale: 'en-CA' },
  { code: 'SGD', name: 'Singapore Dollar', rate: 1.31, locale: 'en-SG' },
  { code: 'JPY', name: 'Japanese Yen', rate: 152, locale: 'en-US' }
];

const STORAGE_KEY = 'tastebox_currency';
const formatters = new Map();
let currentCode = detectInitialCurrency();

function byCode(code) {
  return CURRENCIES.find((c) => c.code === code) || CURRENCIES[0];
}

function detectInitialCurrency() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && CURRENCIES.some((c) => c.code === saved)) return saved;
  } catch {
    // Storage can be blocked (private mode); fall through to detection.
  }
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    if (tz === 'Asia/Kolkata' || tz === 'Asia/Calcutta') return 'INR';
  } catch {
    // Ignore: default below.
  }
  return BASE_CURRENCY;
}

export function getCurrencyCode() {
  return currentCode;
}

export function setCurrency(code) {
  currentCode = byCode(code).code;
  try {
    localStorage.setItem(STORAGE_KEY, currentCode);
  } catch {
    // Ignore storage restriction; the choice still applies for this visit.
  }
}

/** Format an amount that is stored in USD in the currently selected currency. */
export function formatMoney(usdAmount) {
  const cur = byCode(currentCode);
  if (!formatters.has(cur.code)) {
    formatters.set(
      cur.code,
      new Intl.NumberFormat(cur.locale, { style: 'currency', currency: cur.code })
    );
  }
  return formatters.get(cur.code).format(Number(usdAmount || 0) * cur.rate);
}

/** One-line note shown near totals when the selected currency is not USD. */
export function conversionNote() {
  if (currentCode === BASE_CURRENCY) return '';
  const cur = byCode(currentCode);
  const one = new Intl.NumberFormat(cur.locale, { style: 'currency', currency: cur.code }).format(cur.rate);
  return `Amounts are converted from US dollars for display (about 1 USD = ${one}).`;
}

/** Convert "$12.50" style amounts inside server-written text (errors, coupon descriptions). */
export function localizeDollarText(text) {
  const str = String(text ?? '');
  if (currentCode === BASE_CURRENCY) return str;
  return str.replace(/(?<![A-Za-z])\$\s?(\d+(?:,\d{3})*(?:\.\d+)?)/g, (_m, num) =>
    formatMoney(parseFloat(num.replace(/,/g, '')))
  );
}
