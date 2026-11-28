import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const env = process.env;

/** True when the app runs in production mode (NODE_ENV=production). */
export const IS_PRODUCTION = env.NODE_ENV === 'production';

/** Only trust X-Forwarded-* headers when explicitly running behind a reverse proxy. */
export const TRUST_PROXY = env.TRUST_PROXY === 'true';

/** Secrets that must never be accepted (old defaults, README examples, obvious placeholders). */
const BLOCKED_SECRETS = new Set([
  'tastebox-dev-hmac-secret-change-in-prod-2026',
  'change-me',
  'changeme',
  'secret',
  'password',
  'tastebox',
  'tastebox-secret'
]);

export const MIN_SECRET_LENGTH = 32;

/** Returns a list of reasons why a secret is unacceptable (empty list = fine). */
export function secretProblems(secret) {
  const problems = [];
  if (!secret) {
    problems.push('TASTEBOX_SECRET is not set.');
    return problems;
  }
  if (secret.length < MIN_SECRET_LENGTH) {
    problems.push(`TASTEBOX_SECRET must be at least ${MIN_SECRET_LENGTH} characters (found ${secret.length}).`);
  }
  if (BLOCKED_SECRETS.has(secret.toLowerCase()) || /change[-_ ]?(me|in[-_ ]?prod)/i.test(secret)) {
    problems.push('TASTEBOX_SECRET looks like a placeholder/default value. Generate a random one.');
  }
  if (new Set(secret).size < 8) {
    problems.push('TASTEBOX_SECRET has too little variety (use random characters).');
  }
  return problems;
}

/**
 * Development only: create a random secret once and keep it in data/.dev-session-secret
 * (owner-only file) so logins survive restarts. Nothing is hard-coded in the source.
 */
function developmentSecret() {
  const file = path.resolve(__dirname, '..', 'data', '.dev-session-secret');
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing.length >= MIN_SECRET_LENGTH) return existing;
  } catch {
    // fall through and create one
  }
  const fresh = crypto.randomBytes(48).toString('base64url');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, fresh, { mode: 0o600 });
  } catch {
    // read-only disk: the secret just lives for this process
  }
  return fresh;
}

/**
 * Resolve the session signing secret.
 * - production: must come from TASTEBOX_SECRET and pass strength checks, otherwise we throw.
 * - development/test: TASTEBOX_SECRET if set, else a random generated one (never a shared default).
 */
export function resolveSessionSecret() {
  const provided = (env.TASTEBOX_SECRET || '').trim();
  if (IS_PRODUCTION) {
    const problems = secretProblems(provided);
    if (problems.length) {
      throw new Error(`Refusing to start in production: ${problems.join(' ')}`);
    }
    return provided;
  }
  if (provided) return provided;
  return env.NODE_ENV === 'test' ? crypto.randomBytes(48).toString('base64url') : developmentSecret();
}

/**
 * Cookie flags. In production cookies are Secure and use the __Host- prefix
 * (browser-enforced: Secure, Path=/, no Domain), SameSite=Lax and HttpOnly.
 * COOKIE_SECURE=false is only for testing a production build over plain http://localhost.
 */
export const COOKIE_SECURE = env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : IS_PRODUCTION;
export const COOKIE_SAMESITE = ['Strict', 'Lax'].includes(env.COOKIE_SAMESITE) ? env.COOKIE_SAMESITE : 'Lax';
export const SESSION_COOKIE_NAME = COOKIE_SECURE ? '__Host-tastebox_session' : 'tastebox_session';

/**
 * Checks run once at startup. Returns { errors, warnings }; the caller decides to exit.
 */
export function checkProductionEnvironment({ dbPath, port } = {}) {
  const errors = [];
  const warnings = [];
  if (!IS_PRODUCTION) {
    if (!env.TASTEBOX_SECRET) {
      warnings.push('Using an auto-generated development session secret (data/.dev-session-secret).');
    }
    return { errors, warnings };
  }

  errors.push(...secretProblems((env.TASTEBOX_SECRET || '').trim()));

  if (!COOKIE_SECURE) {
    errors.push('Session cookies must be Secure in production (remove COOKIE_SECURE=false).');
  }
  if (!TRUST_PROXY) {
    warnings.push('TRUST_PROXY is not "true". Set it when running behind an HTTPS reverse proxy (nginx, Render, Railway, Fly...) so HTTPS redirects and client IPs work.');
  }
  if (env.ALLOW_DEMO_DATA === 'true') {
    warnings.push('ALLOW_DEMO_DATA=true: public demo accounts with known passwords are active. Never do this on a real site.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push(`PORT is invalid (${env.PORT}).`);
  }
  if (dbPath && dbPath !== ':memory:') {
    try {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      fs.accessSync(path.dirname(dbPath), fs.constants.W_OK);
    } catch {
      errors.push(`Database folder is not writable: ${path.dirname(dbPath)}`);
    }
  }
  return { errors, warnings };
}

/** Demo users (known passwords) are only allowed outside production unless explicitly enabled. */
export const ALLOW_DEMO_DATA = !IS_PRODUCTION || env.ALLOW_DEMO_DATA === 'true';
