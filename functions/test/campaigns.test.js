'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  CAMPAIGNS, CAMPAIGN_DAILY_TOTAL_LIMIT, activeCampaigns, buildRecipients, runCampaigns,
  wishes, promo, reminder, dailyReport,
} = require('../services/campaigns');

function fakeDb(initial = {}) {
  const store = new Map(Object.entries(initial));
  const ref = (path) => ({path, set: async (data) => void store.set(path, data)});
  return {
    store,
    collection: (name) => ({doc: (id) => ref(`${name}/${id}`)}),
    getAll: async (...refs) => refs.map((r) => ({
      ref: r, exists: store.has(r.path), data: () => store.get(r.path),
    })),
  };
}

function makeDeps(db, overrides = {}) {
  const sent = [];
  return {
    sent,
    deps: {
      db,
      FieldValue: {serverTimestamp: () => new Date('2027-01-05T08:00:00')},
      createUnsubscribeContext: async () => ({unsubscribeUrl: 'https://u/x', headers: {}}),
      renderTemplate: (name, vars) => `<html>${vars.title}|${vars.ctaUrl}</html>`,
      sendEmail: async (email, subject, html) => void sent.push({email, subject, html}),
      log: {log() {}, warn() {}, error() {}},
      ...overrides,
    },
  };
}

const contact = (email, props = {}, name = '') => ({email, name, properties: {statut_double_optin: 'confirme', ...props}});
const day = (iso) => new Date(`${iso}T08:00:00`);

test('fenêtre d\'envoi : jour J et 4 jours de rattrapage, rien avant ni après', () => {
  const ids = (iso) => activeCampaigns(day(iso)).map((c) => c.id);
  assert.deepEqual(ids('2026-12-30'), []);
  assert.deepEqual(ids('2026-12-31'), ['wishes_2026']);
  assert.deepEqual(ids('2027-01-04'), ['wishes_2026']);
  assert.deepEqual(ids('2027-01-05'), ['newyear_2027']);
  assert.deepEqual(ids('2027-01-09'), ['newyear_2027']);
  assert.deepEqual(ids('2027-01-10'), []);
  assert.deepEqual(ids('2027-01-12'), ['newyear_2027_reminder']);
  assert.deepEqual(ids('2027-01-16'), ['newyear_2027_reminder']);
  assert.deepEqual(ids('2027-01-17'), []);
});

test('jour sans campagne : retour immédiat, aucune lecture ni envoi', async () => {
  const db = fakeDb();
  let reads = 0;
  db.getAll = async () => {
    reads++;
    return [];
  };
  const {deps, sent} = makeDeps(db);
  const stats = await runCampaigns({contacts: [contact('a@example.com')], clients: [], now: day('2027-02-10'), deps});
  assert.equal(stats.active, 0);
  assert.equal(reads, 0);
  assert.equal(sent.length, 0);
});

test('voeux : tous les confirmés, clients et abonnés compris ; ni non-confirmés ni anglophones', async () => {
  const {deps, sent} = makeDeps(fakeDb());
  const stats = await runCampaigns({
    contacts: [
      contact('prospect@example.com'),
      contact('abonne@example.com', {produits_achetes: 'complet'}),
      {email: 'nonconf@example.com', name: '', properties: {}},
      contact('en@example.com', {langue: 'en'}),
    ],
    clients: [{email: 'client@example.com', firstName: 'Léa', products: ['21jours']}],
    now: day('2026-12-31'),
    deps,
  });
  assert.deepEqual(sent.map((s) => s.email).sort(), ['abonne@example.com', 'client@example.com', 'prospect@example.com']);
  assert.equal(stats.sent, 3);
  assert.match(sent[0].subject, /Merci pour 2026/);
});

test('inscrits directs fluance.io non confirmés : servis ; blogs et sources inconnues non confirmés : exclus', async () => {
  const {deps, sent} = makeDeps(fakeDb());
  const raw = (email, source) => ({email, name: '', properties: {source_optin: source}});
  await runCampaigns({
    contacts: [
      raw('deux@example.com', '2pratiques'),
      raw('cinq@example.com', '5joursofferts'),
      raw('gratuit@example.com', 'inscription_gratuite'),
      raw('mixte@example.com', 'blog_vie-explosive,2pratiques'),
      raw('blog@example.com', 'blog_vie-explosive'),
      raw('inconnu@example.com', ''),
    ],
    clients: [],
    now: day('2026-12-31'),
    deps,
  });
  assert.deepEqual(sent.map((s) => s.email).sort(),
      ['cinq@example.com', 'deux@example.com', 'gratuit@example.com', 'mixte@example.com']);
});

