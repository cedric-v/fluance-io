const {sequenceOffer} = require('./marketingCadence');
/**
 * Moteur des séquences marketing Fluance (prospects) et de la boucle d'offres
 * (clients). Voir docs/sequences-marketing.md.
 *
 * Principes :
 * - **rattrapage borné** : un email est dû à partir de `ancre + step.day` et reste
 *   envoyable pendant CATCH_UP_DAYS jours (panne du cron, jour férié, plafond
 *   journalier). Avant, l'égalité exacte `jour === X` faisait perdre l'email ;
 * - **un seul email par contact et par exécution**, avec un écart minimal
 *   MIN_GAP_DAYS entre deux envois ;
 * - **double opt-in optionnel à paliers** : les premiers emails d'un opt-in
 *   direct (2 pratiques / 5 jours) partent dès le consentement ; la suite exige
 *   une adresse confirmée (DOI) ou un clic. Les leads des blogs (formulaires
 *   tiers) exigent toujours la confirmation ;
 * - **plafond journalier** (MARKETING_DAILY_CAP) pour respecter le quota Mailjet
 *   et ne jamais envoyer d'un coup l'arriéré d'une grosse liste.
 *
 * Les identifiants Firestore (`contentEmailsSent`) des étapes historiques sont
 * conservés (`legacyIds`) : personne ne reçoit deux fois le même email.
 */

const {TRIAL_TERMS, CONTENT, OFFER_CONTENT, POST_CHALLENGE, URLS, withUtm} = require('./marketingContent');

const DAY_MS = 24 * 60 * 60 * 1000;
const CATCH_UP_DAYS = 6;
const MIN_GAP_DAYS = 2;
const DEFAULT_DAILY_CAP = 120;
const OFFER_MIN_DAYS_AFTER_PURCHASE = 14;
const OFFER_MIN_GAP_DAYS = 10;

// ---------------------------------------------------------------------------
// Utilitaires de dates et de propriétés
// ---------------------------------------------------------------------------

/**
 * Parse une date de propriété Mailjet : ISO, « YYYY-MM-DD HH:MM AM/PM »,
 * ou ancien format « JJ/MM/AAAA ».
 * @param {*} value
 * @returns {Date|null}
 */
function parseContactDate(value) {
  if (!value) return null;
  const str = String(value).trim();
  if (str.includes('/')) {
    const [day, month, year] = str.split('/').map((p) => parseInt(p, 10));
    if (!day || !month || !year) return null;
    const d = new Date(year, month - 1, day);
    return isNaN(d.getTime()) ? null : d;
  }
  const ampm = str.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}) (AM|PM)$/i);
  if (ampm) {
    let hour = parseInt(ampm[4], 10);
    if (ampm[6].toUpperCase() === 'PM' && hour !== 12) hour += 12;
    if (ampm[6].toUpperCase() === 'AM' && hour === 12) hour = 0;
    return new Date(+ampm[1], +ampm[2] - 1, +ampm[3], hour, +ampm[5]);
  }
  const d = new Date(str);
  return isNaN(d.getTime()) ? null : d;
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** Jours calendaires entre deux dates (b - a), indépendamment de l'heure. */
function diffDays(a, b) {
  return Math.round((startOfDay(b) - startOfDay(a)) / DAY_MS);
}

/** Jours où on n'envoie pas d'email marketing (Noël, Saint-Sylvestre, Nouvel An). */
function isExcludedDate(date) {
  const month = date.getMonth();
  const day = date.getDate();
  return (month === 11 && [25, 26, 31].includes(day)) || (month === 0 && day === 1);
}

function normalizeEmail(email) {
  return String(email || '').toLowerCase().trim();
}

function parseSourceOptin(value) {
  return new Set(
      String(value || '').split(',').map((s) => s.trim()).filter(Boolean),
  );
}

function isClient(props) {
  const estClient = props.est_client === 'True' || props.est_client === true;
  const bought = String(props.produits_achetes || '');
  return estClient || bought.includes('21jours') || bought.includes('complet');
}

/** Adresse confirmée selon les propriétés Mailjet (le repli Firestore est côté runner). */
function isConfirmedByProps(props) {
  return props.statut_double_optin === 'confirme';
}

// ---------------------------------------------------------------------------
// Définition des séquences
// ---------------------------------------------------------------------------

const BLOG_SITES = ['techniquesdemeditation', 'vie-explosive', 'devperso'];

