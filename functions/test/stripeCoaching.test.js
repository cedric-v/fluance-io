const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '../services/stripePrices.js'), 'utf8');

test('prix Stripe Croissance et Immersion déclarés avec les bons montants', () => {
  const expect = {
    croissance_unique: 87500, croissance_3x: 29900, immersion_unique: 250000, immersion_3x: 85000,
  };
  for (const [key, amount] of Object.entries(expect)) {
    const m = new RegExp(`'${key}': \\{[^}]*?amount: (\\d+)`, 's').exec(src);
    assert.ok(m, `${key} manquant`);
    assert.equal(Number(m[1]), amount);
  }
});
