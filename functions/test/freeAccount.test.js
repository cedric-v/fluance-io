'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {buildFreeAccountContactProps, contactDataToMap, buildVerificationEmail, SOURCE} =
  require('../services/freeAccount');
const {resolveSequence, pickDueStep} = require('../services/marketingSequences');
const {CONTENT} = require('../services/marketingContent');

const NOW = new Date('2026-12-08T10:00:00Z');

test('nouveau contact : prospect, date_optin posée, source inscription_gratuite', () => {
  const props = buildFreeAccountContactProps({}, {langue: 'fr', firstName: 'Léa', now: NOW});
  assert.equal(props.source_optin, SOURCE);
  assert.equal(props.date_optin, NOW.toISOString());
  assert.equal(props.statut, 'prospect');
  assert.equal(props.est_client, 'False');
  assert.equal(props.firstname, 'Léa');
});

test('contact existant : source fusionnée, date_optin conservée', () => {
  const props = buildFreeAccountContactProps(
      {source_optin: '2pratiques', date_optin: '2026-11-01T00:00:00Z'}, {langue: 'fr', now: NOW});
  assert.equal(props.source_optin, `2pratiques,${SOURCE}`);
  assert.equal('date_optin' in props, false);
});

test('un client n\'est jamais rétrogradé en prospect', () => {
  const props = buildFreeAccountContactProps(
      {est_client: 'True', produits_achetes: '21jours'}, {langue: 'fr', now: NOW});
  assert.equal('statut' in props, false);
  assert.equal('est_client' in props, false);
});

test('contactDataToMap et email de vérification', () => {
  assert.deepEqual(contactDataToMap([{Name: 'a', Value: '1'}, {Name: 'b', Value: '2'}]), {a: '1', b: '2'});
  assert.deepEqual(contactDataToMap(undefined), {});
  const fr = buildVerificationEmail({firstName: 'Léa', confirmationUrl: 'https://x.test/c', locale: 'fr'});
  assert.match(fr.text, /Bonjour Léa/);
  assert.match(fr.text, /https:\/\/x\.test\/c/);
  assert.match(buildVerificationEmail({confirmationUrl: 'u', locale: 'en'}).subject, /Confirm/);
});

test('séquence free_account : résolue pour un compte gratuit, priorité sur 2pratiques', () => {
  const seq = resolveSequence({source_optin: `2pratiques,${SOURCE}`, date_optin: '2026-12-07T08:00:00Z'});
  assert.equal(seq.key, 'free_account');
  assert.deepEqual(seq.steps.map((s) => s.day), [1, 4, 10, 24]);
  // le contenu de chaque étape existe
  for (const step of seq.steps) assert.equal(typeof CONTENT[step.content], 'function', step.content);
  // jour 1 : première étape due, sans confirmation requise
  const {step} = pickDueStep({
    steps: seq.steps, anchorDate: seq.anchorDate, today: new Date('2026-12-08T12:00:00Z'),
    sentStepIds: new Set(), lastSentAt: null, confirmed: false,
  });
  assert.equal(step && step.id, 'first_practice');
});

test('étapes de promotion du compte gratuit exigent la confirmation', () => {
  const seq = resolveSequence({source_optin: SOURCE, date_optin: '2026-11-20T08:00:00Z'});
  const gated = seq.steps.filter((s) => s.needsConfirmation).map((s) => s.id);
  assert.deepEqual(gated, ['upgrade_intro', 'upgrade_last']);
});