/**
 * @typedef {Object} Step
 * @property {string} id            identifiant stable (suffixe du doc Firestore)
 * @property {number} day           jours après l'ancre (0 = jour de l'ancre)
 * @property {string} content       clé dans CONTENT
 * @property {boolean} [needsConfirmation]  true : adresse confirmée requise
 * @property {string[]} [sites]     restreint l'étape à certains blogs
 * @property {Function} [legacyIds] (email) => ids Firestore équivalents historiques
 * @property {boolean} [oneClickFiveDays] fournit le lien signé « jour 1 en un clic »
 */

const SEQUENCES = {
  two_practices: {
    anchor: 'date_optin',
    steps: [
      {id: 'five_days_invite', day: 2, content: 'five-days-invite',
        legacyIds: (e) => [`marketing_2pratiques_to_5jours_${e}`]},
      {id: 'five_days_reminder', day: 9, content: 'five-days-reminder',
        legacyIds: (e) => [`marketing_relance_5jours_${e}`]},
      {id: 'challenge21_intro', day: 12, content: 'challenge21-intro',
        legacyIds: (e) => [`marketing_2pratiques_to_21jours_${e}_day_8`]},
      {id: 'challenge21_how', day: 19, content: 'challenge21-how', needsConfirmation: true},
      {id: 'challenge21_last', day: 26, content: 'challenge21-last', needsConfirmation: true,
        legacyIds: (e) => [`marketing_2pratiques_to_21jours_${e}_day_22`]},
      {id: 'unlimited_intro', day: 34, content: 'unlimited-intro', needsConfirmation: true,
        legacyIds: (e) => [`marketing_prospect_to_complet_${e}_day_25`]},
      {id: 'unlimited_last', day: 48, content: 'unlimited-last', needsConfirmation: true,
        legacyIds: (e) => [`marketing_prospect_to_complet_${e}_day_37`]},
      {id: 'community', day: 62, content: 'community', needsConfirmation: true,
        legacyIds: (e) => [`social_networks_${e}`]},
    ],
  },
  free_account: {
    anchor: 'date_optin',
    steps: [
      {id: 'first_practice', day: 1, content: 'free-first-practice'},
      {id: 'routine', day: 4, content: 'free-routine'},
      {id: 'upgrade_intro', day: 10, content: 'free-upgrade-intro', needsConfirmation: true},
      {id: 'upgrade_last', day: 24, content: 'free-upgrade-last', needsConfirmation: true},
    ],
  },
  five_days: {
    anchor: 'serie_5jours_debut',
    steps: [
      {id: 'challenge21_after5', day: 5, content: 'challenge21-intro-after5',
        legacyIds: (e) => [`marketing_5jours_to_21jours_${e}_day_6`]},
      {id: 'challenge21_how', day: 12, content: 'challenge21-how',
        legacyIds: (e) => [`marketing_5jours_to_21jours_${e}_day_10`]},
      {id: 'challenge21_last', day: 19, content: 'challenge21-last', needsConfirmation: true,
        legacyIds: (e) => [`marketing_5jours_to_21jours_${e}_day_17`]},
      {id: 'unlimited_intro', day: 26, content: 'unlimited-intro', needsConfirmation: true,
        legacyIds: (e) => [`marketing_prospect_to_complet_${e}_day_20`]},
      {id: 'unlimited_last', day: 40, content: 'unlimited-last', needsConfirmation: true,
        legacyIds: (e) => [`marketing_prospect_to_complet_${e}_day_32`]},
      {id: 'community', day: 54, content: 'community', needsConfirmation: true,
        legacyIds: (e) => [`social_networks_${e}`]},
    ],
  },
  blog: {
    // Ancre : confirmation du double opt-in du blog (à défaut, date d'opt-in).
    anchor: 'date_double_optin|date_optin',
    steps: [
      {id: 'blog_welcome', day: 0, content: 'blog-welcome', needsConfirmation: true,
        oneClickFiveDays: true},
      {id: 'blog_value', day: 3, content: 'blog-value', needsConfirmation: true},
      {id: 'blog_five_days', day: 7, content: 'blog-five-days-reminder', needsConfirmation: true,
        oneClickFiveDays: true},
      {id: 'pro_intro', day: 12, content: 'pro-intro', needsConfirmation: true,
        sites: ['vie-explosive', 'devperso']},
      {id: 'challenge21_intro', day: 17, content: 'challenge21-intro', needsConfirmation: true},
      {id: 'challenge21_last', day: 28, content: 'challenge21-last', needsConfirmation: true},
      {id: 'unlimited_intro', day: 40, content: 'unlimited-intro', needsConfirmation: true},
      {id: 'community', day: 58, content: 'community', needsConfirmation: true,
        legacyIds: (e) => [`social_networks_${e}`]},
    ],
  },
};

