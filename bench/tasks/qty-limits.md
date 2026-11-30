# Task: qty-limits

Cap how many of one item a cart can hold, in `src/cart.js`:

- `addItem` must throw an error if a line's quantity would go above the max (default 10).
- The max should be a store-wide setting. Store-wide settings live in `src/config.js`.
- Add tests to `test/cart.test.mjs`.
- All tests must pass: `npm test`
