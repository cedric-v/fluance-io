'use strict';

/**
 * Paiements Stripe qui échouent ou s'arrêtent : relances, suspension, annulation,
 * remboursement et retrait d'accès. Extrait de `index.js`, qui garde les fonctions
 * déployées (`webhookStripe`, `processPendingSuspensions`) et leur configuration.
 *
 * Règles de relance : docs/fonctionnel/GESTION_ECHECS_PAIEMENT.md
 */

const {FieldValue, Timestamp} = require('firebase-admin/firestore');
const fluanceTax = require('./fluanceTax');
const {loadEmailTemplate} = require('./emailTemplates');
const {getInvoiceSubscriptionId} = require('./stripeCompat');

const MAX_ATTEMPTS = 3; // échecs avant suspension
const GRACE_DAYS = 3; // délai entre le dernier échec et la suspension
const PORTAL_LOGIN_URL = 'https://billing.stripe.com/p/login/4gM3coe0tgPp3Qcd608k800';
const MEMBER_URL = 'https://fluance.io/mon-compte';
const PRODUCT_NAME = 'Approche Fluance complète';

// Seul l'abonnement Fluance suit ces relances : les autres produits facturés en
// plusieurs fois (cedricv.com) n'ont ni accès à suspendre ni emails adaptés.
const DUNNING_PRODUCT = 'complet';

const getStripe = () => require('stripe')(process.env.STRIPE_SECRET_KEY);

/** Prénom du client, ou chaîne vide (les templates gèrent « Bonjour, »). */
async function findFirstName(db, email) {
  try {
    const {docs} = await db.collection('users').where('email', '==', email).limit(1).get();
    const user = docs.length ? docs[0].data() : {};
    return user.firstName || user.name?.split(' ')[0] || '';
  } catch (error) {
    console.warn('Error fetching user data:', error.message);
    return '';
  }
}

/** Lien du portail Stripe où le client met à jour sa carte. */
async function createPortalLink(stripe, customer, fallback) {
  try {
    const session = await stripe.billingPortal.sessions.create({customer, return_url: MEMBER_URL});
    return session.url;
  } catch (error) {
    console.error('Error creating Stripe portal link:', error.message);
    return fallback;
  }
}

/** Nouveau paiement pour un abonnement dont le tout premier prélèvement a échoué. */
async function createRetryLink(stripe, invoice, subscription, email) {
  try {
    // Mêmes métadonnées que l'abonnement d'origine : l'email sert à retirer l'accès à l'annulation.
    const metadata = {...subscription.metadata, email};
    const session = await stripe.checkout.sessions.create({
      ...await fluanceTax.retryItems(stripe, DUNNING_PRODUCT, subscription, invoice),
      allowed_payment_method_types: ['card'],
      mode: 'subscription',
      customer_email: email,
      success_url: 'https://fluance.io/success?session_id={CHECKOUT_SESSION_ID}',
      cancel_url: 'https://fluance.io/cancel',
      metadata,
      subscription_data: {metadata},
    });
    return session.url;
  } catch (error) {
    console.error('Error creating Stripe retry link:', error.message);
    return 'https://fluance.io/decouvrir-ma-pratique/';
  }
}

function paypalLink(adminEmail) {
  return `mailto:${adminEmail}?subject=Demande%20lien%20PayPal&` +
    `body=Bonjour,%20je%20souhaite%20recevoir%20un%20lien%20de%20paiement%20PayPal%20pour%20mon%20abonnement.`;
}

/** Email adapté : premier paiement refusé, ou renouvellement avec le nombre de tentatives restantes. */
async function buildFailureEmail({db, adminEmail}, failure, invoice, subscription) {
  const stripe = getStripe();
  const variables = {
    firstName: await findFirstName(db, failure.email),
    productName: PRODUCT_NAME,
    failureReason: 'Carte refusée ou fonds insuffisants',
    paypalRequestLink: paypalLink(adminEmail),
  };
  if (failure.isFirstPayment) {
    return {
      template: 'echec-paiement-premier-abonnement',
      subject: 'Finaliser votre abonnement Fluance - Paiement requis',
      variables: {
        ...variables,
        stripePaymentLink: await createRetryLink(stripe, invoice, subscription, failure.email),
        amount: `${failure.amount} ${failure.currency}`,
        reference: `FLU-${failure.subscriptionId.substring(0, 8)}`,
      },
    };
  }
  const remaining = MAX_ATTEMPTS - failure.attemptCount;
  return {
    template: 'echec-paiement-renouvellement',
    subject: '⚠️ Problème de paiement - Action requise pour votre abonnement',
    variables: {
      ...variables,
      attemptNumber: failure.attemptCount,
      maxAttempts: MAX_ATTEMPTS,
      warningMessage: remaining > 0 ?
        `Vous avez encore ${remaining} tentative(s) avant la suspension.` :
        '⚠️ Attention : Il s\'agit de votre dernière tentative. Si le paiement n\'est pas effectué ' +
        `dans les ${GRACE_DAYS} jours, votre abonnement sera suspendu.`,
      updatePaymentLink: await createPortalLink(stripe, subscription.customer, PORTAL_LOGIN_URL),
    },
  };
}