/**
 * Détermine la séquence applicable à un contact prospect.
 * Priorité : 5 jours en cours/passé > 2 pratiques > blog.
 *
 * @param {Object} props - Propriétés Mailjet
 * @returns {{key: string, site: (string|null), anchorDate: Date, steps: Step[]}|null}
 */
function resolveSequence(props) {
  if (!props || isClient(props)) return null;
  const sources = parseSourceOptin(props.source_optin);

  let key = null;
  let site = null;
  if (sources.has('5joursofferts') && parseContactDate(props.serie_5jours_debut)) {
    key = 'five_days';
  } else if (sources.has('inscription_gratuite')) {
    key = 'free_account';
  } else if (sources.has('2pratiques')) {
    key = 'two_practices';
  } else {
    site = BLOG_SITES.find((s) => sources.has(`blog_${s}`)) || null;
    if (site) key = 'blog';
  }
  if (!key) return null;

  const def = SEQUENCES[key];
  const anchorDate = def.anchor.split('|')
      .map((name) => parseContactDate(props[name]))
      .find(Boolean);
  if (!anchorDate) return null;

  const steps = def.steps.filter((s) => !s.sites || s.sites.includes(site));
  return {key, site, anchorDate, steps};
}

/** Tous les identifiants Firestore (actuels + historiques) d'une étape. */
function stepDocIds(sequenceKey, step, email) {
  const ids = [`seq_${sequenceKey}_${step.id}_${email}`];
  if (step.legacyIds) ids.push(...step.legacyIds(email));
  return ids;
}

/**
 * Choisit l'étape à envoyer aujourd'hui (au plus une).
 *
 * @param {Object} params
 * @param {Step[]} params.steps
 * @param {Date} params.anchorDate
 * @param {Date} params.today
 * @param {Set<string>} params.sentStepIds   ids d'étapes déjà envoyées (`step.id`)
 * @param {Date|null} params.lastSentAt      dernier envoi marketing à ce contact
 * @param {boolean} params.confirmed         adresse confirmée ?
 * @returns {{step: Step|null, reason: string}}
 */
function pickDueStep({steps, anchorDate, today, sentStepIds, lastSentAt, confirmed}) {
  if (isExcludedDate(today)) return {step: null, reason: 'excluded-date'};
  if (lastSentAt && diffDays(lastSentAt, today) < MIN_GAP_DAYS) {
    return {step: null, reason: 'min-gap'};
  }

  const elapsed = diffDays(anchorDate, today);
  for (const step of steps) {
    if (sentStepIds.has(step.id)) continue;
    const late = elapsed - step.day;
    if (late < 0) return {step: null, reason: 'not-due'}; // étapes triées par jour
    if (late > CATCH_UP_DAYS) continue; // fenêtre de rattrapage dépassée : abandonnée
    if (step.needsConfirmation && !confirmed) return {step: null, reason: 'needs-confirmation'};
    return {step, reason: 'due'};
  }
  return {step: null, reason: 'nothing-due'};
}

// ---------------------------------------------------------------------------
// Boucle d'offres clients
// ---------------------------------------------------------------------------

/**
 * Catalogue d'offres proposées tour à tour aux clients, dans cet ordre.
 * Uniquement des offres accessibles à une audience internationale (en ligne) :
 * le cours en présentiel (Granges-Paccot) n'y figure pas, la localisation des
 * clients n'étant pas connue. Fluance Illimité inclut les pratiques du défi
 * 21 jours : le défi n'est jamais proposé à la vente à un abonné.
 * `impliedBy` : l'offre est déjà incluse dans un produit possédé.
 * `coveredByLegacy` : proposée par un flux existant (post-parcours 21 jours →
 * approche complète, J+1/4/8) : comptée comme déjà proposée.
 */
const OFFERS = [
  {id: '21jours', product: '21jours', impliedBy: ['complet']},
  {id: 'complet', product: 'complet', impliedBy: []},
  {id: 'pro', product: null, impliedBy: []},
];

