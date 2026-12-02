import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const schemaPath = new URL('../../supabase-schema.sql', import.meta.url);

export function openTestDatabase() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');

  const schema = fs.readFileSync(fileURLToPath(schemaPath), 'utf8')
    .replace(/CREATE OR REPLACE FUNCTION tb_now\(\)[\s\S]*?\$\$;\s*/i, '')
    .replace(/\b([a-z_][a-z0-9_]*)\s+SERIAL\s+PRIMARY KEY\b/gi, '$1 INTEGER PRIMARY KEY AUTOINCREMENT')
    .replace(/\bDOUBLE PRECISION\b/gi, 'REAL')
    .replace(/\bDEFAULT tb_now\(\)/gi, "DEFAULT (datetime('now'))")
    .replace(/^ALTER TABLE .* ENABLE ROW LEVEL SECURITY;\r?\n/gm, '');

  db.exec(schema);

  return {
    prepare(sql) {
      const statement = db.prepare(sql.replace(/\s+FOR UPDATE(?:\s+OF\s+[a-z_,\s]+)?/gi, ''));
      return {
        get(...params) {
          return statement.get(...params);
        },
        all(...params) {
          return statement.all(...params);
        },
        run(...params) {
          const result = statement.run(...params);
          return {
            changes: result.changes,
            lastInsertRowid: result.lastInsertRowid
          };
        }
      };
    },
    exec(sql) {
      return db.exec(sql);
    },
    async transaction(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close() {
      db.close();
    }
  };
}