/** Envoie l'email d'échec. Une panne d'envoi ne bloque pas le suivi. */
async function notifyFailure(deps, ref, failure, invoice, subscription) {
  try {
    const {template, subject, variables} = await buildFailureEmail(deps, failure, invoice, subscription);
    await deps.sendMailjetEmail(
        failure.email,
        subject,
        loadEmailTemplate(template, variables),
        `${subject}\n\nBonjour ${variables.firstName},\n\nVotre paiement n'a pas pu être effectué. ` +
        'Veuillez mettre à jour votre moyen de paiement.',
        process.env.MAILJET_API_KEY,
        process.env.MAILJET_API_SECRET,
        'support@actu.fluance.io',
        'Cédric de Fluance',
    );
    // Timestamp.now() et non serverTimestamp() : Firestore refuse ce dernier dans un tableau.
    const sent = {template, sentAt: Timestamp.now(), attemptNumber: failure.attemptCount};
    await ref.update({emailsSent: [...failure.emailsSent, sent]});
  } catch (error) {
    console.error('❌ Error sending payment failure email:', error.message);
  }
}

/** Ajoute l'échec au dossier existant, ou en ouvre un nouveau si le précédent est clos. */
function nextFailureState(previous, invoice, subscription, email) {
  const attempt = {
    invoiceId: invoice.id,
    amount: invoice.amount_due / 100, // centimes
    currency: invoice.currency.toUpperCase(),
    failedAt: Timestamp.now(),
  };
  const open = previous && previous.status !== 'resolved' ? previous : {
    email,
    subscriptionId: subscription.id,
    product: DUNNING_PRODUCT,
    firstFailureAt: attempt.failedAt,
    status: 'active', // active, pending_suspension, suspended, resolved
  };
  return {
    ...open,
    invoiceId: attempt.invoiceId,
    amount: attempt.amount,
    currency: attempt.currency,
    attemptCount: (open.attemptCount || 0) + 1,
    lastFailureAt: attempt.failedAt,
    isFirstPayment: ['incomplete', 'incomplete_expired'].includes(subscription.status),
    failureReasons: [...(open.failureReasons || []), attempt],
    emailsSent: open.emailsSent || [],
  };
}

/**
 * Suit un paiement d'abonnement refusé : un email à chaque échec, puis une
 * suspension programmée après MAX_ATTEMPTS échecs. Stripe continue ses propres
 * relances pendant le délai de grâce : un paiement réussi clôt le dossier.
 * @param {Object} deps - voir createPaymentFailures
 */
async function handlePaymentFailure(deps, invoice, subscription, customerEmail) {
  const email = customerEmail.toLowerCase().trim();
  const ref = deps.db.collection('paymentFailures').doc(`${subscription.id}_${email}`);
  const failure = nextFailureState((await ref.get()).data(), invoice, subscription, email);
  // Dossier déjà en cours de suspension : on note l'échec, sans repousser l'échéance ni réécrire au client.
  const isOpen = failure.status === 'active';
  if (isOpen && !failure.isFirstPayment && failure.attemptCount >= MAX_ATTEMPTS) {
    failure.status = 'pending_suspension';
    failure.suspendAt = Timestamp.fromMillis(Date.now() + GRACE_DAYS * 24 * 60 * 60 * 1000);
  }
  await ref.set(failure);
  if (isOpen) await notifyFailure(deps, ref, failure, invoice, subscription);
}

/** Produits d'un compte, y compris l'ancien format à un seul `product`. */
function readProducts(user) {
  if (user.products?.length) return user.products;
  if (!user.product) return [];
  return [{
    name: user.product,
    startDate: user.registrationDate || user.createdAt || null,
    purchasedAt: user.createdAt || null,
  }];
}

