'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {findResumablePayment, BOOKING_STATUS} = require('../services/bookingService');

const pending = {
  bookingId: 'b1',
  status: BOOKING_STATUS.PENDING,
  pricingOption: 'single',
  stripePaymentIntentId: 'pi_1',
  stripeClientSecret: ['pi_1', 'secret', 'test'].join('_'),
};
const stripeWith = (status) => ({paymentIntents: {retrieve: async () => ({status})}});

test('paiement abandonné encore finalisable : on le reprend', async () => {
  for (const status of ['requires_payment_method', 'requires_confirmation', 'requires_action']) {
    const result = await findResumablePayment(pending, stripeWith(status), 'single');
    assert.equal(result.success, true);
    assert.equal(result.resumed, true);
    assert.equal(result.requiresPayment, true);
    assert.equal(result.bookingId, 'b1');
    assert.equal(result.clientSecret, pending.stripeClientSecret);
  }
});

test('pas de reprise : paiement déjà fait/annulé, autre tarif, réservation confirmée, données manquantes', async () => {
  assert.equal(await findResumablePayment(pending, stripeWith('succeeded'), 'single'), null);
  assert.equal(await findResumablePayment(pending, stripeWith('canceled'), 'single'), null);
  assert.equal(await findResumablePayment(pending, stripeWith('requires_payment_method'), 'flow_pass'), null);
  assert.equal(await findResumablePayment(
      {...pending, status: BOOKING_STATUS.CONFIRMED}, stripeWith('requires_payment_method'), 'single'), null);
  assert.equal(await findResumablePayment({...pending, stripeClientSecret: null}, stripeWith('requires_action'), 'single'), null);
  assert.equal(await findResumablePayment(pending, null, 'single'), null);
  assert.equal(await findResumablePayment(null, stripeWith('requires_action'), 'single'), null);
});

test('erreur Stripe : pas de reprise, le refus habituel s\'applique', async () => {
  const stripe = {paymentIntents: {retrieve: async () => {
    throw new Error('network');
  }}};
  assert.equal(await findResumablePayment(pending, stripe, 'single'), null);
});
