'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const seqLib = require('../services/marketingSequences');
const {withUtm} = require('../services/marketingContent');
const {listAllMailjetContacts} = require('../services/mailjetContacts');

const {
  parseContactDate, resolveSequence, pickDueStep, pickNextOffer, runProspectSequences, runClientOffers,
} = seqLib;

const d = (iso) => new Date(`${iso}T09:00:00`);

// --- Faux Firestore minimal ------------------------------------------------
function fakeDb(initial = {}) {
  const store = new Map(Object.entries(initial));
  const ref = (path) => ({path, set: async (data) => void store.set(path, data)});
  return {
    store,
    collection: (name) => ({doc: (id) => ref(`${name}/${id}`)}),
    getAll: async (...refs) => refs.map((r) => ({
      ref: r,
      exists: store.has(r.path),
      data: () => store.get(r.path),
    })),
  };
}

function makeDeps(db, overrides = {}) {
  const sent = [];
  return {
    sent,
    deps: {
      db,
      FieldValue: {serverTimestamp: () => new Date('2026-12-08T08:00:00')},
      createUnsubscribeContext: async () => ({unsubscribeUrl: 'https://u/x', headers: {}}),
      renderTemplate: (name, vars) => `<html>${vars.title}|${vars.ctaUrl}</html>`,
      sendEmail: async (email, subject) => void sent.push({email, subject}),
      buildFiveDaysUrl: (email) => `https://api.fluance.io/reengage-5jours?email=${email}&sig=abc`,
      log: {log() {}, warn() {}, error() {}},
      ...overrides,
    },
  };
}

// --- Dates -----------------------------------------------------------------
test('parseContactDate gère ISO, AM/PM Mailjet et JJ/MM/AAAA', () => {
  assert.equal(parseContactDate('2026-04-09T15:39:00.000Z').getUTCFullYear(), 2026);
  const pm = parseContactDate('2025-12-13 08:54 PM');
  assert.equal(pm.getHours(), 20);
  const old = parseContactDate('05/03/2025');
  assert.equal(old.getMonth(), 2);
  assert.equal(parseContactDate('n/a'), null);
  assert.equal(parseContactDate(''), null);
});

// --- Résolution de séquence --------------------------------------------------
test('resolveSequence : priorité 5 jours > 2 pratiques > blog, clients exclus', () => {
  const base = {date_optin: '2026-11-01T10:00:00Z'};
  assert.equal(resolveSequence({...base, source_optin: '2pratiques'}).key, 'two_practices');
  assert.equal(resolveSequence({
    ...base, source_optin: '2pratiques,5joursofferts', serie_5jours_debut: '2026-11-05T10:00:00Z',
  }).key, 'five_days');
  assert.equal(resolveSequence({...base, source_optin: 'blog_vie-explosive'}).site, 'vie-explosive');
  assert.equal(resolveSequence({...base, source_optin: '2pratiques', est_client: 'True'}), null);
  assert.equal(resolveSequence({...base, source_optin: 'presentiel'}), null);
  assert.equal(resolveSequence({source_optin: '2pratiques'}), null, 'sans ancre : ignoré');
});

test('blog : ancre = date_double_optin ; étape Fluance Pro réservée aux blogs concernés', () => {
  const tdm = resolveSequence({
    source_optin: 'blog_techniquesdemeditation', date_optin: '2026-11-01T10:00:00Z',
    date_double_optin: '2026-11-03T10:00:00Z',
  });
  assert.equal(tdm.anchorDate.getUTCDate(), 3);
  assert.ok(!tdm.steps.some((s) => s.id === 'pro_intro'));
  const ve = resolveSequence({source_optin: 'blog_vie-explosive', date_optin: '2026-11-01T10:00:00Z'});
  assert.ok(ve.steps.some((s) => s.id === 'pro_intro'));
});

// --- Choix de l'étape --------------------------------------------------------
const steps = resolveSequence({source_optin: '2pratiques', date_optin: '2026-11-01T10:00:00'}).steps;
const anchor = d('2026-11-01');
const pick = (today, extra = {}) => pickDueStep({
  steps, anchorDate: anchor, today: d(today), sentStepIds: new Set(), lastSentAt: null, confirmed: true, ...extra,
});

