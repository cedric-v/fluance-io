'use strict';

/**
 * Garde-fou : chaque fonction appelée par le site (`httpsCallable('nom')`) doit
 * exister dans le code des fonctions. Une suppression accidentelle (ex.
 * createStripeCheckoutSession retirée par erreur avec le webhook PayPal) ne
 * se voit pas tant que l'ancienne version reste déployée, puis casse tous
 * les achats au premier nettoyage.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const SRC = path.join(ROOT, 'src');
const FUNCTIONS_SOURCES = ['index.js', 'blogLeadHub.js'].map((f) => path.join(__dirname, '..', f));

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(njk|md|js|mjs|html)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('toutes les fonctions callable appelées par le front existent dans le code', () => {
  const called = new Set();
  for (const file of walk(SRC)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/httpsCallable\(\s*['"]([A-Za-z0-9_]+)['"]/g)) called.add(m[1]);
  }
  assert.ok(called.size > 5, 'le scan du front doit trouver des callables');

  const code = FUNCTIONS_SOURCES.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const missing = [...called].filter((name) => !new RegExp(`exports\\.${name}\\s*=`).test(code));
  assert.deepEqual(missing, [], `Callables appelés par le site mais absents du code : ${missing.join(', ')}`);
});

test('toutes les fonctions HTTP appelées en direct (cloudfunctions.net/...) existent dans le code', () => {
  const called = new Set();
  for (const file of walk(SRC)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/cloudfunctions\.net\/([A-Za-z0-9_]+)/g)) called.add(m[1]);
  }
  assert.ok(called.size > 3, 'le scan du front doit trouver des fonctions HTTP');
  const code = FUNCTIONS_SOURCES.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const missing = [...called].filter((name) => !new RegExp(`exports\\.${name}\\s*=`).test(code));
  assert.deepEqual(missing, [], `Fonctions HTTP appelées par le site mais absentes du code : ${missing.join(', ')}`);
});

test('createStripeCheckoutSession et validatePartnerCode sont exportées', () => {
  const code = fs.readFileSync(FUNCTIONS_SOURCES[0], 'utf8');
  assert.match(code, /exports\.createStripeCheckoutSession\s*=/);
  assert.match(code, /exports\.validatePartnerCode\s*=/);
});
