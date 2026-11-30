import test from 'node:test';
import assert from 'node:assert/strict';
import { createCart, addItem } from '../src/cart.js';
import { formatReceipt } from '../src/receipts.js';

test('receipt lists items and totals', () => {
  const c = addItem(createCart(), { sku: 'mug', price: 10, qty: 2 });
  const r = formatReceipt(c);
  assert.match(r, /mug x2/);
  assert.match(r, /Total  21\.40/);
});
