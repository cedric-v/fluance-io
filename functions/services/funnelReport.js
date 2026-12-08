/**
 * Entonnoir marketing (digest mensuel) : de l'inscription à l'achat.
 *
 * Données (toutes déjà en base, aucune nouvelle tâche planifiée) :
 * - `newsletterConfirmations` : inscriptions (créées / confirmées), par source ;
 * - `contentEmailsSent` : emails de séquence / d'offres envoyés, par séquence et étape ;
 * - `funnel_purchases` : achats (écrits par le webhook Stripe) avec l'attribution UTM
 *   transmise au paiement.
 *
 * Fonctions pures : testables sans Firebase.
 */

const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'];
const UTM_VALUE = /^[A-Za-z0-9_.\-@+ ]{1,100}$/;

/** Ne garde que les paramètres UTM valides (anti-injection : métadonnées Stripe visibles dans le Dashboard). */
function sanitizeAttribution(input) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const key of UTM_KEYS) {
    const value = input[key];
    if (typeof value === 'string' && UTM_VALUE.test(value.trim())) out[key] = value.trim();
  }
  return out;
}

/**
 * Enregistrement d'achat à partir d'une Checkout Session Stripe terminée.
 * @returns {Object|null} null si ce n'est pas un achat Fluance en ligne
 */
function buildPurchaseRecord(session) {
  const metadata = (session && session.metadata) || {};
  if (!session || metadata.system !== 'firebase' || metadata.type === 'course_booking' || metadata.passType) {
    return null;
  }
  const attribution = sanitizeAttribution(metadata);
  return {
    sessionId: session.id,
    product: metadata.product || 'inconnu',
    variant: metadata.variant || null,
    amount: typeof session.amount_total === 'number' ? session.amount_total / 100 : null,
    currency: session.currency ? String(session.currency).toUpperCase() : null,
    mode: session.mode || null,
    attribution,
    channel: attribution.utm_medium === 'email' ? 'email' : (attribution.utm_source ? 'autre_campagne' : 'direct'),
  };
}

const pct = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

/** Étape de funnel : {label, count, ofPrevious (%), ofTop (%)}. */
function stage(label, count, previous, top) {
  return {
    label,
    count,
    ofPrevious: previous === null ? null : pct(count, previous),
    ofTop: top === null ? null : pct(count, top),
  };
}

/**
 * @param {Object} data
 * @param {Object[]} data.confirmations  {sourceOptin, confirmed}
 * @param {Object[]} data.sends          {sequence, step, type, offer}
 * @param {Object[]} data.purchases      enregistrements `funnel_purchases`
 * @returns {Object} funnel structuré
 */
function buildFunnel({confirmations = [], sends = [], purchases = []}) {
  const sourceGroup = (source) => {
    const s = String(source || '');
    if (s.includes('inscription_gratuite')) return 'Compte gratuit « Ma pratique »';
    if (s.includes('5joursofferts')) return '5 jours offerts';
    if (s.includes('2pratiques')) return '2 pratiques offertes';
    if (s.startsWith('blog_') || s.includes('blog')) return 'Blogs';
    return 'Autres';
  };

  const byGroup = new Map();
  for (const c of confirmations) {
    const g = sourceGroup(c.sourceOptin);
    const row = byGroup.get(g) || {optins: 0, confirmed: 0};
    row.optins++;
    if (c.confirmed) row.confirmed++;
    byGroup.set(g, row);
  }
  const prospects = [...byGroup.entries()].map(([group, row]) => ({
    group,
    stages: [
      stage('Inscriptions', row.optins, null, null),
      stage('Adresse confirmée', row.confirmed, row.optins, row.optins),
    ],
  })).sort((a, b) => b.stages[0].count - a.stages[0].count);

  const totalOptins = confirmations.length;
  const totalConfirmed = confirmations.filter((c) => c.confirmed).length;
  const emailPurchases = purchases.filter((p) => p.channel === 'email');
  const global = [
    stage('Inscriptions (toutes sources)', totalOptins, null, null),
    stage('Adresse confirmée', totalConfirmed, totalOptins, totalOptins),
    stage('Emails de séquence envoyés', sends.filter((s) => s.type === 'marketing_sequence').length, null, null),
    stage('Achats issus d\'un email', emailPurchases.length, totalConfirmed, totalOptins),
    stage('Achats au total', purchases.length, null, null),
  ];

  const sendsBySequence = new Map();
  for (const s of sends) {
    const key = s.type === 'client_offer' ? `offres clients / ${s.offer || '?'}` : `${s.sequence || '?'} / ${s.step || '?'}`;
    sendsBySequence.set(key, (sendsBySequence.get(key) || 0) + 1);
  }

  const purchasesByCampaign = new Map();
  for (const p of purchases) {
    const campaign = p.attribution && p.attribution.utm_campaign ?
      `${p.attribution.utm_campaign}${p.attribution.utm_content ? ' / ' + p.attribution.utm_content : ''}` :
      '(direct / sans campagne)';
    const key = `${campaign} → ${p.product}${p.variant ? ' ' + p.variant : ''}`;
    const row = purchasesByCampaign.get(key) || {count: 0, revenue: 0};
    row.count++;
    row.revenue += p.amount || 0;
    purchasesByCampaign.set(key, row);
  }

  return {
    global,
    prospects,
    sends: [...sendsBySequence.entries()].sort((a, b) => b[1] - a[1]).map(([label, count]) => ({label, count})),
    purchases: [...purchasesByCampaign.entries()]
        .sort((a, b) => b[1].count - a[1].count)
        .map(([label, row]) => ({label, count: row.count, revenue: Math.round(row.revenue * 100) / 100})),
    hasAttribution: purchases.some((p) => p.attribution && p.attribution.utm_campaign),
  };
}