/**
 * @param {Object} params
 * @param {Set<string>} params.owned           produits possédés ('21jours', 'complet')
 * @param {Set<string>} params.proposed        offres déjà proposées (ids OFFERS)
 * @param {Date|null} params.lastPurchaseAt
 * @param {Date|null} params.lastSentAt
 * @param {Date} params.today
 * @returns {{offer: Object|null, reason: string}}
 */
function pickNextOffer({owned, proposed, lastPurchaseAt, lastSentAt, today}) {
  if (isExcludedDate(today)) return {offer: null, reason: 'excluded-date'};
  if (lastPurchaseAt && diffDays(lastPurchaseAt, today) < OFFER_MIN_DAYS_AFTER_PURCHASE) {
    return {offer: null, reason: 'too-soon-after-purchase'};
  }
  if (lastSentAt && diffDays(lastSentAt, today) < OFFER_MIN_GAP_DAYS) {
    return {offer: null, reason: 'min-gap'};
  }
  const offer = OFFERS.find((o) =>
    !(o.product && owned.has(o.product)) &&
    !o.impliedBy.some((p) => owned.has(p)) &&
    !proposed.has(o.id));
  return offer ? {offer, reason: 'due'} : {offer: null, reason: 'all-proposed'};
}

// ---------------------------------------------------------------------------
// Rendu
// ---------------------------------------------------------------------------

function escapeHtml(value) {
  return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
}

function htmlToText(html) {
  return String(html)
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n\n')
      .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, '$2 ($1)')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n')
      .trim();
}

function marketingParagraphs(content) {
  const paragraphs = [...content.paragraphs];
  if (content.ctaUrl === URLS.unlimited && !paragraphs.some((p) => p.includes('14,90 CHF'))) {
    paragraphs.push(TRIAL_TERMS);
  }
  return paragraphs;
}

/**
 * Construit l'email d'une étape ou d'une offre.
 * @returns {{subject: string, templateVars: Object, text: string}}
 */
function renderMessage(content, {campaign, contentId, unsubscribeUrl, firstName = ''}) {
  const ctaUrl = withUtm(content.ctaUrl, {campaign, content: contentId});
  const paragraphs = marketingParagraphs(content);
  const bodyHtml = paragraphs.map((p) => `<p style="margin:0 0 14px;">${p}</p>`).join('');
  const text = [
    `Bonjour${firstName ? ` ${htmlToText(firstName)}` : ''},`,
    htmlToText(paragraphs.join('\n\n')),
    `${content.ctaLabel} : ${ctaUrl}`,
    htmlToText(content.signature),
  ].join('\n\n');
  return {
    subject: content.subject,
    templateVars: {
      preheader: content.preheader,
      title: content.title,
      bodyHtml,
      ctaLabel: content.ctaLabel,
      ctaUrl,
      signature: content.signature,
      unsubscribeUrl,
    },
    text,
  };
}

// ---------------------------------------------------------------------------
// Exécution (dépendances injectées pour les tests)
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} Deps
 * @property {Object} db                          Firestore
 * @property {Function} FieldValue
 * @property {Function} createUnsubscribeContext  (email) => {unsubscribeUrl, headers}|null
 * @property {Function} renderTemplate            (name, vars) => html
 * @property {Function} sendEmail                 (email, subject, html, text, headers) => Promise
 * @property {Function} [isConfirmedInStore]      async (email) => boolean (repli Firestore)
 * @property {Function} [markConfirmed]           async (email) => void (backfill Mailjet)
 * @property {Function} [buildFiveDaysUrl]        (email, rawFirstName) => url signé (sans UTM)
 * @property {Object} [log]
 */

/** Timestamp Firestore, Date ou valeur ISO → Date (ou null). */
function snapshotDate(value) {
  if (!value) return null;
  if (typeof value.toDate === 'function') return value.toDate();
  const date = value instanceof Date ? value : new Date(value);
  return isNaN(date.getTime()) ? null : date;
}

async function readSentState(db, refsByStep) {
  const flat = [];
  refsByStep.forEach(({refs}) => flat.push(...refs));
  const snaps = flat.length ? await db.getAll(...flat) : [];
  const byPath = new Map(snaps.map((s) => [s.ref.path, s]));
  const sent = new Set();
  let lastSentAt = null;
  refsByStep.forEach(({stepId, refs}) => {
    refs.forEach((ref) => {
      const snap = byPath.get(ref.path);
      if (snap && snap.exists) {
        sent.add(stepId);
        const date = snapshotDate(snap.data().sentAt);
        if (date && (!lastSentAt || date > lastSentAt)) lastSentAt = date;
      }
    });
  });
  return {sent, lastSentAt};
}

