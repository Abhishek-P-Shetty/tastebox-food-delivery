import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOW_DEMO_DATA, checkProductionEnvironment, COOKIE_SECURE, IS_PRODUCTION } from './config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DB_PATH || path.resolve(__dirname, '..', 'data', 'tastebox.db');

// ---- Environment checks (fail fast in production) ----
const { errors, warnings } = checkProductionEnvironment({ dbPath: DB_PATH, port: PORT });
for (const w of warnings) console.warn(`[config warning] ${w}`);
if (errors.length) {
  console.error('\nTasteBox cannot start because the production configuration is unsafe:');
  for (const e of errors) console.error(`  - ${e}`);
  console.error('\nSee .env.example. Generate a secret with:\n  node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'base64url\'))"\n');
  process.exit(1);
}

// Loaded only after the checks pass, so an unsafe config prints a clear message instead of a stack trace.
const { openDatabase } = await import('./db/database.js');
const { seedDatabase } = await import('./db/seed.js');
const { createApp } = await import('./app.js');
const { bootstrapAdmin } = await import('./db/bootstrapAdmin.js');

const db = openDatabase(DB_PATH);
let seedResult = { seeded: false };
let adminResult = null;
if (ALLOW_DEMO_DATA) {
  seedResult = seedDatabase(db);
} else {
  adminResult = bootstrapAdmin(db);
  if (adminResult.error) {
    console.error(`Cannot start: ${adminResult.error}`);
    db.close();
    process.exit(1);
  }
}
const server = createApp(db);

server.listen(PORT, () => {
  console.log(`========================================================`);
  console.log(`  TasteBox Food Delivery System is running!`);
  console.log(`  Mode: ${IS_PRODUCTION ? 'production' : 'development'}  |  Secure cookies: ${COOKIE_SECURE ? 'on' : 'off'}`);
  console.log(`  URL: http://localhost:${PORT}`);
  console.log(`  Database: ${DB_PATH} (${seedResult.seeded ? 'newly seeded' : 'ready'})`);
  if (adminResult?.created) console.log(`  First admin account created: ${adminResult.email}`);
  if (ALLOW_DEMO_DATA) {
    console.log(`  Demo Logins (development only):`);
    console.log(`    Customer: customer@tastebox.app / Customer@123`);
    console.log(`    Owner:    owner@tastebox.app    / Owner@123`);
    console.log(`    Admin:    admin@tastebox.app    / Admin@123`);
  }
  console.log(`========================================================`);
});

function shutdown() {
  console.log('\nShutting down TasteBox server cleanly...');
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
