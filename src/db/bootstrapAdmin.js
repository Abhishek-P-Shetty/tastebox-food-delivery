import { hashPassword, isValidEmail } from '../utils/security.js';

/**
 * Production without demo data: create the very first admin from ADMIN_EMAIL / ADMIN_PASSWORD
 * (only when the database has no admin yet). Returns { created, email } or { error }.
 */
export async function bootstrapAdmin(db) {
  const hasAdmin = Number((await db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'").get()).c) > 0;
  if (hasAdmin) return { created: false };

  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || '';
  if (!isValidEmail(email)) {
    return { error: 'No admin exists yet. Set ADMIN_EMAIL and ADMIN_PASSWORD for the first start.' };
  }
  const strong = password.length >= 12 && /[a-z]/.test(password) && /[A-Z]/.test(password) && /\d/.test(password);
  if (!strong) {
    return { error: 'ADMIN_PASSWORD must be at least 12 characters with upper-case, lower-case and a digit.' };
  }
  await db.prepare('INSERT INTO users (name, email, phone, password_hash, role, status) VALUES (?, ?, ?, ?, ?, ?)')
    .run('Administrator', email, '', hashPassword(password), 'admin', 'active');
  return { created: true, email };
}