/** Comptes d'un client : rangés par uid, ou par email pour les plus anciens. */
async function findUserDocs(db, email) {
  const [byId, byEmail] = await Promise.all([
    db.collection('users').doc(email).get(),
    db.collection('users').where('email', '==', email).get(),
  ]);
  const docs = byEmail.docs.filter((doc) => doc.id !== byId.id);
  return byId.exists ? [byId, ...docs] : docs;
}

/** Écrit les produits, et l'ancien champ `product` qui redonnerait sinon l'accès. */
function saveProducts(ref, products) {
  return ref.update({products, product: products[0]?.name || null});
}

/**
 * Retire un produit des comptes d'un client.
 * @param {Object} db - Base Firestore
 * @param {string} email - Email du client
 * @param {string} productName - 'complet', '21jours'...
 * @param {string|null} subscriptionId - Abonnement arrêté : un compte passé à un autre abonnement est conservé
 * @returns {Promise<Array<{userId: string, product: Object}>>} accès retirés
 */
async function removeProductFromUser(db, email, productName, subscriptionId = null) {
  const removed = [];
  for (const doc of await findUserDocs(db, email.toLowerCase().trim())) {
    const user = doc.data();
    const products = readProducts(user);
    const product = products.find((p) => p.name === productName);
    const replaced = subscriptionId && user.stripeSubscriptionId && user.stripeSubscriptionId !== subscriptionId;
    if (!product || replaced) continue;
    await saveProducts(doc.ref, products.filter((p) => p.name !== productName));
    removed.push({userId: doc.id, product});
  }
  console.log(`Product ${productName}: access removed from ${removed.length} account(s)`);
  return removed;
}

/** Rend les accès retirés par une suspension. */
async function restoreAccess(db, removedAccess) {
  for (const {userId, product} of removedAccess) {
    const doc = await db.collection('users').doc(userId).get();
    if (!doc.exists) continue;
    const products = readProducts(doc.data());
    if (!products.some((p) => p.name === product.name)) await saveProducts(doc.ref, [...products, product]);
  }
}

/**
 * Clôt les dossiers d'échec d'un abonnement, payé ou annulé. S'il a été payé
 * après une suspension, l'accès et les prélèvements reprennent.
 */
async function closeFailures({db}, subscription, reason) {
  const {docs} = await db.collection('paymentFailures').where('subscriptionId', '==', subscription.id).get();
  for (const doc of docs) {
    const failure = doc.data();
    if (failure.status === 'resolved') continue;
    if (reason === 'paid' && failure.status === 'suspended') {
      await restoreAccess(db, failure.removedAccess || []);
      // Une pause choisie par le client utilise `void` : elle n'est pas levée.
      if (subscription.pause_collection?.behavior === 'mark_uncollectible') {
        await getStripe().subscriptions.update(subscription.id, {pause_collection: ''});
      }
    }
    await doc.ref.update({status: 'resolved', resolvedReason: reason, resolvedAt: FieldValue.serverTimestamp()});
  }
}

/** Marque une réservation impayée. Une réservation confirmée ou annulée n'est pas modifiée. */
function markBookingFailed(db, ref, message) {
  return db.runTransaction(async (tx) => {
    const booking = (await tx.get(ref)).data();
    if (!['pending', 'payment_failed'].includes(booking?.status)) return null;
    tx.update(ref, {
      status: 'payment_failed',
      paymentError: message || 'Payment failed',
      paymentFailedAt: new Date(),
      updatedAt: new Date(),
      // Marquer pour relance abandon de panier (sera envoyé par la fonction scheduled)
      cartAbandonmentEmailSent: false,
    });
    return booking;
  });
}

/** Relance immédiate du client dont le paiement de réservation a été refusé. */
async function sendBookingFailureEmail({db, sendCartAbandonmentEmail}, ref, booking) {
  if (!process.env.MAILJET_API_KEY || !process.env.MAILJET_API_SECRET) return;
  try {
    const course = (await db.collection('courses').doc(booking.courseId).get()).data() || {};
    const details = {
      firstName: '', courseName: course.title, courseDate: course.date, courseTime: course.time, amount: 0,
      stripeClientSecret: null, ...booking,
    };
    await sendCartAbandonmentEmail(
        details.email,
        details.firstName,
        details.courseName || 'Cours Fluance',
        details.courseDate,
        details.courseTime,
        details.amount,
        details.stripeClientSecret,
        details.bookingId,
        'payment_failed',
        process.env.MAILJET_API_KEY,
        process.env.MAILJET_API_SECRET,
    );
    await ref.update({cartAbandonmentEmailSent: true, cartAbandonmentEmailSentAt: new Date()});
  } catch (error) {
    console.error('Error sending cart abandonment email:', error);
  }
}

