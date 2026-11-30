import { subtotal, applyTax } from './pricing.js';

export function createCart() {
  return { items: [] };
}

export function addItem(cart, { sku, price, qty = 1 }) {
  if (!sku) throw new Error('sku required');
  if (!(price >= 0)) throw new Error('price must be >= 0');
  const existing = cart.items.find((it) => it.sku === sku);
  if (existing) existing.qty += qty;
  else cart.items.push({ sku, price, qty });
  return cart;
}

export function total(cart) {
  return applyTax(subtotal(cart.items));
}
