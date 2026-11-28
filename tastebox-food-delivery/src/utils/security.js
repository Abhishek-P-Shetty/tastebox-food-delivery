import crypto from 'node:crypto';
import { COOKIE_SAMESITE, COOKIE_SECURE, resolveSessionSecret, SESSION_COOKIE_NAME } from '../config.js';

// No hard-coded fallback: production requires TASTEBOX_SECRET, development generates a random one.
const SESSION_SECRET = resolveSessionSecret();
const SESSION_COOKIE = SESSION_COOKIE_NAME;
const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

/**
 * Hash a plaintext password with a random 16-byte salt using PBKDF2-SHA512.
 */
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.pbkdf2Sync(password, salt, 120000, 64, 'sha512').toString('hex');
  return `${salt}:${derived}`;
}

/**
 * Verify a plaintext password against a stored salt:hash string in constant time.
 */
export function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const keyBuffer = Buffer.from(keyHex, 'hex');
  const derived = crypto.pbkdf2Sync(password, salt, 120000, 64, 'sha512');
  if (keyBuffer.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuffer, derived);
}

/**
 * Create a signed session token containing user id, role, and expiration.
 */
export function signToken(payload) {
  const data = {
    ...payload,
    exp: Date.now() + TOKEN_TTL_MS
  };
  const encoded = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

/**
 * Verify and decode a signed session token. Returns null if invalid or expired.
 */
export function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!parsed.exp || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader = '') {
  const result = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    let val = part.slice(idx + 1).trim();
    try {
      val = decodeURIComponent(val);
    } catch {
      continue; // ignore malformed cookie values instead of crashing the request
    }
    result[key] = val;
  }
  return result;
}

function cookieFlags() {
  // __Host- prefix (used when Secure) forbids a Domain attribute and requires Path=/.
  return `HttpOnly; SameSite=${COOKIE_SAMESITE}; Path=/${COOKIE_SECURE ? '; Secure' : ''}`;
}

export function makeSessionCookie(token) {
  const maxAge = Math.floor(TOKEN_TTL_MS / 1000);
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; ${cookieFlags()}; Max-Age=${maxAge}`;
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; ${cookieFlags()}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

export { SESSION_COOKIE };

/**
 * Basic sliding-window in-memory rate limiter keyed by IP + bucket.
 */
export class RateLimiter {
  constructor(windowMs = 60_000, maxRequests = 120) {
    this.windowMs = windowMs;
    this.maxRequests = maxRequests;
    this.hits = new Map();
  }

  check(key) {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const timestamps = (this.hits.get(key) || []).filter((t) => t > cutoff);
    if (timestamps.length >= this.maxRequests) {
      this.hits.set(key, timestamps);
      return { allowed: false, remaining: 0 };
    }
    timestamps.push(now);
    this.hits.set(key, timestamps);
    if (this.hits.size > 5000) {
      for (const [k, v] of this.hits.entries()) {
        if (!v.length || v[v.length - 1] <= cutoff) this.hits.delete(k);
      }
    }
    return { allowed: true, remaining: this.maxRequests - timestamps.length };
  }
}

export function sanitizeText(value, maxLen = 500) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

export function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export function roundMoney(num) {
  return Math.round((Number(num) + Number.EPSILON) * 100) / 100;
}
