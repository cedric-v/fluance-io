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

test('paiement échoué (payment_failed) : reprise possible', async () => {
  const failed = {...pending, status: 'payment_failed'};
  const result = await findResumablePayment(failed, stripeWith('requires_payment_method'), 'single');
  assert.equal(result.resumed, true);
});

test('lien de reprise : réservation introuvable, identifiant invalide, paiement terminé', async () => {
  const {getResumablePaymentByBookingId} = require('../services/bookingService');
  const dbWith = (data) => ({
    collection: () => ({doc: (id) => ({get: async () => ({exists: !!data, id, data: () => data})})}),
  });
  const badId = await getResumablePaymentByBookingId(dbWith(pending), stripeWith('requires_payment_method'), '../x');
  assert.equal(badId, null);
  assert.equal(await getResumablePaymentByBookingId(dbWith(undefined), stripeWith('requires_payment_method'), 'abc1234567890'), null);
  assert.equal(await getResumablePaymentByBookingId(dbWith(pending), stripeWith('succeeded'), 'abc1234567890'), null);
  const ok = await getResumablePaymentByBookingId(
      dbWith({...pending, courseName: 'Cours Fluance', amount: 2500, email: 'secret@example.com'}),
      stripeWith('requires_action'), 'abc1234567890');
  assert.equal(ok.clientSecret, pending.stripeClientSecret);
  assert.equal(ok.amount, 2500);
  assert.equal('email' in ok, false, 'aucune coordonnée dans la réponse');
});
