/**
 * Logique pure des comptes gratuits « Ma pratique » (testable sans Firebase).
 *
 * Un compte gratuit alimente la séquence marketing `free_account`
 * (voir marketingSequences.js). Règles :
 * - ne jamais rétrograder un client existant (statut/est_client inchangés) ;
 * - ne jamais réinitialiser `date_optin` d'un contact déjà inscrit ;
 * - `source_optin` est fusionné (jamais écrasé).
 */

const SOURCE = 'inscription_gratuite';

/**
 * @param {Object} existing  propriétés Mailjet actuelles (Name → Value)
 * @param {{langue: string, firstName?: string, now?: Date}} ctx
 * @returns {Object} propriétés à écrire dans Mailjet
 */
function buildFreeAccountContactProps(existing = {}, {langue, firstName = '', now = new Date()} = {}) {
  const parts = String(existing.source_optin || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!parts.includes(SOURCE)) parts.push(SOURCE);

  const isClient = existing.est_client === 'True' || existing.est_client === true ||
    Boolean(String(existing.produits_achetes || '').trim());

  const props = {
    source_optin: parts.join(','),
    langue,
  };
  if (!existing.date_optin) props.date_optin = now.toISOString();
  if (!isClient) {
    props.statut = 'prospect';
    props.est_client = 'False';
  }
  if (firstName) props.firstname = firstName;
  return props;
}

/** Convertit la réponse /contactdata de Mailjet en objet Name → Value. */
function contactDataToMap(data) {
  const map = {};
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item && item.Name) map[item.Name] = item.Value;
    }
  }
  return map;
}

/** Textes de l'email de confirmation d'adresse (compte gratuit). */
function buildVerificationEmail({firstName = '', confirmationUrl, locale = 'fr'}) {
  const en = locale === 'en';
  const greeting = en ? `Hello${firstName ? ' ' + firstName : ''},` : `Bonjour${firstName ? ' ' + firstName : ''},`;
  const subject = en ?
    'Confirm your email to keep your Fluance account' :
    'Confirmez votre adresse pour votre compte Ma pratique Fluance';
  const text = en ?
    `${greeting}\n\nThank you for creating your free Fluance account. Please confirm your email address by ` +
      `clicking this link:\n\n${confirmationUrl}\n\nThe link is valid for 7 days. Your practices stay available ` +
      `in the meantime.\n\nIf you did not create this account, you can ignore this email.` :
    `${greeting}\n\nMerci d'avoir créé votre compte gratuit Ma pratique Fluance. Confirmez votre adresse ` +
      `email en cliquant sur ce lien :\n\n${confirmationUrl}\n\nLe lien est valide 7 jours. Vos pratiques ` +
      `restent accessibles en attendant.\n\nSi vous n'avez pas créé ce compte, vous pouvez ignorer cet email.`;
  return {subject, text};
}

module.exports = {SOURCE, buildFreeAccountContactProps, contactDataToMap, buildVerificationEmail};