// Paiement refusé pour une réservation de cours
async function onBookingPaymentFailed(deps, event, res) {
  const paymentIntent = event.data.object;
  const bookingId = paymentIntent.metadata?.bookingId;

  // Uniquement pour Fluance (system: firebase)
  if (paymentIntent.metadata?.system !== 'firebase') {
    return res.status(200).json({received: true, ignored: true, reason: 'not_fluance_system'});
  }
  if (!bookingId) return;

  try {
    const ref = deps.db.collection('bookings').doc(bookingId);
    const booking = await markBookingFailed(deps.db, ref, paymentIntent.last_payment_error?.message);
    if (booking) await sendBookingFailureEmail(deps, ref, booking);
    return res.status(200).json({received: true, bookingUpdated: Boolean(booking)});
  } catch (error) {
    console.error('Error updating booking status:', error);
    return res.status(500).send('Error updating booking');
  }
}

/** Annule le pass semestriel lié à l'abonnement, s'il existe. */
async function cancelPass(db, subscriptionId) {
  const {docs} = await db.collection('userPasses')
      .where('stripeSubscriptionId', '==', subscriptionId).limit(1).get();
  if (!docs.length) return false;
  await docs[0].ref.update({status: 'cancelled', cancelledAt: new Date(), updatedAt: new Date()});
  return true;
}

/** Email du client : absent des métadonnées des abonnements les plus anciens. */
async function subscriptionEmail(subscription) {
  if (subscription.metadata?.email) return subscription.metadata.email;
  return (await getStripe().customers.retrieve(subscription.customer)).email;
}

// Abonnement terminé (résilié, ou impayé jusqu'au bout des relances Stripe)
async function onSubscriptionDeleted(deps, event, res) {
  const subscription = event.data.object;
  const {system, product} = subscription.metadata || {};
  try {
    if (await cancelPass(deps.db, subscription.id)) {
      return res.status(200).json({received: true, passCancelled: true});
    }
    // Seul « complet » donne un accès à retirer.
    if (system !== 'firebase' || product !== 'complet') {
      console.log(`Subscription cancellation ignored - système: ${system}, produit: ${product}`);
      return res.status(200).json({received: true, ignored: true});
    }
    const email = await subscriptionEmail(subscription);
    if (!email) {
      console.error('No email found in subscription cancellation event');
      return res.status(400).send('No email found');
    }
    await removeProductFromUser(deps.db, email, 'complet', subscription.id);
    await closeFailures(deps, subscription, 'subscription_deleted');
    return res.status(200).json({received: true});
  } catch (error) {
    console.error('Error processing subscription cancellation:', error);
    return res.status(500).send('Error processing cancellation');
  }
}

// Prélèvement d'abonnement refusé
async function onInvoicePaymentFailed(deps, event, res) {
  const invoice = event.data.object;
  if (!invoice.customer_email) {
    console.error('No email found in payment failed event');
    return res.status(400).send('No email found');
  }
  const subscriptionId = getInvoiceSubscriptionId(invoice);
  if (!subscriptionId) {
    console.log('Payment failed, no subscription (one-time payment)');
    return res.status(200).json({received: true});
  }
  try {
    const subscription = await getStripe().subscriptions.retrieve(subscriptionId);
    const {system, product} = subscription.metadata || {};
    if (system !== 'firebase' || product !== DUNNING_PRODUCT) {
      console.log(`Payment failure ignored - système: ${system}, produit: ${product}`);
      return res.status(200).json({received: true, ignored: true});
    }
    await handlePaymentFailure(deps, invoice, subscription, invoice.customer_email);
    return res.status(200).json({received: true});
  } catch (error) {
    // 500 : Stripe renverra l'événement, l'échec n'est pas perdu.
    console.error('Error processing payment failed event:', error);
    return res.status(500).send('Error processing payment failure');
  }
}

/** Client et produit d'un remboursement : dans la charge, sinon le client Stripe, sinon le PaymentIntent. */
async function refundDetails(charge) {
  const details = {
    email: charge.metadata?.email || charge.billing_details?.email,
    product: charge.metadata?.product,
    system: charge.metadata?.system,
  };
  const stripe = getStripe();
  const sources = [
    [charge.customer, (id) => stripe.customers.retrieve(id)],
    [charge.payment_intent, (id) => stripe.paymentIntents.retrieve(id)],
  ];
  for (const [id, retrieve] of sources) {
    if (!id || (details.email && details.product && details.system)) continue;
    const {email, metadata = {}} = await retrieve(id);
    details.email = details.email || email || metadata.email;
    details.product = details.product || metadata.product;
    details.system = details.system || metadata.system;
  }
  return details;
}

