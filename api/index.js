process.env.NODE_ENV ||= 'production';
process.env.TRUST_PROXY ||= 'true';
process.env.COOKIE_SECURE ||= 'true';

const { ALLOW_DEMO_DATA } = await import('../src/config.js');
const { openDatabase } = await import('../src/db/database.js');
const { seedDatabase } = await import('../src/db/seed.js');
const { bootstrapAdmin } = await import('../src/db/bootstrapAdmin.js');
const { createApp } = await import('../src/app.js');

const db = await openDatabase();
if (ALLOW_DEMO_DATA) {
  await seedDatabase(db);
} else {
  const adminResult = await bootstrapAdmin(db);
  if (adminResult.error) {
    await db.close();
    throw new Error(adminResult.error);
  }
}
const server = createApp(db);

export default async function handler(req, res) {
  server.emit('request', req, res);
}
