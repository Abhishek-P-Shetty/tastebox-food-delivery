import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareSql } from '../src/db/database.js';

test('PostgreSQL SQL conversion preserves quoted question marks and numbers placeholders', () => {
  assert.equal(
    prepareSql("SELECT * FROM users WHERE email = ? AND note = 'value?''s'"),
    "SELECT * FROM users WHERE email = $1 AND note = 'value?''s'"
  );
});

test('PostgreSQL SQL conversion returns generated ids and ignores duplicate seed coupons', () => {
  assert.equal(
    prepareSql('INSERT INTO users (name) VALUES (?)'),
    'INSERT INTO users (name) VALUES ($1) RETURNING id'
  );
  assert.equal(
    prepareSql('INSERT OR IGNORE INTO coupons (code) VALUES (?)'),
    'INSERT INTO coupons (code) VALUES ($1) ON CONFLICT DO NOTHING'
  );
});
