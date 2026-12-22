'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {getClientIp, isLocalRuntime, hasProvenEmail} = require('../services/requestSecurity');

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
  assert.equal(calls.length, 4);
  assert.equal(proofs.length, calls.length);
});
