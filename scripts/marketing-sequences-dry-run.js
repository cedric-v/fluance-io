#!/usr/bin/env node
/**
 * Simulation (lecture seule) des séquences marketing : montre ce que le moteur
 * enverrait à une date donnée sur la VRAIE liste Mailjet, sans rien envoyer ni écrire.
 *
 * À lancer avant le premier déploiement (le moteur traite désormais toute la liste,
 * et non plus 10 contacts) pour valider les volumes et les contenus.
 *
 * Usage (depuis la racine du dépôt) :
 *   export MAILJET_API_KEY=... MAILJET_API_SECRET=...
 *   export GOOGLE_APPLICATION_CREDENTIALS=/chemin/service-account.json GCLOUD_PROJECT=...
 *   node scripts/marketing-sequences-dry-run.js [--date=2026-12-09] [--email=prenom@example.com] [--cap=120]
 */

const path = require('path');
const functionsDir = path.join(__dirname, '..', 'functions');
// Les dépendances vivent dans functions/ : résolution depuis ce dossier (les
// sous-chemins « firebase-admin/firestore » passent par le champ `exports`).
const fnRequire = require('module').createRequire(path.join(functionsDir, 'package.json'));
const admin = fnRequire('firebase-admin');
const {getFirestore} = fnRequire('firebase-admin/firestore');
const engine = require(path.join(functionsDir, 'services', 'marketingSequences'));
const {listAllMailjetContacts} = require(path.join(functionsDir, 'services', 'mailjetContacts'));

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v === undefined ? true : v];
}));

const {MAILJET_API_KEY, MAILJET_API_SECRET, GOOGLE_APPLICATION_CREDENTIALS, GCLOUD_PROJECT} = process.env;
if (!MAILJET_API_KEY || !MAILJET_API_SECRET || !GOOGLE_APPLICATION_CREDENTIALS || !GCLOUD_PROJECT) {
  console.error('❌ MAILJET_API_KEY, MAILJET_API_SECRET, GOOGLE_APPLICATION_CREDENTIALS et GCLOUD_PROJECT requis');
  process.exit(1);
}

admin.initializeApp({
  credential: admin.credential.cert(require(GOOGLE_APPLICATION_CREDENTIALS)),
  projectId: GCLOUD_PROJECT,
});
const realDb = getFirestore();

// Firestore en lecture seule : toute écriture est neutralisée.
const readOnlyDb = {
  collection: (name) => {
    const col = realDb.collection(name);
    return {doc: (id) => {
      const ref = col.doc(id);
      return {path: ref.path, _ref: ref, set: async () => {}};
    }};
  },
  getAll: (...refs) => realDb.getAll(...refs.map((r) => r._ref || r)),
};

async function main() {
  const now = args.date ? new Date(`${args.date}T08:00:00`) : new Date();
  console.log(`🧪 Simulation au ${now.toISOString().slice(0, 10)} (aucun email envoyé, aucune écriture)`);

  let contacts = await listAllMailjetContacts({apiKey: MAILJET_API_KEY, apiSecret: MAILJET_API_SECRET});
  console.log(`📊 ${contacts.length} contacts Mailjet chargés`);
  if (args.email) contacts = contacts.filter((c) => c.email === String(args.email).toLowerCase());

  const bySequence = {};
  const previews = [];
  const deps = {
    db: readOnlyDb,
    FieldValue: {serverTimestamp: () => new Date()},
    createUnsubscribeContext: async () => ({unsubscribeUrl: 'https://example.invalid/unsub', headers: {}}),
    renderTemplate: (name, vars) => vars.title,
    sendEmail: async (email, subject) => {
      previews.push({email, subject});
    },
    isConfirmedInStore: async (email) => {
      const snap = await realDb.collection('newsletterConfirmations')
          .where('email', '==', email).where('confirmed', '==', true).limit(1).get();
      return !snap.empty;
    },
    buildFiveDaysUrl: (email) => `https://api.fluance.io/reengage-5jours?email=${email}&sig=SIMULATION`,
    log: {log() {}, warn() {}, error: console.error},
  };

  const stats = await engine.runProspectSequences({
    contacts, now, deps, options: {dailyCap: Number(args.cap) || engine.DEFAULT_DAILY_CAP},
  });
  previews.forEach((p) => {
    bySequence[p.subject] = (bySequence[p.subject] || 0) + 1;
  });
  console.log('\n📈 Statistiques :', stats);
  console.log('\n✉️  Emails qui partiraient :');
  Object.entries(bySequence).sort((a, b) => b[1] - a[1]).forEach(([s, n]) => console.log(`  ${String(n).padStart(4)} × ${s}`));
  if (args.email || previews.length <= 10) previews.forEach((p) => console.log(`  → ${p.email} : ${p.subject}`));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
