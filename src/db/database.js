import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const { Pool } = pg;
const transactionClient = new AsyncLocalStorage();
const tablesWithSerialIds = new Set([
  'users',
  'addresses',
  'restaurants',
  'menu_items',
  'wishlist',
  'cart_items',
  'orders',
  'order_items',
  'payments',
  'order_status_history',
  'audit_logs',
  'reviews'
]);

export function prepareSql(sql) {
  let query = sql.replace(/\bdatetime\(\s*'now'\s*\)/gi, 'tb_now()');
  query = query.replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/i, 'INSERT INTO');

  let index = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let converted = '';
  for (let i = 0; i < query.length; i += 1) {
    const char = query[i];
    if (char === "'" && !inDoubleQuote) {
      if (inSingleQuote && query[i + 1] === "'") {
        converted += "''";
        i += 1;
        continue;
      }
      inSingleQuote = !inSingleQuote;
    } else if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
    }

    if (char === '?' && !inSingleQuote && !inDoubleQuote) {
      index += 1;
      converted += `$${index}`;
    } else {
      converted += char;
    }
  }

  if (/\bINSERT\s+INTO\b/i.test(converted) && !/\bON\s+CONFLICT\b/i.test(converted)) {
    const table = converted.match(/\bINSERT\s+INTO\s+([a-z_][a-z0-9_]*)/i)?.[1]?.toLowerCase();
    if (table && tablesWithSerialIds.has(table) && !/\bRETURNING\b/i.test(converted)) {
      converted = `${converted.trim().replace(/;$/, '')} RETURNING id`;
    }
  }

  if (/\bINSERT\s+INTO\s+coupons\b/i.test(converted) && /\bVALUES\b/i.test(converted)) {
    converted = converted.replace(/;\s*$/, '').replace(/\s*$/, ' ON CONFLICT DO NOTHING');
  }

  return converted;
}

/**
 * Open a PostgreSQL connection pool. Tables are provisioned by supabase-schema.sql.
 */
export async function openDatabase(connectionString = process.env.DATABASE_URL) {
  if (connectionString === ':memory:') {
    const { openTestDatabase } = await import('./sqliteTestDatabase.js');
    return openTestDatabase();
  }

  if (!connectionString) {
    throw new Error('DATABASE_URL is required to connect to PostgreSQL.');
  }

  const databaseUrl = new URL(connectionString);
  for (const parameter of ['ssl', 'sslcert', 'sslkey', 'sslmode', 'sslrootcert']) {
    databaseUrl.searchParams.delete(parameter);
  }

  const pool = new Pool({
    connectionString: databaseUrl.toString(),
    ssl: {
      ca: readFileSync(new URL('./supabase-prod-ca-2021.crt', import.meta.url), 'utf8'),
      rejectUnauthorized: true
    },
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000
  });
  pool.on('error', (error) => {
    console.error('Unexpected error from an idle PostgreSQL client:', error);
  });

  const db = {
    prepare(sql) {
      const prepared = prepareSql(sql);
      return {
        async get(...params) {
          const result = await (transactionClient.getStore() || pool).query(prepared, params);
          return result.rows[0];
        },
        async all(...params) {
          const result = await (transactionClient.getStore() || pool).query(prepared, params);
          return result.rows;
        },
        async run(...params) {
          const result = await (transactionClient.getStore() || pool).query(prepared, params);
          return {
            changes: result.rowCount,
            lastInsertRowid: result.rows[0]?.id
          };
        }
      };
    },
    async exec(sql) {
      return (transactionClient.getStore() || pool).query(prepareSql(sql));
    },
    async close() {
      await pool.end();
    },
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await transactionClient.run(client, fn);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          console.error('Failed to roll back PostgreSQL transaction:', rollbackError);
        }
        throw error;
      } finally {
        client.release();
      }
    },
    async checkConnection() {
      await pool.query('SELECT 1');
      return true;
    }
  };

  try {
    await db.checkConnection();
  } catch (error) {
    await pool.end();
    throw error;
  }

  return db;
}

export function safeJsonParse(value, fallback = []) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function runInTransaction(db, fn) {
  return db.transaction(fn);
}
