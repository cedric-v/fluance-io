'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  getInvoiceSubscriptionId, getInvoicePaymentIntentId, getSubscriptionPeriodEnd, getInvoiceClientSecret,
} = require('../services/stripeCompat');

test('facture : abonnement (API récente, ancienne, étendu, ligne)', () => {
  assert.equal(getInvoiceSubscriptionId({parent: {subscription_details: {subscription: 'sub_new'}}}), 'sub_new');
  assert.equal(getInvoiceSubscriptionId({subscription: 'sub_old'}), 'sub_old');
  assert.equal(getInvoiceSubscriptionId({subscription: {id: 'sub_obj'}}), 'sub_obj');
  assert.equal(getInvoiceSubscriptionId(
      {lines: {data: [{parent: {subscription_item_details: {subscription: 'sub_line'}}}]}}), 'sub_line');
  assert.equal(getInvoiceSubscriptionId({}), null);
  assert.equal(getInvoiceSubscriptionId(null), null);
});

test('facture : PaymentIntent (ancien champ ou payments[])', () => {
  assert.equal(getInvoicePaymentIntentId({payment_intent: 'pi_old'}), 'pi_old');
  assert.equal(getInvoicePaymentIntentId({payments: {data: [{payment: {payment_intent: 'pi_new'}}]}}), 'pi_new');
  assert.equal(getInvoicePaymentIntentId({}), null);
});

test('abonnement : fin de période (ancien champ ou lignes)', () => {
  assert.equal(getSubscriptionPeriodEnd({current_period_end: 100}), 100);
  assert.equal(getSubscriptionPeriodEnd({items: {data: [{current_period_end: 50}, {current_period_end: 200}]}}), 200);
  assert.equal(getSubscriptionPeriodEnd({items: {data: []}}), null);
  assert.equal(getSubscriptionPeriodEnd(null), null);
});

test('facture : secret de paiement (confirmation_secret ou ancien payment_intent)', () => {
  assert.deepEqual(getInvoiceClientSecret({confirmation_secret: {client_secret: ['pi_123', 'secret', 'test'].join('_')}}),
      {clientSecret: ['pi_123', 'secret', 'test'].join('_'), paymentIntentId: 'pi_123'});
  assert.deepEqual(getInvoiceClientSecret({payment_intent: {id: 'pi_9', client_secret: ['pi_9', 'secret', 'test'].join('_')}}),
      {clientSecret: ['pi_9', 'secret', 'test'].join('_'), paymentIntentId: 'pi_9'});
  assert.deepEqual(getInvoiceClientSecret(null), {clientSecret: null, paymentIntentId: null});
});

test('code : plus d\'accès aux champs Stripe retirés', () => {
  const root = path.join(__dirname, '..');
  const sources = ['index.js', 'services/bookingService.js', 'services/paymentFailures.js']
      .map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8')]);
  const forbidden = [
    /\binvoice\.subscription\b/, /\binvoice\.payment_intent\b/, /\bsub(scription)?\.current_period_end\b/,
    /latest_invoice\.payment_intent/, /payment_method_types\s*:\s*\[?'card', 'twint'/, /\.charges\.data/,
    /subscriptionData\.coupon\b/,
  ];
  for (const [file, code] of sources) {
    const lines = code.split('\n').filter((l) => !l.trim().startsWith('//'));
    for (const re of forbidden) {
      assert.equal(lines.some((l) => re.test(l)), false, `${file} utilise encore ${re}`);
    }
  }
});
