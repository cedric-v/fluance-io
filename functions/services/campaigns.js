/**
 * Campagnes ponctuelles d'emailing (voeux, promotion de saison).
 *
 * Contrairement aux séquences (déclenchées par l'inscription de chaque contact),
 * une campagne a une DATE d'envoi commune. Elle est exécutée par le job quotidien
 * existant (`sendNewContentEmails`) : aucune tâche planifiée en plus, et aucun
 * coût les jours sans campagne (retour immédiat).
 *
 * Garanties :
 * - un seul envoi par adresse et par campagne (document `campaign_<id>_<email>`) ;
 * - rattrapage de CAMPAIGN_CATCH_UP_DAYS jours : une liste de ~500 contacts est répartie sur 3 jours
 *   par le plafond quotidien (CAMPAIGN_DAILY_TOTAL_LIMIT, partagé avec les séquences) ;
 * - pas d'envoi le même jour qu'un email de séquence / d'offre ;
 * - désinscription marketing respectée, contacts anglophones ignorés (contenu FR) ;
 * - consentement : adresse confirmée, client (achat), ou inscription directe sur fluance.io
 *   (2 pratiques, 5 jours, compte gratuit : double opt-in optionnel) ; les leads des blogs
 *   non confirmés sont exclus ;
 * - la relance attend au moins REMINDER_MIN_DAYS_AFTER_PROMO jours après la promotion reçue.
 *
 * Voir docs/campagnes.md.
 */

const {URLS} = require('./marketingContent');
const sequences = require('./marketingSequences');

// Rattrapage : une campagne reste envoyable 4 jours après sa date (5 jours au total).
const CAMPAIGN_CATCH_UP_DAYS = 4;
// Plafond TOTAL d'emails marketing par jour (séquences + offres + campagne). Le plan Mailjet gratuit
// limite à 200 emails/jour, transactionnels inclus (confirmations, accès, rappels) : on garde de la marge.
const CAMPAIGN_DAILY_TOTAL_LIMIT = 170;
// Sources d'inscription DIRECTE sur fluance.io : le consentement est donné sur le site même, le double
// opt-in y est optionnel (décision du 2026-12-08, docs/sequences-marketing.md). Les leads des blogs
// (formulaires tiers) restent soumis à la confirmation.
const DIRECT_OPTIN_SOURCES = ['2pratiques', '5joursofferts', 'inscription_gratuite'];
// Relance : au moins ce nombre de jours après la promotion (les envois étalés peuvent s'en approcher).
const REMINDER_MIN_DAYS_AFTER_PROMO = 7;
const SIGNATURE = 'Avec joie de vous retrouver dans cet élan,<br>Cédric';

