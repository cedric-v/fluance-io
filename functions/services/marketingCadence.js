'use strict';

const HOUR = 3600000;
const OFFER_GAP = 7 * 24 * HOUR;

// Un même produit garde le même identifiant quel que soit le parcours.
function sequenceOffer(content) {
  if (content.startsWith('challenge21-')) return '21jours';
  if (/^(unlimited-|free-upgrade-)/.test(content)) return 'complet';
  if (content === 'pro-intro') return 'pro';
  if (/^(five-days-|blog-welcome|blog-five-days)/.test(content)) return '5jours';
  return null;
}

function canReserve(previous, offer, now) {
  if (now - previous.lastAt < 48 * HOUR) return false;
  return !offer || !(now - previous.offers?.[offer] < OFFER_GAP);
}

// Une transaction par adresse évite que deux tâches simultanées envoient
// chacune un message. La réservation reste acquise si la livraison est incertaine.
async function reserveMarketing(db, id, offer, tokenRef, tokenData) {
  const ref = db.collection('marketingCadence').doc(id);
  return db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    const now = Date.now();
    if (!canReserve(snapshot.data() || {}, offer, now)) return false;
    const state = {lastAt: now};
    if (offer) state.offers = {[offer]: now};
    tx.set(ref, state, {merge: true});
    if (tokenRef) tx.create(tokenRef, tokenData);
    return true;
  });
}

module.exports = {reserveMarketing, sequenceOffer, canReserve};