test('étape due le jour exact et pas avant', () => {
  assert.equal(pick('2026-11-01').step, null);
  assert.equal(pick('2026-11-02').step, null);
  assert.equal(pick('2026-11-03').step.id, 'five_days_invite');
});

test('rattrapage : un email manqué (cron en panne) part dans la fenêtre, plus après', () => {
  assert.equal(pick('2026-11-05').step.id, 'five_days_invite'); // J+4, dû à J+2
  const late = pick('2026-11-20'); // J+19 : les trois premières étapes sont hors fenêtre
  assert.equal(late.step.id, 'challenge21_how');
});

test('jours fériés : report au lendemain au lieu de perte', () => {
  const sentBefore = new Set(['five_days_invite', 'five_days_reminder', 'challenge21_intro']);
  const due = d('2026-12-25'); // J+54 → hors sujet : on teste via une ancre dédiée
  const a = d('2026-12-06'); // challenge21_how dû le 25 déc (J+19)
  const args = {steps, anchorDate: a, sentStepIds: sentBefore, lastSentAt: null, confirmed: true};
  const onXmas = pickDueStep({...args, today: due});
  assert.equal(onXmas.reason, 'excluded-date');
  const next = pickDueStep({...args, today: d('2026-12-27')});
  assert.equal(next.step.id, 'challenge21_how');
});

test('écart minimal entre deux emails', () => {
  const r = pick('2026-11-02', {lastSentAt: d('2026-11-01')});
  assert.equal(r.reason, 'min-gap');
});

test('paliers de confirmation : les premiers emails partent sans DOI, la suite l\'exige', () => {
  assert.equal(pick('2026-11-03', {confirmed: false}).step.id, 'five_days_invite');
  const sent = new Set(['five_days_invite', 'five_days_reminder', 'challenge21_intro']);
  const r = pick('2026-11-20', {confirmed: false, sentStepIds: sent});
  assert.equal(r.step, null);
  assert.equal(r.reason, 'needs-confirmation');
  assert.equal(pick('2026-11-20', {confirmed: true, sentStepIds: sent}).step.id, 'challenge21_how');
});

test('les leads blogs exigent toujours la confirmation', () => {
  const blog = resolveSequence({source_optin: 'blog_devperso', date_optin: '2026-11-01T10:00:00'});
  assert.ok(blog.steps.every((s) => s.needsConfirmation));
});

// --- Offres clients ----------------------------------------------------------
test('boucle d\'offres : une offre à la fois, jamais deux fois, jusqu\'à épuisement', () => {
  const today = d('2026-12-08');
  const base = {lastPurchaseAt: d('2026-10-01'), lastSentAt: null, today};
  let owned = new Set(['21jours']);
  const proposed = new Set();

  const order = [];
  for (let i = 0; i < 6; i++) {
    const {offer} = pickNextOffer({owned, proposed, ...base});
    if (!offer) break;
    order.push(offer.id);
    proposed.add(offer.id);
  }
  assert.deepEqual(order, ['complet', 'pro']);
  assert.equal(pickNextOffer({owned, proposed, ...base}).reason, 'all-proposed');

  // Un achat de l'offre suivante la retire de la boucle
  owned = new Set(['21jours', 'complet']);
  assert.equal(pickNextOffer({owned, proposed: new Set(), ...base}).offer.id, 'pro');
});

test('offre : délai après achat et écart entre deux offres', () => {
  const today = d('2026-12-08');
  assert.equal(pickNextOffer({
    owned: new Set(['21jours']), proposed: new Set(), lastPurchaseAt: d('2026-12-01'), lastSentAt: null, today,
  }).reason, 'too-soon-after-purchase');
  assert.equal(pickNextOffer({
    owned: new Set(['21jours']), proposed: new Set(), lastPurchaseAt: d('2026-10-01'), lastSentAt: d('2026-12-03'), today,
  }).reason, 'min-gap');
});

