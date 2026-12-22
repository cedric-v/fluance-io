'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  getClientIp, isLocalRuntime, hasProvenEmail, toPublicPassStatus, buildCancelConfirmationPage,
} = require('../services/requestSecurity');
const {getPartnerCode} = require('../services/bookingService');

function fakeDb(docs) {
  return {
    collection: () => ({
      where: (field, op, value) => ({
        limit: () => ({
          get: async () => ({
            docs: docs.filter((doc) => doc[field] === value).map((doc) => ({data: () => doc})),
          }),
        }),
      }),
    }),
  };
}

test('getClientIp ignore les valeurs envoyées par le client', () => {
  assert.equal(getClientIp({headers: {'x-forwarded-for': '10.0.0.1, 203.0.113.7'}}), '203.0.113.7');
  assert.equal(getClientIp({headers: {'x-forwarded-for': '203.0.113.7'}}), '203.0.113.7');
  assert.equal(getClientIp({headers: {'x-real-ip': '10.0.0.1'}, ip: '203.0.113.7'}), '203.0.113.7');
  assert.equal(getClientIp(undefined), 'unknown');
});

test('isLocalRuntime ne dépend que de l\'émulateur', () => {
  assert.equal(isLocalRuntime({FUNCTIONS_EMULATOR: 'true'}), true);
  assert.equal(isLocalRuntime({}), false);
});

test('hasProvenEmail : email vérifié ou token d\'inscription utilisé', async () => {
  const used = {userId: 'u1', email: 'Lea@example.test', used: true};
  const token = {uid: 'u1', email: 'lea@example.test', email_verified: false};
  assert.equal(await hasProvenEmail(fakeDb([]), {...token, email_verified: true}), true);
  assert.equal(await hasProvenEmail(fakeDb([used]), token), true);
  assert.equal(await hasProvenEmail(fakeDb([]), token), false);
  assert.equal(await hasProvenEmail(fakeDb([{...used, used: false}]), token), false);
  assert.equal(await hasProvenEmail(fakeDb([{...used, userId: 'u2'}]), token), false);
  assert.equal(await hasProvenEmail(fakeDb([used]), {...token, email: 'autre@example.test'}), false);
  assert.equal(await hasProvenEmail(fakeDb([]), null), false);
});

test('chaque endpoint protégé par verifyIdToken exige aussi un email prouvé', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const calls = source.match(/await verifyIdToken\(req\)/g) || [];
  const proofs = source.match(/await hasProvenEmail\(db, idToken\)/g) || [];
  assert.equal(calls.length, 5);
  assert.equal(proofs.length, calls.length);
});

test('toPublicPassStatus ne révèle ni nom, ni identifiant, ni usage', () => {
  const publicStatus = toPublicPassStatus({
    hasActivePass: true, isFirstVisit: false, canUseTrial: false, message: 'Flow Pass : 3/10',
    firstName: 'Léa', lastName: 'Martin', availablePasses: [{passId: 'p1'}],
    pass: {passId: 'p1', passType: 'flow_pass', passName: 'Flow Pass', sessionsRemaining: 3},
  });
  assert.deepEqual(publicStatus.pass, {passType: 'flow_pass', passName: 'Flow Pass'});
  assert.doesNotMatch(JSON.stringify(publicStatus), /Léa|Martin|p1|3\/10|sessions/);
});

test('page d\'annulation : formulaire POST, token assaini', () => {
  const page = buildCancelConfirmationPage('abc"><script>x</script>');
  assert.match(page, /<form method="post">/);
  assert.doesNotMatch(page, /<script/);
});

test('l\'annulation par lien n\'a lieu qu\'en POST', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const body = source.slice(source.indexOf('exports.cancelBookingByToken'));
  assert.ok(body.indexOf('req.method !== \'POST\'') < body.indexOf('bookingService.cancelBooking('));
});

test('getPartnerCode : insensible à la casse, inconnu = null', () => {
  assert.equal(getPartnerCode(' duplex10 ').discountPercent, 10);
  assert.equal(getPartnerCode('constructor'), null);
  assert.equal(getPartnerCode(undefined), null);
});
