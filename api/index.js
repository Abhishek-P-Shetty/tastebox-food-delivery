import crypto from 'node:crypto';
import path from 'node:path';

process.env.NODE_ENV = 'production';
process.env.ALLOW_DEMO_DATA = 'true';
process.env.TRUST_PROXY = 'true';
process.env.COOKIE_SECURE = 'true';
process.env.DB_PATH = '/tmp/tastebox.db';
process.env.TASTEBOX_SECRET ||= crypto.randomBytes(48).toString('base64url');

const { openDatabase } = await import('../src/db/database.js');
const { seedDatabase } = await import('../src/db/seed.js');
const { createApp } = await import('../src/app.js');

const db = openDatabase(process.env.DB_PATH);
seedDatabase(db);
const server = createApp(db);

export default async function handler(req, res) {
  server.emit('request', req, res);
}
