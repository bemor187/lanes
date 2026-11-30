import test from 'node:test';
import assert from 'node:assert/strict';
import { subtotal, applyTax } from '../src/pricing.js';

test('subtotal sums price * qty', () => {
  assert.equal(subtotal([{ price: 2.5, qty: 2 }, { price: 1, qty: 3 }]), 8);
});

test('applyTax adds 7%', () => {
  assert.equal(applyTax(100), 107);
});
