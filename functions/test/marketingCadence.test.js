'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {reserveMarketing, sequenceOffer, canReserve} = require('../services/marketingCadence');
const {CONTENT, POST_CHALLENGE, URLS} = require('../services/marketingContent');
const {renderMessage} = require('../services/marketingSequences');

test('48 heures entre parcours et sept jours pour une même offre', () => {
  const hour = 3600000;
  const state = {lastAt: 0, offers: {complet: 0}};
  assert.equal(canReserve(state, null, 48 * hour - 1), false);
  assert.equal(canReserve(state, '21jours', 48 * hour), true);
  assert.equal(canReserve(state, 'complet', 168 * hour - 1), false);
  assert.equal(canReserve(state, 'complet', 168 * hour), true);
  assert.equal(sequenceOffer('challenge21-intro-after5'), '21jours');
  assert.equal(sequenceOffer('free-upgrade-last'), 'complet');
  assert.equal(sequenceOffer('unlimited-intro'), 'complet');
  assert.equal(sequenceOffer('blog-value'), null);
});

test('le second parcours ne crée pas de jeton quand le créneau est pris', async () => {
  let state;
  let tokens = 0;
  const db = {
    collection: () => ({doc: (id) => id}),
    runTransaction: async (cb) => cb({
      get: async () => ({data: () => state}),
      set: (ref, data, opts) => {
        assert.equal(opts.merge, true);
        state = data;
      },
      create: () => tokens++,
    }),
  };
  assert.ok(await reserveMarketing(db, 'id', 'complet', 'token', {}));
  assert.equal(await reserveMarketing(db, 'id', 'pro', 'other', {}), false);
  assert.equal(tokens, 1);
});

test('après le défi, une pratique à J+4 et des conditions lisibles en HTML et texte', () => {
  const practice = POST_CHALLENGE[4]({firstName: ''});
  assert.equal(practice.ctaUrl, URLS.myPractice);
  assert.doesNotMatch(practice.paragraphs.join(' '), /Illimité/);
  const content = CONTENT['unlimited-intro']({firstName: ''});
  const message = renderMessage(content, {campaign: 'test', unsubscribeUrl: 'https://example.org'});
  for (const body of [message.text, message.templateVars.bodyHtml]) {
    assert.match(body, /14,90 CHF/);
    assert.match(body, /119 CHF/);
    assert.match(body, /moyen de paiement/);
  }
});