test('un client Firestore est servi même absent de Mailjet ; non confirmé mais confirmé en base : servi', async () => {
  const {deps, sent} = makeDeps(fakeDb(), {isConfirmedInStore: async (e) => e === 'doi@example.com'});
  await runCampaigns({
    contacts: [{email: 'doi@example.com', name: '', properties: {}}, {email: 'non@example.com', name: '', properties: {}}],
    clients: [{email: 'c@example.com', products: ['21jours']}],
    now: day('2026-12-31'),
    deps,
  });
  assert.deepEqual(sent.map((s) => s.email).sort(), ['c@example.com', 'doi@example.com']);
});

test('promotion : les abonnés Illimité sont exclus ; un seul envoi par adresse', async () => {
  const db = fakeDb();
  const {deps, sent} = makeDeps(db);
  const params = {
    contacts: [contact('prospect@example.com'), contact('abonne@example.com', {produits_achetes: 'complet'})],
    clients: [{email: 'sub2@example.com', products: ['complet']}],
    now: day('2027-01-05'),
    deps,
  };
  await runCampaigns(params);
  assert.deepEqual(sent.map((s) => s.email), ['prospect@example.com']);
  await runCampaigns(params); // second passage du job (même jour) : rien de plus
  assert.equal(sent.length, 1);
  assert.equal(db.store.get('contentEmailsSent/campaign_newyear_2027_prospect@example.com').type, 'marketing_campaign');
});

test('adresse déjà servie aujourd\'hui par une séquence : reprise le lendemain', async () => {
  const {deps, sent} = makeDeps(fakeDb());
  const base = {contacts: [contact('a@example.com'), contact('b@example.com')], clients: [], deps};
  await runCampaigns({...base, now: day('2027-01-05'), options: {alreadySentToday: new Set(['a@example.com'])}});
  assert.deepEqual(sent.map((s) => s.email), ['b@example.com']);
  await runCampaigns({...base, now: day('2027-01-06')});
  assert.deepEqual(sent.map((s) => s.email), ['b@example.com', 'a@example.com']);
});

test('plafond quotidien partagé : report au lendemain, jamais de doublon', async () => {
  const {deps, sent} = makeDeps(fakeDb());
  const base = {contacts: ['a', 'b', 'c'].map((n) => contact(`${n}@example.com`)), clients: [], deps};
  const first = await runCampaigns({...base, now: day('2027-01-05'), options: {remaining: 2}});
  assert.equal(first.sent, 2);
  assert.equal(first.deferredByCap, 1);
  await runCampaigns({...base, now: day('2027-01-06'), options: {remaining: 2}});
  assert.deepEqual(sent.map((s) => s.email).sort(), ['a@example.com', 'b@example.com', 'c@example.com']);
});

test('484 contacts : répartis sur 3 jours par le plafond, chacun une seule fois', async () => {
  const {deps, sent} = makeDeps(fakeDb());
  const contacts = Array.from({length: 484}, (_, i) => contact(`c${i}@example.com`));
  const perDay = [];
  for (const iso of ['2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']) {
    const before = sent.length;
    // 20 emails de séquence/offre ce jour-là : le plafond total reste respecté
    await runCampaigns({
      contacts, clients: [], now: day(iso), deps, options: {remaining: CAMPAIGN_DAILY_TOTAL_LIMIT - 20},
    });
    perDay.push(sent.length - before);
  }
  assert.deepEqual(perDay, [150, 150, 150, 34]);
  assert.equal(new Set(sent.map((s) => s.email)).size, 484);
});

test('désinscrit : aucun envoi', async () => {
  const {deps, sent} = makeDeps(fakeDb(), {createUnsubscribeContext: async () => null});
  const stats = await runCampaigns({contacts: [contact('a@example.com')], clients: [], now: day('2026-12-31'), deps});
  assert.equal(sent.length, 0);
  assert.equal(stats.unsubscribed, 1);
});

