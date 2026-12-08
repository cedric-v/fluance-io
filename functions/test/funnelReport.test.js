'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  sanitizeAttribution, buildPurchaseRecord, buildFunnel, formatFunnelText, formatFunnelHtml,
} = require('../services/funnelReport');

test('attribution : seules des valeurs UTM sûres sont conservées', () => {
  assert.deepEqual(sanitizeAttribution({
    utm_source: 'fluance', utm_medium: 'email', utm_campaign: 'two_practices', utm_content: 'challenge21_intro',
    utm_term: 'ignoré', gclid: 'x',
  }), {utm_source: 'fluance', utm_medium: 'email', utm_campaign: 'two_practices', utm_content: 'challenge21_intro'});
  assert.deepEqual(sanitizeAttribution({utm_source: '<script>', utm_medium: 'a'.repeat(101), utm_campaign: 42}), {});
  assert.deepEqual(sanitizeAttribution(null), {});
  assert.deepEqual(sanitizeAttribution('x'), {});
});

test('achat : enregistrement depuis une session Stripe, canal déduit', () => {
  const email = buildPurchaseRecord({
    id: 'cs_1', mode: 'payment', amount_total: 1900, currency: 'chf',
    metadata: {system: 'firebase', product: '21jours', utm_source: 'fluance', utm_medium: 'email',
      utm_campaign: 'five_days', utm_content: 'challenge21_intro'},
  });
  assert.equal(email.channel, 'email');
  assert.equal(email.amount, 19);
  assert.equal(email.currency, 'CHF');
  assert.equal(email.attribution.utm_campaign, 'five_days');
  assert.equal(buildPurchaseRecord({id: 'cs_2', metadata: {system: 'firebase', product: 'complet'}}).channel, 'direct');
  assert.equal(buildPurchaseRecord({id: 'cs_3', metadata: {system: 'firebase', product: 'x', utm_source: 'google'}})
      .channel, 'autre_campagne');
  // pas un achat en ligne Fluance
  assert.equal(buildPurchaseRecord({id: 'cs_4', metadata: {system: 'autre'}}), null);
  assert.equal(buildPurchaseRecord({id: 'cs_5', metadata: {system: 'firebase', type: 'course_booking'}}), null);
  assert.equal(buildPurchaseRecord(null), null);
});

const data = {
  confirmations: [
    {sourceOptin: '2pratiques', confirmed: true}, {sourceOptin: '2pratiques', confirmed: false},
    {sourceOptin: '5joursofferts', confirmed: true}, {sourceOptin: 'inscription_gratuite', confirmed: true},
    {sourceOptin: 'blog_vie-explosive', confirmed: false},
  ],
  sends: [
    {type: 'marketing_sequence', sequence: 'two_practices', step: 'five_days_invite'},
    {type: 'marketing_sequence', sequence: 'two_practices', step: 'five_days_invite'},
    {type: 'client_offer', offer: 'complet'},
  ],
  purchases: [
    {product: '21jours', variant: null, amount: 19, channel: 'email',
      attribution: {utm_campaign: 'two_practices', utm_content: 'challenge21_intro'}},
    {product: 'complet', variant: 'ma_pratique_mensuel', amount: 14.9, channel: 'direct', attribution: {}},
  ],
};

test('entonnoir : étapes, taux, séquences et achats attribués', () => {
  const funnel = buildFunnel(data);
  const [optins, confirmed, , emailPurchases, allPurchases] = funnel.global;
  assert.equal(optins.count, 5);
  assert.equal(confirmed.count, 3);
  assert.equal(confirmed.ofPrevious, 60);
  assert.equal(emailPurchases.count, 1);
  assert.equal(allPurchases.count, 2);
  assert.deepEqual(funnel.sends[0], {label: 'two_practices / five_days_invite', count: 2});
  assert.ok(funnel.sends.some((s) => s.label === 'offres clients / complet'));
  const two = funnel.prospects.find((g) => g.group === '2 pratiques offertes');
  assert.equal(two.stages[1].ofPrevious, 50);
  assert.ok(funnel.prospects.some((g) => g.group === 'Compte gratuit « Ma pratique »'));
  assert.ok(funnel.purchases.some((p) => p.label.startsWith('two_practices / challenge21_intro → 21jours')));
  assert.ok(funnel.purchases.some((p) => p.label.startsWith('(direct / sans campagne)')));
  assert.equal(funnel.hasAttribution, true);
});

test('entonnoir vide : pas de division par zéro, rendu texte et HTML', () => {
  const funnel = buildFunnel({});
  assert.equal(funnel.global[1].ofPrevious, null);
  const text = formatFunnelText(funnel);
  assert.match(text, /Aucun achat enregistré/);
  const html = formatFunnelHtml(buildFunnel(data));
  assert.match(html, /Étapes de conversion/);
  assert.match(html, /5\. Achats au total/);
  assert.match(formatFunnelText(buildFunnel(data)), /60 % de l'étape précédente/);
});

test('échappement HTML des libellés', () => {
  const html = formatFunnelHtml(buildFunnel({
    sends: [{type: 'marketing_sequence', sequence: '<b>x</b>', step: 'y'}],
  }));
  assert.equal(html.includes('<b>x</b>'), false);
});
