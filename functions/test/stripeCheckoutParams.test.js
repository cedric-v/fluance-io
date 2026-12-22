'use strict';

/**
 * Garde-fou : depuis l'API Stripe 2026-09-30 (SDK stripe v23), Checkout Sessions
 * refuse `payment_method_types` (erreur « no longer supported »). Il faut
 * `allowed_payment_method_types` (ou `excluded_payment_method_types`).
 * `payment_method_types` reste valide sur PaymentIntents / Subscriptions
 * (bookingService.js) : on ne contrôle donc que index.js et paymentFailures.js,
 * où seules des Checkout Sessions sont créées.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

for (const file of ['index.js', 'services/paymentFailures.js']) {
  test(`${file} n'utilise plus payment_method_types pour les Checkout Sessions`, () => {
    const code = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const offending = code.split('\n')
        .map((line, i) => ({line, n: i + 1}))
        .filter(({line}) => /(?<!allowed_)(?<!excluded_)payment_method_types/.test(line) &&
          !line.trim().startsWith('//'));
    assert.deepEqual(offending.map((o) => o.n), [], 'payment_method_types interdit sur Checkout Sessions');
  });
}