/**
 * Parcourt les contacts Mailjet et envoie, au plus, un email de séquence par contact.
 *
 * @param {Object} params
 * @param {Array<{email: string, name: string, properties: Object}>} params.contacts
 * @param {Date} params.now
 * @param {Deps} params.deps
 * @param {{dailyCap?: number, remaining?: number}} [params.options]
 * @returns {Promise<Object>} statistiques
 */
async function runProspectSequences({contacts, now, deps, options = {}}) {
  const {db, FieldValue, log = console} = deps;
  const dailyCap = options.dailyCap ?? DEFAULT_DAILY_CAP;
  const today = startOfDay(now);
  const stats = {
    sent: 0, errors: 0, scanned: 0, noSequence: 0, deferredByCap: 0,
    waitingConfirmation: 0, unsubscribed: 0, skippedLanguage: 0,
  };

  for (const contact of contacts) {
    stats.scanned++;
    const email = normalizeEmail(contact.email);
    try {
      if (String(contact.properties.langue || 'fr').toLowerCase().startsWith('en')) {
        // Séquences rédigées en français uniquement : on n'envoie pas de français
        // aux contacts inscrits depuis le site anglais (voir docs/sequences-marketing.md).
        stats.skippedLanguage++;
        continue;
      }
      const seq = resolveSequence(contact.properties);
      if (!seq) {
        stats.noSequence++;
        continue;
      }

      const refsByStep = seq.steps.map((step) => ({
        stepId: step.id,
        refs: stepDocIds(seq.key, step, email).map((id) => db.collection('contentEmailsSent').doc(id)),
      }));
      const {sent, lastSentAt} = await readSentState(db, refsByStep);

      // Premier passage « sans confirmation » : on évite l'appel Firestore tant
      // que la décision ne dépend pas de la confirmation.
      let confirmed = isConfirmedByProps(contact.properties);
      const preview = pickDueStep({
        steps: seq.steps, anchorDate: seq.anchorDate, today, sentStepIds: sent, lastSentAt, confirmed: true,
      });
      if (!preview.step) continue;

      if (preview.step.needsConfirmation && !confirmed && deps.isConfirmedInStore) {
        confirmed = await deps.isConfirmedInStore(email);
        if (confirmed && deps.markConfirmed) {
          await deps.markConfirmed(email).catch((e) => log.warn(`⚠️ markConfirmed ${email}: ${e.message}`));
        }
      }
      const {step} = pickDueStep({
        steps: seq.steps, anchorDate: seq.anchorDate, today, sentStepIds: sent, lastSentAt, confirmed,
      });
      if (!step) {
        stats.waitingConfirmation++;
        continue;
      }

      if (stats.sent >= dailyCap) {
        stats.deferredByCap++;
        continue;
      }

      const unsub = await deps.createUnsubscribeContext(email, sequenceOffer(step.content));
      if (!unsub) {
        stats.unsubscribed++;
        continue;
      }

      const rawName = String(contact.properties.firstname || contact.properties.prenom || contact.name || '').trim();
      const firstName = escapeHtml(rawName);
      const fiveDaysUrl = step.oneClickFiveDays && deps.buildFiveDaysUrl ?
        deps.buildFiveDaysUrl(email, rawName) :
        null;
      const content = CONTENT[step.content]({firstName, site: seq.site, fiveDaysUrl});
      const message = renderMessage(content, {
        campaign: seq.site ? `${seq.key}_${seq.site}` : seq.key,
        contentId: step.id,
        unsubscribeUrl: unsub.unsubscribeUrl,
        firstName,
      });
      const html = deps.renderTemplate('marketing-message', {...message.templateVars, firstName});

      const text = appendFooterText(message.text, unsub.unsubscribeUrl);
      await deps.sendEmail(email, message.subject, html, text, unsub.headers);
      await db.collection('contentEmailsSent').doc(`seq_${seq.key}_${step.id}_${email}`).set({
        email,
        type: 'marketing_sequence',
        sequence: seq.key,
        step: step.id,
        site: seq.site || null,
        confirmed,
        sentAt: FieldValue.serverTimestamp(),
      });
      stats.sent++;
      if (options.sentEmails) options.sentEmails.add(email);
      log.log(`✅ Séquence ${seq.key}/${step.id} envoyée à ${email}`);
    } catch (error) {
      stats.errors++;
      log.error(`❌ Séquence : erreur pour ${email}: ${error.message}`);
    }
  }
  return stats;
}

