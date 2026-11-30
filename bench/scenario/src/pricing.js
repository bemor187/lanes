import { config } from './config.js';

export function subtotal(items) {
  return round(items.reduce((sum, it) => sum + it.price * it.qty, 0));
}

export function applyTax(amount) {
  return round(amount * (1 + config.taxRate));
}

export function round(n) {
  return Math.round(n * 100) / 100;
}