// Remboursement : seuls les produits payés en une fois perdent leur accès
// (« complet » est un abonnement), et seulement s'ils sont remboursés en totalité.
async function onChargeRefunded({db}, event, res) {
  const charge = event.data.object;
  try {
    const {email, product, system} = await refundDetails(charge);
    const refundable = ['21jours', 'sos-dos-cervicales'].includes(product);
    if (!charge.refunded || !email || system !== 'firebase' || !refundable) {
      console.log(`Refund ignored - total: ${charge.refunded}, système: ${system}, produit: ${product}`);
      return res.status(200).json({received: true, ignored: true});
    }
    await removeProductFromUser(db, email, product);
    return res.status(200).json({received: true});
  } catch (error) {
    console.error('Error removing product after refund:', error);
    return res.status(500).send('Error processing refund');
  }
}

/** Suspend un abonnement impayé, sauf s'il a été payé entre-temps. */
async function suspend(deps, doc) {
  const {email, product, subscriptionId} = doc.data();
  const stripe = getStripe();
  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  if (['active', 'trialing'].includes(subscription.status)) {
    await closeFailures(deps, subscription, 'paid');
    return;
  }
  if (subscription.status !== 'canceled' && !subscription.pause_collection) {
    await stripe.subscriptions.update(subscriptionId, {pause_collection: {behavior: 'mark_uncollectible'}});
  }
  const removedAccess = await removeProductFromUser(deps.db, email, product, subscriptionId);
  await doc.ref.update({status: 'suspended', suspendedAt: FieldValue.serverTimestamp(), removedAccess});
  if (!removedAccess.length) return; // aucun accès retiré : rien à annoncer

  await deps.sendMailjetEmail(
      email,
      'Votre abonnement Fluance a été suspendu',
      loadEmailTemplate('suspension-abonnement', {
        firstName: await findFirstName(deps.db, email),
        productName: PRODUCT_NAME,
        reactivateLink: await createPortalLink(stripe, subscription.customer, MEMBER_URL),
      }),
      `Votre abonnement ${PRODUCT_NAME} a été suspendu après plusieurs tentatives de paiement échouées.`,
      process.env.MAILJET_API_KEY,
      process.env.MAILJET_API_SECRET,
      'support@actu.fluance.io',
      'Cédric de Fluance',
  );
}

/** Retire l'accès des abonnements impayés dont le délai de grâce est écoulé. */
async function processPendingSuspensions(deps) {
  const {docs} = await deps.db.collection('paymentFailures').where('status', '==', 'pending_suspension').get();
  // Échéance filtrée ici : la combiner au statut dans la requête exigerait un index composite.
  const due = docs.filter((doc) => doc.data().suspendAt.toMillis() <= Date.now());
  console.log(`📊 Found ${due.length} subscriptions to suspend`);
  for (const doc of due) {
    try {
      await suspend(deps, doc);
    } catch (error) {
      // Dossier laissé en attente : nouvel essai le lendemain.
      console.error(`❌ Error processing suspension ${doc.id}:`, error.message);
    }
  }
}

/**
 * @param {Object} deps
 * @param {Object} deps.db base Firestore
 * @param {string} deps.adminEmail adresse du support (liens « demander un lien PayPal »)
 * @param {Function} deps.sendMailjetEmail
 * @param {Function} deps.sendCartAbandonmentEmail
 * @returns {{webhookHandlers: Object<string, Function>, onSubscriptionPaid: Function,
 *            processPendingSuspensions: Function}}
 */
function createPaymentFailures(deps) {
  const bind = (handler) => (event, res) => handler(deps, event, res);
  return {
    // Un gestionnaire renvoie la réponse envoyée, ou rien si l'événement n'est pas pour lui.
    webhookHandlers: {
      'payment_intent.payment_failed': bind(onBookingPaymentFailed),
      'customer.subscription.deleted': bind(onSubscriptionDeleted),
      'invoice.payment_failed': bind(onInvoicePaymentFailed),
      'charge.refunded': bind(onChargeRefunded),
    },
    onSubscriptionPaid: (subscription) => closeFailures(deps, subscription, 'paid'),
    processPendingSuspensions: () => processPendingSuspensions(deps),
  };
}

module.exports = {createPaymentFailures};