function appendFooterText(text, unsubscribeUrl) {
  return `${text}\n\n` +
    'Vous pouvez vous opposer gratuitement à la réception de communications promotionnelles ' +
    `et vous désinscrire à tout moment : ${unsubscribeUrl}\n` +
    'Instants Zen Sàrl — Case postale, 1782 Belfaux, Suisse';
}

/**
 * Boucle d'offres : propose à chaque client, une à la fois et jamais deux fois,
 * les offres qu'il n'a pas encore et qu'on ne lui a pas encore proposées.
 *
 * @param {Object} params
 * @param {Array<Object>} params.clients  [{email, firstName, products: ['21jours'...],
 *   lastPurchaseAt: Date|null, legacyProposed?: string[], lastSentAt: Date|null}]
 * @param {Date} params.now
 * @param {Deps} params.deps
 * @param {{remaining?: number}} [params.options]
 */
async function runClientOffers({clients, now, deps, options = {}}) {
  const {db, FieldValue, log = console} = deps;
  const today = startOfDay(now);
  let remaining = options.remaining ?? DEFAULT_DAILY_CAP;
  const stats = {sent: 0, errors: 0, scanned: 0, deferredByCap: 0, unsubscribed: 0};

  for (const client of clients) {
    stats.scanned++;
    const email = normalizeEmail(client.email);
    try {
      const refs = OFFERS.map((o) => db.collection('contentEmailsSent').doc(`offer_${o.id}_${email}`));
      const snaps = await db.getAll(...refs);
      const proposed = new Set(client.legacyProposed || []);
      let lastSentAt = client.lastSentAt || null;
      snaps.forEach((snap, i) => {
        if (!snap.exists) return;
        proposed.add(OFFERS[i].id);
        const date = snapshotDate(snap.data().sentAt);
        if (date && (!lastSentAt || date > lastSentAt)) lastSentAt = date;
      });

      const {offer} = pickNextOffer({
        owned: new Set(client.products),
        proposed,
        lastPurchaseAt: client.lastPurchaseAt,
        lastSentAt,
        today,
      });
      if (!offer) continue;
      if (remaining <= 0) {
        stats.deferredByCap++;
        continue;
      }

      const unsub = await deps.createUnsubscribeContext(email, offer.id);
      if (!unsub) {
        stats.unsubscribed++;
        continue;
      }

      const firstName = escapeHtml(client.firstName || '');
      const content = OFFER_CONTENT[offer.id]({firstName});
      const message = renderMessage(content, {
        campaign: 'client_offers', contentId: offer.id, unsubscribeUrl: unsub.unsubscribeUrl, firstName,
      });
      const html = deps.renderTemplate('marketing-message', {...message.templateVars, firstName});
      const text = appendFooterText(message.text, unsub.unsubscribeUrl);
      await deps.sendEmail(email, message.subject, html, text, unsub.headers);
      await db.collection('contentEmailsSent').doc(`offer_${offer.id}_${email}`).set({
        email,
        type: 'client_offer',
        offer: offer.id,
        sentAt: FieldValue.serverTimestamp(),
      });
      remaining--;
      stats.sent++;
      if (options.sentEmails) options.sentEmails.add(email);
      log.log(`✅ Offre ${offer.id} proposée à ${email}`);
    } catch (error) {
      stats.errors++;
      log.error(`❌ Offre : erreur pour ${email}: ${error.message}`);
    }
  }
  return stats;
}

module.exports = {
  POST_CHALLENGE_OFFERS: {1: 'complet', 4: null, 8: 'complet'},
  SEQUENCES,
  OFFERS,
  CATCH_UP_DAYS,
  MIN_GAP_DAYS,
  DEFAULT_DAILY_CAP,
  URLS,
  parseContactDate,
  isExcludedDate,
  isClient,
  isConfirmedByProps,
  resolveSequence,
  stepDocIds,
  pickDueStep,
  pickNextOffer,
  renderMessage,
  escapeHtml,
  appendFooterText,
  POST_CHALLENGE,
  runProspectSequences,
  runClientOffers,
  diffDays,
  startOfDay,
  addDays,
};
