'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {mailjetAllowsMarketing} = require('../services/marketingPermissions');

const env = {MAILJET_API_KEY: 'test', MAILJET_API_SECRET: 'test'};
const email = 'a+b@example.org';
const active = {ListID: 42, IsActive: true, IsUnsub: false};
function check(rows, overrides = {}) {
  const contact = {Email: email, IsExcludedFromCampaigns: false, IsSpamComplaining: false, ...overrides};
  return mailjetAllowsMarketing(email, 42, env, async (url) => {
    const parsed = new URL(url);
    assert.ok(parsed.pathname.startsWith('/v3/REST/contact/a%2Bb%40example.org'));
    const offset = Number(parsed.searchParams.get('Offset'));
    const Data = parsed.pathname.endsWith('/getcontactslists') ?
      rows.slice(offset, offset + 100) : [contact];
    return Response.json({Data});
  });
}

test('retrait direct Mailjet, même si IsActive reste vrai', async () => {
  assert.equal(await check([{...active, IsUnsub: true}]), false);
  assert.equal(await check([{...active, IsActive: false}]), false);
  assert.equal(await check([{ListID: 42}]), false);
  assert.equal(await check([active]), true);
});

test('autre liste, pagination et exclusion globale', async () => {
  const others = Array(100).fill({...active, ListID: 7, IsUnsub: true});
  assert.equal(await check([...others, {...active, IsUnsub: true}]), false);
  assert.equal(await check([...others, active]), true);
  assert.equal(await check([active], {IsExcludedFromCampaigns: true}), false);
  assert.equal(await check([active], {IsSpamComplaining: true}), false);
});

test('une panne ou une réponse invalide ne donne aucune autorisation', async () => {
  for (const response of [Response.json({}), new Response(null, {status: 503})]) {
    await assert.rejects(mailjetAllowsMarketing(email, 42, env, async () => response));
  }
});

test('les deux contrôles sont nécessaires et une panne Mailjet suspend le marketing', async () => {
  const {allowsMarketing} = require('../services/marketingPermissions');
  const yes = async () => true;
  const no = async () => false;
  assert.equal(await allowsMarketing(email, 42, yes, yes), false);
  assert.equal(await allowsMarketing(email, 42, no, no), false);
  assert.equal(await allowsMarketing(email, 42, no, yes), true);
  assert.equal(await allowsMarketing(email, 42, no, async () => {
    throw new Error('offline');
  }), false);
});