const fmtPct = (value) => (value === null ? '–' : `${value} %`);

function formatFunnelText(funnel, windowLabel = '30 derniers jours') {
  const lines = [`ENTONNOIR MARKETING (${windowLabel})`, ''];
  lines.push('Étapes de conversion :');
  for (const s of funnel.global) {
    lines.push(`  ${s.label} : ${s.count}` +
      (s.ofPrevious !== null ? ` (${fmtPct(s.ofPrevious)} de l'étape précédente)` : ''));
  }
  lines.push('', 'Par source d\'inscription :');
  for (const g of funnel.prospects) {
    lines.push(`  ${g.group} : ${g.stages[0].count} inscriptions → ${g.stages[1].count} confirmées ` +
      `(${fmtPct(g.stages[1].ofPrevious)})`);
  }
  lines.push('', 'Emails envoyés :');
  for (const s of funnel.sends) lines.push(`  ${s.label} : ${s.count}`);
  lines.push('', 'Achats (campagne → produit) :');
  if (!funnel.purchases.length) lines.push('  Aucun achat enregistré sur la période.');
  for (const p of funnel.purchases) lines.push(`  ${p.label} : ${p.count} (${p.revenue} CHF)`);
  if (!funnel.hasAttribution && funnel.purchases.length) {
    lines.push('', 'Note : aucun achat n\'est encore rattaché à une campagne (attribution UTM récente).');
  }
  return lines.join('\n');
}

const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function formatFunnelHtml(funnel, windowLabel = '30 derniers jours') {
  const row = (cells, bold) => '<tr>' + cells.map((c, i) =>
    `<td style="padding:6px 10px;border-bottom:1px solid #eee;${i ? 'text-align:right;' : ''}${bold ? 'font-weight:bold;' : ''}">` +
    `${c}</td>`).join('') + '</tr>';
  const table = (head, rows) => '<table style="border-collapse:collapse;width:100%;margin:8px 0 16px;font-size:14px;">' +
    row(head, true) + rows.join('') + '</table>';

  const steps = funnel.global.map((s, i) => row([
    `${i + 1}. ${esc(s.label)}`, String(s.count), s.ofPrevious !== null ? fmtPct(s.ofPrevious) : '–',
  ]));
  const prospects = funnel.prospects.map((g) => row([
    esc(g.group), String(g.stages[0].count), String(g.stages[1].count), fmtPct(g.stages[1].ofPrevious),
  ]));
  const sends = funnel.sends.map((s) => row([esc(s.label), String(s.count)]));
  const purchases = funnel.purchases.length ?
    funnel.purchases.map((p) => row([esc(p.label), String(p.count), `${p.revenue} CHF`])) :
    [row(['Aucun achat enregistré sur la période', '', ''])];

  return `<h2 style="font-size:18px;margin:24px 0 4px;">Entonnoir marketing (${esc(windowLabel)})</h2>` +
    '<h3 style="font-size:15px;margin:12px 0 0;">Étapes de conversion</h3>' +
    table(['Étape', 'Nombre', '% de l\'étape précédente'], steps) +
    '<h3 style="font-size:15px;margin:12px 0 0;">Par source d\'inscription</h3>' +
    table(['Source', 'Inscriptions', 'Confirmées', 'Taux'], prospects) +
    '<h3 style="font-size:15px;margin:12px 0 0;">Emails envoyés (séquence / étape)</h3>' +
    table(['Séquence / étape', 'Envois'], sends) +
    '<h3 style="font-size:15px;margin:12px 0 0;">Achats (campagne → produit)</h3>' +
    table(['Campagne → produit', 'Achats', 'Montant'], purchases) +
    (!funnel.hasAttribution && funnel.purchases.length ?
      '<p style="font-size:13px;color:#666;">Aucun achat n\'est encore rattaché à une campagne ' +
      '(attribution UTM récente).</p>' : '');
}

module.exports = {
  UTM_KEYS,
  sanitizeAttribution,
  buildPurchaseRecord,
  buildFunnel,
  formatFunnelText,
  formatFunnelHtml,
};