const escapeHtml = (value) => String(value || '').replace(/[&<>"']/g, (c) => (
  {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;'}[c]));

function subjectWithName(firstName, text) {
  if (!firstName) return text.charAt(0).toUpperCase() + text.slice(1);
  return `${firstName}, ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

// ---------------------------------------------------------------------------
// Contenus (vouvoiement, un seul appel à l'action, aucun chiffre de santé)
// ---------------------------------------------------------------------------

// Les voeux sont étalés sur plusieurs jours (31 décembre au 4 janvier) : texte valable à toutes ces dates.
function wishes() {
  return {
    subject: 'Merci pour 2026, et une pratique pour 2027',
    preheader: 'Une pratique courte, choisie selon votre besoin du moment.',
    title: 'Merci, et une pratique pour la suite',
    paragraphs: [
      'Alors que 2026 s\'achève et que 2027 commence, je voulais simplement vous dire merci : merci de ' +
        'votre présence, de votre pratique et de votre confiance.',
      'Je vous souhaite une année 2027 plus douce pour votre corps, et plus légère pour votre tête.',
      'Si vous avez quelques minutes, je vous invite à choisir une pratique dans ' +
        '<strong>Ma pratique</strong> : vous indiquez ce dont vous avez besoin (tendu, fatigué, mentalement ' +
        'chargé, envie de bouger) et une pratique courte vous est proposée. La première est offerte, ' +
        'sans compte à créer.',
    ],
    ctaLabel: 'Choisir ma pratique',
    ctaUrl: URLS.myPractice,
    signature: 'Très belle année à vous,<br>Cédric',
  };
}

function promo({firstName, hasChallenge}) {
  const paragraphs = [
    'Janvier est le moment où l\'on a envie de repartir sur de bonnes bases, sans se mettre la pression. ' +
      'Voici comment Fluance peut vous accompagner cette année.',
    '<strong>Fluance Illimité</strong> : toute l\'approche Fluance en ligne, des pratiques courtes de ' +
      'mouvement, de souffle et de jeu, avec de nouvelles pratiques chaque semaine. ' +
      '<strong>Les 14 premiers jours sont offerts</strong>, puis 14,90 CHF par mois ou 119 CHF par an ' +
      '(moins de 10 CHF par mois). Un moyen de paiement est demandé. Résiliez avant la fin de l’essai pour ne rien payer.',
  ];
  if (!hasChallenge) {
    paragraphs.push(
        'Si vous préférez un cadre précis pour démarrer, le <strong>défi des 21 jours</strong> ' +
        '(19 CHF, en une fois) vous propose une pratique par jour pour retrouver un corps libre de tensions.');
  }
  return {
    subject: subjectWithName(firstName, 'un nouveau rythme pour 2027 ?'),
    preheader: '14 jours offerts pour essayer Fluance Illimité.',
    title: 'Un nouveau rythme pour 2027',
    paragraphs,
    ctaLabel: 'Essayer 14 jours offerts',
    ctaUrl: URLS.unlimited,
    signature: SIGNATURE,
  };
}

function reminder({firstName, hasChallenge}) {
  const paragraphs = [
    'Quel moment de votre semaine aimeriez-vous garder pour vous ? ' +
      'Vous pouvez commencer par refaire une pratique que vous aimez déjà.',
    'Si vous avez envie de varier, <strong>Fluance Illimité</strong> propose une nouvelle pratique chaque semaine.',
  ];
  if (!hasChallenge) {
    paragraphs.push(
        'Et si vous préférez un parcours guidé, le <strong>défi des 21 jours</strong> reste disponible (19 CHF).');
  }
  return {
    subject: subjectWithName(firstName, 'quel moment aimeriez-vous garder pour vous ?'),
    preheader: 'Quelques minutes par jour suffisent pour commencer.',
    title: 'Une pause dans votre semaine',
    paragraphs,
    ctaLabel: 'Découvrir Fluance Illimité',
    ctaUrl: URLS.unlimited,
    signature: SIGNATURE,
  };
}

// ---------------------------------------------------------------------------
// Définition des campagnes
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} Campaign
 * @property {string} id            identifiant stable (suffixe du document Firestore)
 * @property {string} date          date d'envoi 'YYYY-MM-DD' (heure du job : 8 h Europe/Paris)
 * @property {'all'|'non_subscribers'} audience
 * @property {string} utmCampaign
 * @property {string} [requires]    id d'une campagne dont l'envoi est requis (relance)
 * @property {Function} content
 */
const CAMPAIGNS = [
  {id: 'wishes_2026', date: '2026-12-31', audience: 'all', utmCampaign: 'voeux2026', content: wishes},
  {id: 'newyear_2027', date: '2027-01-05', audience: 'non_subscribers', offer: 'complet', utmCampaign: 'newyear2027', content: promo},
  {
    id: 'newyear_2027_reminder', date: '2027-01-12', audience: 'non_subscribers', offer: 'complet', utmCampaign: 'newyear2027',
    requires: 'newyear_2027', content: reminder,
  },
];

const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());

/** Campagnes dont la fenêtre d'envoi [date, date + rattrapage] contient `now`. */
function activeCampaigns(now, campaigns = CAMPAIGNS) {
  const today = startOfDay(now);
  return campaigns.filter((c) => {
    const [y, m, d] = c.date.split('-').map(Number);
    const start = new Date(y, m - 1, d);
    const lateDays = Math.round((today - start) / 86400000);
    return lateDays >= 0 && lateDays <= CAMPAIGN_CATCH_UP_DAYS;
  });
}

/** Envoi autorisé sans vérification en base : confirmé, client, ou inscription directe sur fluance.io. */
const hasConsent = (recipient) => recipient.confirmed || recipient.isClient || recipient.directConsent;

const docId = (campaign, email) => `campaign_${campaign.id}_${email}`;

/**
 * Destinataires potentiels : contacts Mailjet fusionnés avec les clients Firestore.
 * @returns {Map<string, Object>} email → {email, firstName, owned:Set, isClient, confirmed, english}
 */
function buildRecipients({contacts = [], clients = []}) {
  const map = new Map();
  for (const contact of contacts) {
    const email = String(contact.email || '').toLowerCase().trim();
    if (!email) continue;
    const props = contact.properties || {};
    const bought = String(props.produits_achetes || '');
    const owned = new Set(['21jours', 'complet'].filter((p) => bought.includes(p)));
    map.set(email, {
      email,
      firstName: String(props.firstname || props.prenom || contact.name || '').trim(),
      owned,
      isClient: sequences.isClient(props),
      confirmed: sequences.isConfirmedByProps(props),
      directConsent: String(props.source_optin || '').split(',').map((v) => v.trim())
          .some((v) => DIRECT_OPTIN_SOURCES.includes(v)),
      english: String(props.langue || 'fr').toLowerCase().startsWith('en'),
    });
  }
  for (const client of clients) {
    const email = String(client.email || '').toLowerCase().trim();
    if (!email) continue;
    const existing = map.get(email) || {
      email, firstName: '', owned: new Set(), isClient: true, confirmed: true, directConsent: true, english: false,
    };
    (client.products || []).forEach((p) => existing.owned.add(p));
    existing.isClient = true;
    existing.firstName = existing.firstName || String(client.firstName || '').trim();
    map.set(email, existing);
  }
  return map;
}

/**
 * Exécute les campagnes actives aujourd'hui.
 *
 * @param {Object} params
 * @param {Array} params.contacts  contacts Mailjet [{email, name, properties}]
 * @param {Array} params.clients   clients Firestore [{email, firstName, products}]
 * @param {Date} params.now
 * @param {Object} params.deps     mêmes dépendances que le moteur de séquences
 * @param {{remaining?: number, alreadySentToday?: Set<string>, campaigns?: Campaign[]}} [params.options]
 */
async function runCampaigns({contacts, clients, now, deps, options = {}}) {
  const {db, FieldValue, log = console} = deps;
  const stats = {
    sent: 0, errors: 0, scanned: 0, skipped: 0, deferredByCap: 0, unsubscribed: 0, active: 0,
  };
  const active = activeCampaigns(now, options.campaigns);
  stats.active = active.length;
  if (!active.length) return stats;

  let remaining = options.remaining ?? sequences.DEFAULT_DAILY_CAP;
  const alreadySentToday = options.alreadySentToday || new Set();
  const recipients = buildRecipients({contacts, clients});
  const isConfirmedInStore = deps.isConfirmedInStore || (async () => false);

  for (const campaign of active) {
    for (const recipient of recipients.values()) {
      stats.scanned++;
      const {email} = recipient;
      try {
        if (recipient.english) {
          stats.skipped++;
          continue;
        }
        if (campaign.audience === 'non_subscribers' && recipient.owned.has('complet')) {
          stats.skipped++;
          continue;
        }
        if (alreadySentToday.has(email)) {
          stats.skipped++; // un autre email marketing part aujourd'hui : ce destinataire sera repris demain
          continue;
        }

        const refs = [db.collection('contentEmailsSent').doc(docId(campaign, email))];
        if (campaign.requires) {
          refs.push(db.collection('contentEmailsSent').doc(docId({id: campaign.requires}, email)));
        }
        const snaps = await db.getAll(...refs);
        if (snaps[0].exists) continue; // déjà envoyé
        let hadChallengeAtPromo = false;
        if (campaign.requires) {
          if (!snaps[1].exists) {
            stats.skipped++; // la relance ne concerne que les destinataires de la promotion
            continue;
          }
          const promoSentAt = snaps[1].data().sentAt;
          const promoDate = promoSentAt && typeof promoSentAt.toDate === 'function' ? promoSentAt.toDate() : promoSentAt;
          if (promoDate instanceof Date && (startOfDay(now) - startOfDay(promoDate)) / 86400000 <
              REMINDER_MIN_DAYS_AFTER_PROMO) {
            stats.skipped++; // promotion reçue trop récemment : repris les jours suivants
            continue;
          }
          hadChallengeAtPromo = snaps[1].data().hasChallenge === true;
          // A acheté le défi depuis la promotion : pas de relance.
          if (recipient.owned.has('21jours') && !hadChallengeAtPromo) {
            stats.skipped++;
            continue;
          }
        }

        if (!hasConsent(recipient) && !(await isConfirmedInStore(email))) {
          stats.skipped++;
          continue;
        }
        if (remaining <= 0) {
          stats.deferredByCap++;
          continue;
        }
        const unsub = await deps.createUnsubscribeContext(email, campaign.offer);
        if (!unsub) {
          stats.unsubscribed++;
          continue;
        }

        const firstName = escapeHtml(recipient.firstName);
        const hasChallenge = recipient.owned.has('21jours');
        const content = campaign.content({firstName, hasChallenge});
        const message = sequences.renderMessage(
            content,
            {campaign: campaign.utmCampaign, contentId: campaign.id, unsubscribeUrl: unsub.unsubscribeUrl, firstName},
        );
        const html = deps.renderTemplate('marketing-message', {...message.templateVars, firstName});
        const text = sequences.appendFooterText(message.text, unsub.unsubscribeUrl);
        await deps.sendEmail(email, message.subject, html, text, unsub.headers);
        await db.collection('contentEmailsSent').doc(docId(campaign, email)).set({
          email,
          type: 'marketing_campaign',
          campaign: campaign.id,
          hasChallenge,
          sentAt: FieldValue.serverTimestamp(),
        });
        alreadySentToday.add(email);
        remaining--;
        stats.sent++;
        log.log(`✅ Campagne ${campaign.id} envoyée à ${email}`);
      } catch (error) {
        stats.errors++;
        log.error(`❌ Campagne ${campaign.id} : erreur pour ${email}: ${error.message}`);
      }
    }
  }
  return stats;
}

// Compte rendu quotidien pour l'admin (alerte de niveau info) : confirme qu'un envoi est bien parti
// et combien de destinataires restent à servir. Null les jours sans envoi (les erreurs ont leur propre alerte).
function dailyReport(stats, now = new Date()) {
  if (!stats || !(stats.sent > 0)) return null;
  const day = now.toISOString().slice(0, 10);
  return {
    subject: `Campagne Fluance : ${stats.sent} email(s) envoyé(s) le ${day}`,
    message: `Campagne de fin d'année, compte rendu du ${day}.\n\n` +
      `Envoyés : ${stats.sent}\n` +
      `Reportés par le plafond (repris demain) : ${stats.deferredByCap || 0}\n` +
      `Écartés pour consentement ou fréquence : ${stats.unsubscribed || 0}\n` +
      `Erreurs : ${stats.errors || 0}\n\n` +
      `Détail dans les logs Cloud Functions (« Campagnes »).`,
    severity: stats.errors > 0 ? 'high' : 'info',
    metadata: {sent: stats.sent, deferredByCap: stats.deferredByCap || 0, errors: stats.errors || 0},
  };
}

module.exports = {
  dailyReport,
  CAMPAIGNS,
  CAMPAIGN_CATCH_UP_DAYS,
  CAMPAIGN_DAILY_TOTAL_LIMIT,
  DIRECT_OPTIN_SOURCES,
  REMINDER_MIN_DAYS_AFTER_PROMO,
  activeCampaigns,
  buildRecipients,
  runCampaigns,
  wishes,
  promo,
  reminder,
};
