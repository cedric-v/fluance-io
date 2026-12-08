/**
 * Compatibilité des objets Stripe entre anciennes et nouvelles versions d'API
 * (le compte et le SDK v23 sont en `2026-11-18.endive`).
 *
 * Depuis l'API « basil » (2025) :
 * - `invoice.subscription` → `invoice.parent.subscription_details.subscription`
 * - `invoice.payment_intent` → `invoice.payments[]` (non inclus par défaut dans un webhook)
 * - `subscription.current_period_end` → `subscription.items.data[].current_period_end`
 * - `latest_invoice.payment_intent` → `latest_invoice.confirmation_secret.client_secret`
 *
 * Chaque helper lit d'abord la forme récente puis retombe sur l'ancienne, afin de
 * fonctionner quelle que soit la version d'API du endpoint webhook.
 */

/** Identifiant (string) d'un champ Stripe étendu ou non. */
function toId(value) {
  if (!value) return null;
  return typeof value === 'string' ? value : (value.id || null);
}

/** @returns {string|null} id de l'abonnement lié à une facture. */
function getInvoiceSubscriptionId(invoice) {
  if (!invoice) return null;
  const details = invoice.parent && invoice.parent.subscription_details;
  return toId(details && details.subscription) ||
    toId(invoice.subscription) ||
    toId(invoice.lines && invoice.lines.data && invoice.lines.data[0] &&
      invoice.lines.data[0].parent && invoice.lines.data[0].parent.subscription_item_details &&
      invoice.lines.data[0].parent.subscription_item_details.subscription) ||
    null;
}

/** @returns {string|null} id du PaymentIntent d'une facture (si disponible dans l'objet reçu). */
function getInvoicePaymentIntentId(invoice) {
  if (!invoice) return null;
  const fromPayments = invoice.payments && invoice.payments.data && invoice.payments.data[0] &&
    invoice.payments.data[0].payment && invoice.payments.data[0].payment.payment_intent;
  return toId(invoice.payment_intent) || toId(fromPayments) || null;
}

/** @returns {number|null} fin de période courante (timestamp en secondes). */
function getSubscriptionPeriodEnd(subscription) {
  if (!subscription) return null;
  if (subscription.current_period_end) return subscription.current_period_end;
  const ends = ((subscription.items && subscription.items.data) || [])
      .map((item) => item.current_period_end)
      .filter(Boolean);
  return ends.length ? Math.max(...ends) : null;
}

/** @returns {{clientSecret: string|null, paymentIntentId: string|null}} paiement à confirmer côté client. */
function getInvoiceClientSecret(invoice) {
  if (!invoice) return {clientSecret: null, paymentIntentId: null};
  const secret = (invoice.confirmation_secret && invoice.confirmation_secret.client_secret) ||
    (invoice.payment_intent && invoice.payment_intent.client_secret) || null;
  const paymentIntentId = toId(invoice.payment_intent) ||
    (secret ? String(secret).split('_secret_')[0] : null);
  return {clientSecret: secret, paymentIntentId};
}

module.exports = {
  getInvoiceSubscriptionId,
  getInvoicePaymentIntentId,
  getSubscriptionPeriodEnd,
  getInvoiceClientSecret,
};
