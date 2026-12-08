/**
 * Calendrier des relances de paniers abandonnés (produits en ligne, ex. défi 21 jours).
 *
 * La session Stripe Checkout expire après 24 h. La fonction planifiée tourne toutes les
 * SCHEDULE_INTERVAL_HOURS heures : pour ne jamais rater une relance, chaque seuil doit être
 * inférieur à 24 h - SCHEDULE_INTERVAL_HOURS (voir le test cartAbandonment.test.js).
 */

const SCHEDULE_INTERVAL_HOURS = 6;
const STRIPE_SESSION_TTL_HOURS = 24;
const REMINDER_THRESHOLD_HOURS = [2, 12];

/**
 * @param {number} remindersSent relances déjà envoyées
 * @param {number} hoursSinceCreation âge du panier en heures
 * @returns {boolean} true si la prochaine relance est due
 */
function isOnlineReminderDue(remindersSent, hoursSinceCreation) {
  if (hoursSinceCreation > STRIPE_SESSION_TTL_HOURS) return false;
  const threshold = REMINDER_THRESHOLD_HOURS[remindersSent];
  return threshold !== undefined && hoursSinceCreation >= threshold;
}

module.exports = {
  SCHEDULE_INTERVAL_HOURS,
  STRIPE_SESSION_TTL_HOURS,
  REMINDER_THRESHOLD_HOURS,
  isOnlineReminderDue,
};
