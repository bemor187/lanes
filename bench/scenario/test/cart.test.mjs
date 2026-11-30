import test from 'node:test';
import assert from 'node:assert/strict';
import { createCart, addItem, total } from '../src/cart.js';

test('adding the same sku merges quantity', () => {
  const c = createCart();
  addItem(c, { sku: 'mug', price: 10, qty: 1 });
  addItem(c, { sku: 'mug', price: 10, qty: 2 });
  assert.equal(c.items.length, 1);
  assert.equal(c.items[0].qty, 3);
});

test('total includes tax', () => {
  const c = addItem(createCart(), { sku: 'mug', price: 100, qty: 1 });
  assert.equal(total(c), 107);
});