test('Illimité et défi 21 jours sont complémentaires : l\'un est proposé à qui a l\'autre', () => {
  const today = d('2026-12-08');
  const base = {proposed: new Set(), lastPurchaseAt: d('2026-10-01'), lastSentAt: null, today};
  // Illimité inclut le défi 21 jours : on ne le revend pas à un abonné.
  assert.equal(pickNextOffer({owned: new Set(['complet']), ...base}).offer.id, 'pro');
  assert.equal(pickNextOffer({owned: new Set(['21jours']), ...base}).offer.id, 'complet');
});

test('aucune offre en présentiel dans la boucle (audience internationale)', () => {
  assert.ok(!seqLib.OFFERS.some((o) => o.id === 'presentiel'));
});

test('contacts anglophones : aucun email français', async () => {
  const db = fakeDb();
  const {deps, sent} = makeDeps(db);
  const contacts = [contact('en@example.com', {
    source_optin: '2pratiques', date_optin: '2026-12-06T08:00:00', langue: 'en',
  })];
  const stats = await runProspectSequences({contacts, now: d('2026-12-08'), deps});
  assert.equal(stats.skippedLanguage, 1);
  assert.equal(sent.length, 0);
});

// --- UTM ---------------------------------------------------------------------
test('withUtm ajoute les UTM sans écraser ni casser l\'ancre', () => {
  const url = withUtm('https://fluance.io/fr/#reseaux-sociaux', {campaign: 'c', content: 'x'});
  assert.match(url, /utm_source=fluance&utm_medium=email&utm_campaign=c&utm_content=x#reseaux-sociaux$/);
  const kept = withUtm('https://a.b/p?utm_source=blog', {campaign: 'c', content: 'x'});
  assert.match(kept, /utm_source=blog/);
});

// --- Exécution -----------------------------------------------------------------
const contact = (email, props) => ({email, name: '', properties: props});

test('runProspectSequences : envoie, journalise, et n\'envoie jamais deux fois', async () => {
  const db = fakeDb();
  const {deps, sent} = makeDeps(db);
  const contacts = [contact('a@example.com', {source_optin: '2pratiques', date_optin: '2026-12-06T08:00:00', firstname: 'Léa'})];
  const now = d('2026-12-08');

  const first = await runProspectSequences({contacts, now, deps});
  assert.equal(first.sent, 1);
  assert.match(sent[0].subject, /^Léa, /);
  assert.ok(db.store.has('contentEmailsSent/seq_two_practices_five_days_invite_a@example.com'));

  const second = await runProspectSequences({contacts, now, deps});
  assert.equal(second.sent, 0);
});

test('runProspectSequences : respecte un email historique (legacy id)', async () => {
  const db = fakeDb({
    'contentEmailsSent/marketing_2pratiques_to_5jours_a@example.com': {sentAt: d('2026-11-01')},
  });
  const {deps, sent} = makeDeps(db);
  const contacts = [contact('a@example.com', {source_optin: '2pratiques', date_optin: '2026-11-04T08:00:00'})];
  await runProspectSequences({contacts, now: d('2026-11-06'), deps});
  assert.ok(!sent.some((s) => /5 pratiques/.test(s.subject)), 'ne renvoie pas l\'invitation 5 jours');
});

test('runProspectSequences : plafond journalier, report au lendemain', async () => {
  const db = fakeDb();
  const {deps, sent} = makeDeps(db);
  const contacts = ['a', 'b', 'c'].map((n) =>
    contact(`${n}@example.com`, {source_optin: '2pratiques', date_optin: '2026-12-06T08:00:00'}));
  const stats = await runProspectSequences({contacts, now: d('2026-12-08'), deps, options: {dailyCap: 2}});
  assert.equal(stats.sent, 2);
  assert.equal(stats.deferredByCap, 1);
  assert.equal(sent.length, 2);
});

test('runProspectSequences : désinscrits ignorés, erreurs isolées par contact', async () => {
  const db = fakeDb();
  let n = 0;
  const {deps, sent} = makeDeps(db, {
    createUnsubscribeContext: async (email) => (email === 'u@example.com' ? null : {unsubscribeUrl: 'u', headers: {}}),
    sendEmail: async (email, subject) => {
      if (++n === 1) throw new Error('boom');
      sent.push({email, subject});
    },
  });
  const props = {source_optin: '2pratiques', date_optin: '2026-12-06T08:00:00'};
  const contacts = [contact('bad@example.com', props), contact('u@example.com', props), contact('ok@example.com', props)];
  const stats = await runProspectSequences({contacts, now: d('2026-12-08'), deps});
  assert.equal(stats.errors, 1);
  assert.equal(stats.unsubscribed, 1);
  assert.equal(stats.sent, 1);
});

test('runProspectSequences : confirmation retrouvée en base (repli Firestore) et rétro-marquée', async () => {
  const db = fakeDb();
  const marked = [];
  const {deps, sent} = makeDeps(db, {
    isConfirmedInStore: async () => true,
    markConfirmed: async (email) => void marked.push(email),
  });
  // challenge21_how (J+19) exige la confirmation ; les 3 premières étapes déjà reçues
  for (const id of ['five_days_invite', 'five_days_reminder', 'challenge21_intro']) {
    db.store.set(`contentEmailsSent/seq_two_practices_${id}_c@example.com`, {sentAt: d('2026-11-01')});
  }
  const contacts = [contact('c@example.com', {source_optin: '2pratiques', date_optin: '2026-11-19T08:00:00'})];
  // J+19 après le 19/11 = 8/12
  const stats = await runProspectSequences({contacts, now: d('2026-12-08'), deps});
  assert.equal(stats.sent, 1);
  assert.deepEqual(marked, ['c@example.com']);
  assert.match(sent[0].subject, /21 jours/);
});

test('blog : le lien « jour 1 en un clic » est utilisé et reçoit les UTM', async () => {
  const db = fakeDb();
  let html = '';
  const {deps} = makeDeps(db, {renderTemplate: (n, v) => (html = v.ctaUrl)});
  const contacts = [contact('b@example.com', {
    source_optin: 'blog_techniquesdemeditation', date_optin: '2026-12-07T08:00:00',
    date_double_optin: '2026-12-07T08:00:00', statut_double_optin: 'confirme',
  })];
  await runProspectSequences({contacts, now: d('2026-12-08'), deps});
  assert.match(html, /^https:\/\/api\.fluance\.io\/reengage-5jours\?email=b%40example\.com&sig=abc&utm_source=fluance/);
  assert.match(html, /utm_campaign=blog_techniquesdemeditation/);
});

test('runClientOffers : propose une offre, journalise, jamais deux fois', async () => {
  const db = fakeDb();
  const {deps, sent} = makeDeps(db);
  const clients = [{
    email: 'c@example.com', firstName: 'Max', products: ['21jours'], lastPurchaseAt: d('2026-09-01'),
    legacyProposed: ['complet'], lastSentAt: null,
  }];
  const now = d('2026-12-08');
  assert.equal((await runClientOffers({clients, now, deps})).sent, 1);
  assert.match(sent[0].subject, /activité professionnelle/); // 'complet' déjà proposé (flux historique) → Fluance Pro
  // Même jour : plus rien (écart entre deux offres)
  clients[0].lastSentAt = null;
  assert.equal((await runClientOffers({clients, now, deps})).sent, 0);
});

// --- Pagination Mailjet ---------------------------------------------------
test('listAllMailjetContacts pagine au-delà de 10 contacts et joint les propriétés', async () => {
  const total = 2500;
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const u = new URL(url);
    const limit = Number(u.searchParams.get('Limit'));
    const offset = Number(u.searchParams.get('Offset'));
    const resource = u.pathname.split('/').pop();
    const rows = [];
    for (let i = offset; i < Math.min(total, offset + limit); i++) {
      rows.push(resource === 'contact' ?
        {ID: i, Email: `U${i}@example.com`, Name: ''} :
        {ContactID: i, Data: [{Name: 'source_optin', Value: '2pratiques'}]});
    }
    return {ok: true, json: async () => ({Data: rows})};
  };
  const res = await listAllMailjetContacts({apiKey: 'k', apiSecret: 's', fetchImpl});
  assert.equal(res.length, total);
  assert.equal(res[0].email, 'u0@example.com');
  assert.equal(res[2499].properties.source_optin, '2pratiques');
  assert.ok(calls.every((c) => /Limit=1000/.test(c)), 'toujours un Limit explicite');
  assert.equal(calls.length, 6); // 3 pages contact + 3 pages contactdata
});
