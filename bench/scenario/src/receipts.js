import { subtotal } from './pricing.js';
import { total } from './cart.js';

export function formatReceipt(cart) {
  const lines = cart.items.map((it) => `${it.sku} x${it.qty}  ${(it.price * it.qty).toFixed(2)}`);
  lines.push(`Subtotal  ${subtotal(cart.items).toFixed(2)}`);
  lines.push(`Total  ${total(cart).toFixed(2)}`);
  return lines.join('\n');
}