test('relance : seulement les destinataires de la promotion, pas ceux qui ont acheté le défi depuis', async () => {
  const db = fakeDb({
    'contentEmailsSent/campaign_newyear_2027_recu@example.com': {hasChallenge: false, sentAt: new Date('2027-01-05')},
    'contentEmailsSent/campaign_newyear_2027_achete@example.com': {hasChallenge: false, sentAt: new Date('2027-01-05')},
    'contentEmailsSent/campaign_newyear_2027_defi@example.com': {hasChallenge: true, sentAt: new Date('2027-01-06')},
    'contentEmailsSent/campaign_newyear_2027_recent@example.com': {hasChallenge: false, sentAt: new Date('2027-01-09')},
  });
  const {deps, sent} = makeDeps(db);
  await runCampaigns({
    contacts: [
      contact('recu@example.com'),
      contact('achete@example.com', {produits_achetes: '21jours'}), // a acheté le défi après la promotion
      contact('defi@example.com', {produits_achetes: '21jours'}), // avait déjà le défi : relance Illimité
      contact('pasrecu@example.com'),
      contact('recent@example.com'), // promotion reçue le 9 : trop récente le 12, reprise le 16
    ],
    clients: [],
    now: day('2027-01-12'),
    deps,
  });
  assert.deepEqual(sent.map((s) => s.email).sort(), ['recu@example.com']);
  await runCampaigns({contacts: [contact('defi@example.com', {produits_achetes: '21jours'})],
    clients: [], now: day('2027-01-13'), deps});
  assert.equal(sent.at(-1).email, 'defi@example.com');
  await runCampaigns({contacts: [contact('recent@example.com')], clients: [], now: day('2027-01-16'), deps});
  assert.equal(sent.at(-1).email, 'recent@example.com');
});

test('buildRecipients : fusion Mailjet + clients, produits cumulés', () => {
  const map = buildRecipients({
    contacts: [contact('a@example.com', {produits_achetes: '21jours'}, 'Anna')],
    clients: [{email: 'A@example.com', firstName: 'Anna', products: ['complet']}],
  });
  const a = map.get('a@example.com');
  assert.ok(a.owned.has('21jours') && a.owned.has('complet'));
  assert.equal(a.isClient, true);
});

// --- Contenu -----------------------------------------------------------------
const allContents = () => [
  wishes(), promo({firstName: 'Léa', hasChallenge: false}), promo({firstName: '', hasChallenge: true}),
  reminder({firstName: 'Léa', hasChallenge: false}), reminder({firstName: '', hasChallenge: true}),
];

test('contenu : vouvoiement, un seul appel à l\'action, pas de remise ni fausse urgence', () => {
  for (const c of allContents()) {
    const text = [c.subject, c.preheader, c.title, ...c.paragraphs, c.ctaLabel].join(' ').toLowerCase();
    assert.equal(/(^|[^\p{L}])(tu|toi|ton|ta|tes|te)([^\p{L}]|$)/u.test(text), false, text);
    assert.equal(/remise|rabais|dernière chance|derniers jours|%|offre limitée/.test(text), false, text);
    assert.ok(c.subject.length <= 70, c.subject);
    assert.ok(c.ctaUrl.startsWith('https://fluance.io/'));
  }
});

test('contenu : prix exacts du site, et pas de défi proposé à qui l\'a déjà', () => {
  const withChallenge = promo({firstName: '', hasChallenge: true}).paragraphs.join(' ');
  const without = promo({firstName: '', hasChallenge: false}).paragraphs.join(' ');
  for (const t of [withChallenge, without]) {
    assert.match(t, /14,90 CHF/);
    assert.match(t, /119 CHF/);
    assert.match(t, /14 premiers jours sont offerts/);
  }
  assert.equal(/21 jours/.test(withChallenge), false);
  assert.match(without, /21 jours.*19 CHF/);
});

test('voeux : renvoient vers « Ma pratique », chacun choisit son besoin', () => {
  assert.equal(wishes().ctaUrl, 'https://fluance.io/ma-pratique/');
  assert.match(wishes().paragraphs.join(' '), /sans compte à créer/);
});

test('définitions : dates, audiences et UTM attendues', () => {
  assert.deepEqual(CAMPAIGNS.map((c) => [c.id, c.date, c.audience, c.utmCampaign]), [
    ['wishes_2026', '2026-12-31', 'all', 'voeux2026'],
    ['newyear_2027', '2027-01-05', 'non_subscribers', 'newyear2027'],
    ['newyear_2027_reminder', '2027-01-12', 'non_subscribers', 'newyear2027'],
  ]);
});

test('dailyReport : rien les jours sans envoi, info si tout va bien, high en cas d\'erreur', () => {
  assert.equal(dailyReport({sent: 0, errors: 0}), null);
  assert.equal(dailyReport(null), null);
  const ok = dailyReport({sent: 120, errors: 0, deferredByCap: 300, unsubscribed: 2}, new Date('2026-12-31T08:00:00Z'));
  assert.equal(ok.severity, 'info');
  assert.match(ok.subject, /120 email\(s\) envoyé\(s\) le 2026-12-31/);
  assert.match(ok.message, /Reportés par le plafond \(repris demain\) : 300/);
  assert.equal(dailyReport({sent: 10, errors: 1}).severity, 'high');
});
