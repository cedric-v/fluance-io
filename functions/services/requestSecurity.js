'use strict';

/**
 * Helpers de sécurité des requêtes HTTP, testables sans Firebase.
 */

/**
 * IP du client vue par Google.
 *
 * Google AJOUTE l'IP observée à la fin de X-Forwarded-For et conserve ce que le
 * client a envoyé devant : seule la DERNIÈRE valeur est fiable. Lire la première
 * permettait de choisir son IP, donc de contourner les limites de débit.
 *
 * Les appels relayés par le Worker Cloudflare portent l'IP de Cloudflare : ils
 * partagent un compteur (le front appelle les fonctions directement).
 *
 * @param {object} req - Requête HTTP (ou rawRequest pour les onCall)
 * @return {string}
 */
function getClientIp(req) {
  const headers = (req && req.headers) || {};
  const forwarded = String(headers['x-forwarded-for'] || '')
      .split(',').map((value) => value.trim()).filter(Boolean);
  if (forwarded.length > 0) return forwarded[forwarded.length - 1];
  return (req && req.ip) || (req && req.socket && req.socket.remoteAddress) || 'unknown';
}

/**
 * Émulateur Firebase local. Remplace l'ancien test « IP privée », qu'un en-tête
 * falsifié suffisait à satisfaire en production.
 * @param {object} [env]
 * @return {boolean}
 */
function isLocalRuntime(env = process.env) {
  return env.FUNCTIONS_EMULATOR === 'true';
}

/**
 * Indique si le compte a prouvé qu'il possède son adresse email.
 *
 * N'importe qui peut créer un compte avec l'adresse d'un tiers : l'égalité des
 * emails ne suffit pas pour donner accès à ses réservations ou à son pass.
 * Les comptes créés via un lien d'inscription reçu par email avant ce correctif
 * n'ont pas `email_verified` : leur token d'inscription utilisé fait foi.
 *
 * @param {object} db - Firestore
 * @param {object|null} idToken - Token Firebase décodé
 * @return {Promise<boolean>}
 */
async function hasProvenEmail(db, idToken) {
  if (!idToken || !idToken.uid || !idToken.email) return false;
  if (idToken.email_verified === true) return true;
  const email = String(idToken.email).toLowerCase().trim();
  const snapshot = await db.collection('registrationTokens')
      .where('userId', '==', idToken.uid)
      .limit(20)
      .get();
  return snapshot.docs.some((doc) => {
    const data = doc.data();
    return data.used === true && String(data.email || '').toLowerCase().trim() === email;
  });
}

module.exports = {getClientIp, isLocalRuntime, hasProvenEmail};
