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

/**
 * Statut du pass visible sans connexion : de quoi guider la réservation, sans
 * nom, identifiant ni détail d'utilisation.
 * @param {object} status - Résultat de passService.checkUserPass
 * @return {object}
 */
function toPublicPassStatus(status) {
  const result = {
    hasActivePass: status.hasActivePass === true,
    isFirstVisit: status.isFirstVisit === true,
    canUseTrial: status.canUseTrial === true,
    availablePasses: [],
    message: status.hasActivePass ? 'Un pass actif est associé à cette adresse.' : status.message,
  };
  if (status.pass) {
    result.pass = {passType: status.pass.passType, passName: status.pass.passName};
  }
  return result;
}

/**
 * Page de confirmation d'annulation (bouton POST).
 * @param {string} token
 * @return {string}
 */
function buildCancelConfirmationPage(token) {
  const safeToken = String(token).replace(/[^A-Za-z0-9_-]/g, '');
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Annuler ma réservation | Fluance</title>
<style>
body{font-family:system-ui,sans-serif;background:#fdfaf6;color:#3e3a35;margin:0;padding:3rem 1.5rem;text-align:center}
main{max-width:32rem;margin:0 auto}
button{background:#7a1f3d;color:#fff;border:0;border-radius:999px;padding:.9rem 1.8rem;font:inherit;cursor:pointer}
a{color:#7a1f3d}
</style>
</head>
<body>
<main>
<h1>Annuler votre réservation ?</h1>
<p>Vous pourrez ensuite choisir un autre cours.</p>
<p lang="en">Cancel your booking? You can then choose another class.</p>
<form method="post">
<input type="hidden" name="token" value="${safeToken}">
<button type="submit">Oui, annuler / Yes, cancel</button>
</form>
<p><a href="https://fluance.io/">Garder ma réservation / Keep my booking</a></p>
</main>
</body>
</html>`;
}

module.exports = {
  getClientIp,
  isLocalRuntime,
  hasProvenEmail,
  toPublicPassStatus,
  buildCancelConfirmationPage,
};
