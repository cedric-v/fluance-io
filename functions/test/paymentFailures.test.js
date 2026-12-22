'use strict';

/**
 * Paiements échoués, annulations et remboursements Stripe, testés à travers les
 * fonctions déployées (`webhookStripe` et `processPendingSuspensions`).
 *
 * Les tests marqués `todo` décrivent le comportement attendu
 * (docs/fonctionnel/GESTION_ECHECS_PAIEMENT.md) que le code ne respecte pas
 * encore : ils échouent sans bloquer la CI. Retirer `todo` une fois corrigé.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {emails, reset, runPendingSuspensions, sendWebhook, store, stripeCalls} = require('./helpers/paymentHarness');

const EMAIL = 'client@example.com';
const DAY = 24 * 60 * 60 * 1000;
const FAILURE_ID = `sub_1_${EMAIL}`;

const user = (extra = {}) => ({email: EMAIL, name: 'Alice Martin', products: [{name: 'complet'}], ...extra});
const subscription = (extra = {}) => ({
  id: 'sub_1',
  status: 'past_due',
  customer: 'cus_1',
  metadata: {system: 'firebase', product: 'complet', variant: 'mensuel', email: EMAIL},
  items: {data: [{price: {id: 'price_1SdZ4p2Esx6PN6y1bzRGQSC5'}}]},
  ...extra,
});
const invoice = (extra = {}) => ({
  id: 'in_1',
  customer_email: 'Client@Example.com',
  amount_due: 3000,
  currency: 'chf',
  parent: {subscription_details: {subscription: 'sub_1'}},
  lines: {data: [{pricing: {price_details: {price: 'price_1SdZ4p2Esx6PN6y1bzRGQSC5'}}}]},
  ...extra,
});
const failure = (extra = {}) => ({
  email: EMAIL, subscriptionId: 'sub_1', product: 'complet', attemptCount: 3,
  status: 'pending_suspension', suspendAt: new Date(Date.now() - DAY), ...extra,
});
const booking = (extra = {}) => ({
  bookingId: 'b1', courseId: 'c1', email: EMAIL, firstName: 'Alice', status: 'pending',
  courseName: 'Yoga', courseDate: '02/12/2026', courseTime: '18:00', amount: 2500,
  stripePaymentIntentId: 'pi_1', stripeClientSecret: 'secret_1', ...extra,
});
const paymentIntent = (extra = {}) => ({
  id: 'pi_1',
  metadata: {system: 'firebase', type: 'course_booking', bookingId: 'b1'},
  last_payment_error: {message: 'Carte refusée'},
  ...extra,
});
const names = () => stripeCalls.map((call) => call.name);
const productsOf = (uid) => store.users[uid].products.map((p) => p.name);

// ============================================================
// Entrée du webhook
// ============================================================

test('webhook : signature absente ou fausse refusée, rien n\'est écrit', async () => {
  reset({data: {bookings: {b1: booking()}}});
  for (const signature of ['', 't=1,v1=faux']) {
    const res = await sendWebhook('payment_intent.payment_failed', paymentIntent(), {signature});
    assert.equal(res.statusCode, 400);
  }
  assert.equal(store.bookings.b1.status, 'pending');
});

test('webhook : secret de signature manquant, événement refusé', async () => {
  reset({data: {bookings: {b1: booking()}}});
  delete process.env.STRIPE_WEBHOOK_SECRET;
  const res = await sendWebhook('payment_intent.payment_failed', paymentIntent());
  assert.equal(res.statusCode, 400);
  assert.equal(store.bookings.b1.status, 'pending');
});

// ============================================================
// Réservation de cours : paiement refusé
// ============================================================

test('réservation : paiement refusé, statut mis à jour et un email envoyé', async () => {
  reset({data: {bookings: {b1: booking()}, courses: {c1: {title: 'Yoga'}}}});
  const res = await sendWebhook('payment_intent.payment_failed', paymentIntent());

  assert.deepEqual(res, {statusCode: 200, body: {received: true, bookingUpdated: true}});
  assert.equal(store.bookings.b1.status, 'payment_failed');
  assert.equal(store.bookings.b1.paymentError, 'Carte refusée');
  assert.equal(store.bookings.b1.cartAbandonmentEmailSent, true);
  assert.equal(emails.length, 1);
  assert.equal(emails[0].to, EMAIL);
  assert.match(emails[0].html, /booking=b1&retry=true/);
});

test('réservation : paiement refusé puis réussi, la réservation est confirmée et comptée une fois', async () => {
  reset({data: {bookings: {b1: booking()}, courses: {c1: {title: 'Yoga', participantCount: 4}}}});
  await sendWebhook('payment_intent.payment_failed', paymentIntent());
  const res = await sendWebhook('payment_intent.succeeded', paymentIntent());

  assert.equal(res.body.bookingConfirmed, true);
  assert.equal(store.bookings.b1.status, 'confirmed');
  assert.equal(store.courses.c1.participantCount, 5);
});

test('réservation : un refus reçu en retard ne casse pas une réservation déjà payée', {
  todo: 'le refus tardif écrase le statut « confirmed »',
}, async () => {
  reset({data: {bookings: {b1: booking({status: 'confirmed'})}, courses: {c1: {title: 'Yoga'}}}});
  const res = await sendWebhook('payment_intent.payment_failed', paymentIntent());

  assert.equal(res.statusCode, 200);
  assert.equal(store.bookings.b1.status, 'confirmed');
  assert.equal(emails.length, 0);
});

test('réservation : paiement d\'une autre application ou réservation inconnue, rien ne change', async () => {
  reset({data: {bookings: {b1: booking()}}});
  const other = await sendWebhook('payment_intent.payment_failed',
      paymentIntent({metadata: {system: 'autre', bookingId: 'b1'}}));
  assert.equal(other.body.reason, 'not_fluance_system');

  const unknown = await sendWebhook('payment_intent.payment_failed',
      paymentIntent({metadata: {system: 'firebase', bookingId: 'inconnue'}}));
  assert.equal(unknown.statusCode, 200);
  assert.equal(store.bookings.b1.status, 'pending');
  assert.equal(emails.length, 0);
});

// ============================================================
// Abonnement : échec de paiement
// ============================================================

const FIRESTORE_TODO = 'Firestore refuse serverTimestamp() dans un tableau : l\'échec n\'est ni suivi ni signalé au client';

async function failRenewal(extra) {
  return sendWebhook('invoice.payment_failed', invoice(extra));
}

test('abonnement : premier échec de renouvellement suivi et signalé au client', {todo: FIRESTORE_TODO}, async () => {
  reset({data: {users: {uid1: user()}}, stripeSubscriptions: {sub_1: subscription()}});
  const res = await failRenewal();

  assert.equal(res.statusCode, 200);
  const doc = store.paymentFailures?.[FAILURE_ID];
  assert.equal(doc?.attemptCount, 1);
  assert.equal(doc.status, 'active');
  assert.equal(doc.isFirstPayment, false);
  assert.equal(doc.amount, 30);
  assert.equal(doc.emailsSent.length, 1);
  assert.equal(emails.length, 1);
  assert.match(emails[0].html, /Alice/);
  assert.match(emails[0].html, /https:\/\/portal\.stripe\.test\/session/);
  assert.match(emails[0].html, /encore 2 tentative/);
  assert.deepEqual(productsOf('uid1'), ['complet']);
});

test('abonnement : premier paiement refusé, le client reçoit un lien pour réessayer', {todo: FIRESTORE_TODO}, async () => {
  reset({stripeSubscriptions: {sub_1: subscription({status: 'incomplete'})}});
  await failRenewal();

  assert.equal(store.paymentFailures?.[FAILURE_ID]?.isFirstPayment, true);
  assert.equal(emails.length, 1);
  assert.match(emails[0].html, /https:\/\/checkout\.stripe\.test\/retry/);
});

test('abonnement : troisième échec, dernier avertissement et 3 jours de délai', {todo: FIRESTORE_TODO}, async () => {
  reset({data: {users: {uid1: user()}}, stripeSubscriptions: {sub_1: subscription()}});
  await failRenewal();
  await failRenewal();
  emails.length = 0;
  await failRenewal();

  const doc = store.paymentFailures?.[FAILURE_ID];
  assert.equal(doc?.attemptCount, 3);
  assert.equal(doc.failureReasons.length, 3);
  assert.equal(doc.status, 'pending_suspension');
  const delay = doc.suspendAt.toMillis() - Date.now();
  assert.ok(Math.abs(delay - 3 * DAY) < 2 * 60 * 60 * 1000, 'suspension dans 3 jours');
  assert.deepEqual(productsOf('uid1'), ['complet'], 'accès conservé pendant le délai');
  // La suspension n'est annoncée qu'une fois effective, et Stripe peut encore encaisser.
  assert.equal(emails.length, 1);
  assert.match(emails[0].html, /dernière tentative/);
  assert.equal(names().includes('subscriptions.update'), false);
});

test('abonnement : panne de Mailjet, l\'échec reste suivi', {todo: FIRESTORE_TODO}, async () => {
  reset({stripeSubscriptions: {sub_1: subscription()}, mailjetFails: true});
  const res = await failRenewal();

  assert.equal(res.statusCode, 200);
  assert.equal(store.paymentFailures?.[FAILURE_ID]?.attemptCount, 1);
  assert.deepEqual(store.paymentFailures[FAILURE_ID].emailsSent, []);
});

test('abonnement : échec hors Fluance, sans abonnement ou sans email, aucun suivi', async () => {
  reset({stripeSubscriptions: {sub_1: subscription({metadata: {system: 'autre'}})}});
  assert.deepEqual((await failRenewal()).body, {received: true, ignored: true});
  assert.equal((await failRenewal({parent: null, lines: {data: []}})).statusCode, 200);
  assert.equal((await failRenewal({customer_email: null})).statusCode, 400);
  assert.equal(store.paymentFailures, undefined);
  assert.equal(emails.length, 0);
});

test('abonnement : paiement reçu pendant le délai, la suspension est annulée', {
  todo: 'un paiement réussi ne clôt jamais le suivi : l\'accès serait retiré à un client à jour',
}, async () => {
  reset({
    data: {
      users: {[EMAIL]: user()},
      paymentFailures: {[FAILURE_ID]: failure({suspendAt: new Date(Date.now() + DAY)})},
    },
    stripeSubscriptions: {sub_1: subscription({status: 'active'})},
  });
  await sendWebhook('invoice.paid', invoice());
  assert.equal(store.paymentFailures[FAILURE_ID].status, 'resolved');

  store.paymentFailures[FAILURE_ID].suspendAt = new Date(Date.now() - DAY);
  await runPendingSuspensions();
  assert.deepEqual(productsOf(EMAIL), ['complet']);
  assert.equal(emails.length, 0);
});

// ============================================================
// Suspension quotidienne
// ============================================================

test('suspension : délai écoulé, accès retiré et client prévenu une seule fois', async () => {
  reset({
    data: {
      users: {[EMAIL]: user({products: [{name: 'complet'}, {name: '21jours'}]})},
      paymentFailures: {[FAILURE_ID]: failure()},
    },
    stripeSubscriptions: {sub_1: subscription()},
  });
  await runPendingSuspensions();
  await runPendingSuspensions();

  assert.deepEqual(productsOf(EMAIL), ['21jours']);
  assert.equal(store.paymentFailures[FAILURE_ID].status, 'suspended');
  assert.equal(emails.length, 1);
  assert.match(emails[0].subject, /suspendu/);
});

test('suspension : délai en cours ou dossier clos, l\'accès est conservé', async () => {
  for (const state of [{suspendAt: new Date(Date.now() + DAY)}, {status: 'resolved'}, {status: 'active'}]) {
    reset({data: {users: {[EMAIL]: user()}, paymentFailures: {[FAILURE_ID]: failure(state)}}});
    await runPendingSuspensions();
    assert.deepEqual(productsOf(EMAIL), ['complet']);
    assert.equal(emails.length, 0);
  }
});

// ============================================================
// Retrait d'accès : annulation et remboursement
// ============================================================

const UID_TODO = 'les comptes sont rangés par uid, mais l\'accès est cherché par email : il n\'est jamais retiré';

const cancel = (extra) => sendWebhook('customer.subscription.deleted', subscription(extra));
const refund = (extra) => sendWebhook('charge.refunded', {
  id: 'ch_1', amount: 1900, amount_refunded: 1900, refunded: true,
  billing_details: {email: EMAIL}, metadata: {system: 'firebase', product: '21jours'}, ...extra,
});

test('annulation : accès « complet » retiré, autres produits conservés', async () => {
  reset({data: {users: {[EMAIL]: user({products: [{name: 'complet'}, {name: '21jours'}]})}}});
  assert.equal((await cancel()).statusCode, 200);
  assert.deepEqual(productsOf(EMAIL), ['21jours']);
});

test('annulation : accès retiré pour un compte créé sur le site (rangé par uid)', {todo: UID_TODO}, async () => {
  reset({data: {users: {uid1: user()}}});
  assert.equal((await cancel()).statusCode, 200);
  assert.deepEqual(productsOf('uid1'), []);
});

test('annulation : autre application ou autre produit, accès conservé', async () => {
  for (const metadata of [
    {system: 'autre', product: 'complet', email: EMAIL},
    {system: 'firebase', product: 'rdv-clarte', email: EMAIL},
    {system: 'firebase', product: 'focus-sos', email: EMAIL},
  ]) {
    reset({data: {users: {[EMAIL]: user()}}});
    assert.equal((await cancel({metadata})).statusCode, 200);
    assert.deepEqual(productsOf(EMAIL), ['complet']);
  }
});

test('annulation : pass semestriel annulé', async () => {
  reset({data: {userPasses: {p1: {stripeSubscriptionId: 'sub_1', status: 'active', email: EMAIL}}}});
  assert.deepEqual((await cancel()).body, {received: true, passCancelled: true});
  assert.equal(store.userPasses.p1.status, 'cancelled');
});

test('remboursement : accès au produit remboursé retiré, pas les autres', async () => {
  reset({data: {users: {[EMAIL]: user({products: [{name: 'complet'}, {name: '21jours'}]})}}});
  assert.equal((await refund()).statusCode, 200);
  assert.deepEqual(productsOf(EMAIL), ['complet']);
});

test('remboursement : accès retiré pour un compte créé sur le site (rangé par uid)', {todo: UID_TODO}, async () => {
  reset({data: {users: {uid1: user({products: [{name: '21jours'}]})}}});
  await refund();
  assert.deepEqual(productsOf('uid1'), []);
});

test('remboursement partiel : l\'accès est conservé', {
  todo: 'un remboursement partiel retire l\'accès comme un remboursement total',
}, async () => {
  reset({data: {users: {[EMAIL]: user({products: [{name: '21jours'}]})}}});
  await refund({amount_refunded: 500, refunded: false});
  assert.deepEqual(productsOf(EMAIL), ['21jours']);
});

test('remboursement : autre application ou abonnement, accès conservé', async () => {
  for (const metadata of [{system: 'autre', product: '21jours'}, {system: 'firebase', product: 'complet'}]) {
    reset({data: {users: {[EMAIL]: user({products: [{name: 'complet'}, {name: '21jours'}]})}}});
    assert.equal((await refund({metadata})).body.ignored, true);
    assert.deepEqual(productsOf(EMAIL), ['complet', '21jours']);
  }
});

// ============================================================
// Paiements en plusieurs fois
// ============================================================

test('paiement en 3 fois : arrêt programmé au 3e paiement seulement, sans double compte', async () => {
  reset({stripeSubscriptions: {
    sub_1: subscription({metadata: {system: 'firebase', product: 'focus-sos', variant: '3x', email: EMAIL}}),
  }});
  for (const id of ['in_1', 'in_2', 'in_2']) await sendWebhook('invoice.paid', invoice({id}));
  assert.equal(names().includes('subscriptions.update'), false);

  await sendWebhook('invoice.paid', invoice({id: 'in_3'}));
  assert.equal(store.subscriptionPayments.sub_1.paymentCount, 3);
  const update = stripeCalls.find((call) => call.name === 'subscriptions.update');
  assert.deepEqual(update.args, ['sub_1', {cancel_at_period_end: true}]);
});
