import assert from 'node:assert/strict';
import test from 'node:test';
import { formatMoney, localizeDollarText, setCurrency } from '../public/currency.js';

test('localizes coupon ineligibility amounts to the selected currency', () => {
  setCurrency('INR');
  const expectedMinimum = formatMoney(15);

  assert.equal(
    localizeDollarText('Minimum order of $15.00 required for "TASTE15".'),
    `Minimum order of ${expectedMinimum} required for "TASTE15".`
  );

  setCurrency('USD');
});
