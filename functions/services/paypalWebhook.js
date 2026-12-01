/**
 * Vérification d'authenticité des webhooks PayPal.
 *
 * PayPal signe chaque notification ; la seule vérification documentée côté
 * serveur sans dépendance supplémentaire est l'API
 * `POST /v1/notifications/verify-webhook-signature`, qui exige un jeton OAuth
 * (client id + secret) et l'ID du webhook configuré dans le dashboard PayPal.
 *
 * Sans ces trois valeurs, on REFUSE la notification (fail-closed) : un
 * webhook non vérifié permettait à n'importe qui de forger un paiement
 * « PAYMENT.CAPTURE.COMPLETED » et d'obtenir un accès payant.
 *
 * Variables d'environnement :
 *   PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET, PAYPAL_WEBHOOK_ID (obligatoires)
 *   PAYPAL_API_BASE (optionnel, défaut https://api-m.paypal.com ;
 *                    https://api-m.sandbox.paypal.com pour le sandbox)
 */

const DEFAULT_API_BASE = 'https://api-m.paypal.com';

const REQUIRED_HEADERS = {
  transmission_id: 'paypal-transmission-id',
  transmission_time: 'paypal-transmission-time',
  cert_url: 'paypal-cert-url',
  auth_algo: 'paypal-auth-algo',
  transmission_sig: 'paypal-transmission-sig',
};

/**
 * Lit la configuration PayPal ; retourne null si elle est incomplète.
 * @param {Record<string, string|undefined>} env
 * @return {{clientId: string, clientSecret: string, webhookId: string, apiBase: string}|null}
 */
function getPayPalConfig(env = process.env) {
  const clientId = (env.PAYPAL_CLIENT_ID || '').trim();
  const clientSecret = (env.PAYPAL_CLIENT_SECRET || '').trim();
  const webhookId = (env.PAYPAL_WEBHOOK_ID || '').trim();
  if (!clientId || !clientSecret || !webhookId) return null;
  const apiBase = (env.PAYPAL_API_BASE || DEFAULT_API_BASE).trim().replace(/\/+$/, '');
  return {clientId, clientSecret, webhookId, apiBase};
}

/**
 * Vérifie une notification PayPal auprès de l'API PayPal.
 *
 * @param {{headers: Record<string, string|string[]|undefined>, body: object}} req
 * @param {{clientId: string, clientSecret: string, webhookId: string, apiBase: string}} config
 * @param {typeof fetch} [fetchImpl]
 * @return {Promise<boolean>} true uniquement si PayPal répond SUCCESS.
 */
async function verifyPayPalWebhook(req, config, fetchImpl = fetch) {
  if (!config || !req || !req.body || typeof req.body !== 'object') return false;

  const headers = req.headers || {};
  const signatureFields = {};
  for (const [field, header] of Object.entries(REQUIRED_HEADERS)) {
    const value = headers[header];
    if (!value || typeof value !== 'string') return false;
    signatureFields[field] = value;
  }

  const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64');
  const tokenResponse = await fetchImpl(`${config.apiBase}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!tokenResponse.ok) {
    throw new Error(`PayPal OAuth failed (${tokenResponse.status})`);
  }
  const {access_token: accessToken} = await tokenResponse.json();
  if (!accessToken) throw new Error('PayPal OAuth returned no access token');

  const verifyResponse = await fetchImpl(
      `${config.apiBase}/v1/notifications/verify-webhook-signature`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ...signatureFields,
          webhook_id: config.webhookId,
          webhook_event: req.body,
        }),
      },
  );
  if (!verifyResponse.ok) {
    throw new Error(`PayPal signature verification failed (${verifyResponse.status})`);
  }
  const result = await verifyResponse.json();
  return result && result.verification_status === 'SUCCESS';
}

module.exports = {getPayPalConfig, verifyPayPalWebhook};
