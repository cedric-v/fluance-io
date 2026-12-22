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

/**
 * Gère les échecs de paiement avec relances progressives et désactivation après plusieurs tentatives
 * Conforme aux bonnes pratiques européennes (délai de grâce, plusieurs tentatives, options alternatives)
 * @param {Object} deps - voir createPaymentFailures
 * @param {object} invoice - Objet invoice Stripe
 * @param {object} subscription - Objet subscription Stripe (optionnel)
 * @param {string} customerEmail - Email du client
 * @param {string} apiKey - Clé API Mailjet
 * @param {string} apiSecret - Secret API Mailjet
 */
async function handlePaymentFailure(
    {db, adminEmail, sendMailjetEmail}, invoice, subscription, customerEmail, apiKey, apiSecret,
) {
  try {
    const emailLower = customerEmail.toLowerCase().trim();
    const subscriptionId = getInvoiceSubscriptionId(invoice);
    const invoiceId = invoice.id;
    const amount = invoice.amount_due / 100; // Convertir de centimes
    const currency = invoice.currency.toUpperCase();

    // Déterminer si c'est un premier paiement ou un renouvellement
    const isFirstPayment = !subscription || subscription.status === 'incomplete' || subscription.status === 'incomplete_expired';
    const product = subscription?.metadata?.product || 'complet';
    const system = subscription?.metadata?.system;

    // Vérifier que c'est pour le système Firebase
    if (system !== 'firebase') {
      console.log(`Payment failure ignored - système: ${system || 'non défini'}`);
      return {ignored: true, reason: 'Not Firebase system'};
    }

    // Récupérer ou créer le document de suivi des échecs
    const failureDocRef = db.collection('paymentFailures').doc(`${subscriptionId || invoiceId}_${emailLower}`);
    const failureDoc = await failureDocRef.get();

    let failureData;
    if (failureDoc.exists) {
      failureData = failureDoc.data();
      failureData.attemptCount = (failureData.attemptCount || 0) + 1;
      failureData.lastFailureAt = FieldValue.serverTimestamp();
      failureData.failureReasons = failureData.failureReasons || [];
      failureData.failureReasons.push({
        invoiceId: invoiceId,
        reason: invoice.last_payment_error?.message || 'Unknown error',
        amount: amount,
        currency: currency,
        failedAt: FieldValue.serverTimestamp(),
      });
    } else {
      failureData = {
        email: emailLower,
        subscriptionId: subscriptionId,
        invoiceId: invoiceId,
        product: product,
        amount: amount,
        currency: currency,
        attemptCount: 1,
        firstFailureAt: FieldValue.serverTimestamp(),
        lastFailureAt: FieldValue.serverTimestamp(),
        isFirstPayment: isFirstPayment,
        failureReasons: [{
          invoiceId: invoiceId,
          reason: invoice.last_payment_error?.message || 'Unknown error',
          amount: amount,
          currency: currency,
          failedAt: FieldValue.serverTimestamp(),
        }],
        emailsSent: [],
        status: 'active', // active, suspended, resolved
      };
    }

    // Constantes pour les bonnes pratiques européennes
    const MAX_ATTEMPTS = 3; // 3 tentatives avant suspension

    const isLastAttempt = failureData.attemptCount >= MAX_ATTEMPTS;
    const shouldSuspend = failureData.attemptCount >= MAX_ATTEMPTS;

    // Mettre à jour le document
    await failureDocRef.set(failureData, {merge: true});

    // Récupérer les informations du client depuis Firestore
    let firstName = '';
    try {
      const userQuery = await db.collection('users')
          .where('email', '==', emailLower)
          .limit(1)
          .get();
      if (!userQuery.empty) {
        const userData = userQuery.docs[0].data();
        firstName = userData.name?.split(' ')[0] || '';
      }
    } catch (error) {
      console.warn('Error fetching user data:', error.message);
    }

    // Générer les liens de paiement
    let stripePaymentLink = '';
    let updatePaymentLink = '';
    let reactivateLink = '';

    if (process.env.STRIPE_SECRET_KEY && typeof require !== 'undefined') {
      try {
        const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);

        if (isFirstPayment) {
          // Pour le premier paiement, créer un lien de paiement
          const checkoutSession = await stripe.checkout.sessions.create({
            ...await fluanceTax.retryItems(stripe, product, subscription, invoice),
            allowed_payment_method_types: ['card'],
            mode: 'subscription',
            customer_email: emailLower,
            success_url: `https://fluance.io/success?session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `https://fluance.io/cancel`,
            metadata: {
              system: 'firebase',
              product: product,
            },
            subscription_data: {
              metadata: {
                system: 'firebase',
                product: product,
              },
            },
          });
          stripePaymentLink = checkoutSession.url;
        } else if (subscriptionId) {
          // Pour les renouvellements, créer un lien de mise à jour de carte
          const customerPortal = await stripe.billingPortal.sessions.create({
            customer: subscription.customer,
            return_url: 'https://fluance.io/mon-compte',
          });
          updatePaymentLink = customerPortal.url;
          reactivateLink = customerPortal.url;
        }
      } catch (stripeError) {
        console.error('Error creating Stripe links:', stripeError.message);
      }
    }

    // Préparer les variables pour les emails
    const productName = product === 'complet' ? 'Approche Fluance complète' : product;
    const failureReason = invoice.last_payment_error?.message || 'Carte refusée ou fonds insuffisants';
    const warningMessage = isLastAttempt ?
      '⚠️ Attention : Il s\'agit de votre dernière tentative. Si le paiement n\'est pas effectué dans les 3 jours, votre abonnement sera suspendu.' :
      `Vous avez encore ${MAX_ATTEMPTS - failureData.attemptCount} tentative(s) avant la suspension.`;

    // Envoyer l'email approprié
    let emailTemplate;
    let emailSubject;
    let emailVariables;

    if (isFirstPayment) {
      // Email pour premier paiement échoué
      emailTemplate = 'echec-paiement-premier-abonnement';
      emailSubject = `Finaliser votre abonnement Fluance - Paiement requis`;
      emailVariables = {
        firstName: firstName || 'Bonjour',
        productName: productName,
        failureReason: failureReason,
        stripePaymentLink: stripePaymentLink ||
          'https://fluance.io/decouvrir-ma-pratique/',
        paypalRequestLink: `mailto:${adminEmail}?subject=Demande%20lien%20PayPal&` +
          `body=Bonjour,%20je%20souhaite%20recevoir%20un%20lien%20de%20paiement%20PayPal%20pour%20mon%20abonnement.`,
        amount: `${amount} ${currency}`,
        reference: `FLU-${subscriptionId?.substring(0, 8) || invoiceId.substring(0, 8)}`,
      };
    } else {
      // Email pour renouvellement échoué
      emailTemplate = 'echec-paiement-renouvellement';
      emailSubject = `⚠️ Problème de paiement - Action requise pour votre abonnement`;
      emailVariables = {
        firstName: firstName || 'Bonjour',
        productName: productName,
        failureReason: failureReason,
        attemptNumber: failureData.attemptCount,
        maxAttempts: MAX_ATTEMPTS,
        warningMessage: warningMessage,
        updatePaymentLink: updatePaymentLink ||
          'https://billing.stripe.com/p/login/4gM3coe0tgPp3Qcd608k800',
        paypalRequestLink: `mailto:${adminEmail}?subject=Demande%20lien%20PayPal&` +
          `body=Bonjour,%20je%20souhaite%20recevoir%20un%20lien%20de%20paiement%20PayPal%20pour%20mon%20abonnement.`,
      };
    }

    // Envoyer l'email
    try {
      const emailHtml = loadEmailTemplate(emailTemplate, emailVariables);
      const emailText = `${emailSubject}\n\nBonjour ${firstName || ''},\n\nVotre paiement n'a pas pu être effectué. Veuillez mettre à jour votre moyen de paiement.`;

      await sendMailjetEmail(
          emailLower,
          emailSubject,
          emailHtml,
          emailText,
          apiKey,
          apiSecret,
          'support@actu.fluance.io',
          'Cédric de Fluance',
      );

      // Enregistrer l'email envoyé
      failureData.emailsSent = failureData.emailsSent || [];
      failureData.emailsSent.push({
        template: emailTemplate,
        sentAt: FieldValue.serverTimestamp(),
        attemptNumber: failureData.attemptCount,
      });
      await failureDocRef.update({emailsSent: failureData.emailsSent});

      console.log(
          `✅ Payment failure email sent to ${emailLower} ` +
        `(attempt ${failureData.attemptCount}/${MAX_ATTEMPTS})`,
      );
    } catch (emailError) {
      console.error(`❌ Error sending payment failure email to ${emailLower}:`, emailError.message);
    }

    // Si c'est la dernière tentative, suspendre l'abonnement après le délai de grâce
    if (shouldSuspend) {
      // Programmer la suspension dans 3 jours (délai de grâce supplémentaire)
      const suspendAt = new Date();
      suspendAt.setDate(suspendAt.getDate() + 3);

      await failureDocRef.update({
        status: 'pending_suspension',
        suspendAt: Timestamp.fromDate(suspendAt),
      });

      console.log(`⚠️ Subscription ${subscriptionId} will be suspended on ${suspendAt.toISOString()}`);

      // Envoyer un email de suspension
      try {
        const suspendEmailHtml = loadEmailTemplate('suspension-abonnement', {
          firstName: firstName || 'Bonjour',
          productName: productName,
          reactivateLink: reactivateLink || updatePaymentLink || 'https://billing.stripe.com/p/login/4gM3coe0tgPp3Qcd608k800',
        });
        const suspendEmailText =
          `Votre abonnement ${productName} a été suspendu après plusieurs tentatives de paiement échouées.`;

        await sendMailjetEmail(
            emailLower,
            `Votre abonnement Fluance a été suspendu`,
            suspendEmailHtml,
            suspendEmailText,
            apiKey,
            apiSecret,
            'support@actu.fluance.io',
            'Cédric de Fluance',
        );
      } catch (suspendEmailError) {
        console.error(`❌ Error sending suspension email:`, suspendEmailError.message);
      }

      // Suspendre l'abonnement dans Stripe
      if (subscriptionId && process.env.STRIPE_SECRET_KEY && typeof require !== 'undefined') {
        try {
          const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
          await stripe.subscriptions.update(subscriptionId, {
            pause_collection: {
              behavior: 'mark_uncollectible',
            },
          });
          console.log(`✅ Subscription ${subscriptionId} paused in Stripe`);
        } catch (stripeError) {
          console.error(`❌ Error pausing subscription in Stripe:`, stripeError.message);
        }
      }

      // L'accès sera retiré par la fonction scheduled `processPendingSuspensions`
      // qui vérifie quotidiennement les suspensions en attente
    }

    return {
      success: true,
      attemptCount: failureData.attemptCount,
      isLastAttempt: isLastAttempt,
      willSuspend: shouldSuspend,
    };
  } catch (error) {
    console.error('Error handling payment failure:', error);
    throw error;
  }
}

/**
 * Retire un produit du tableau products d'un utilisateur dans Firestore
 * @param {Object} db - Base Firestore
 * @param {string} email - Email de l'utilisateur
 * @param {string} productName - Nom du produit à retirer ('complet' ou '21jours')
 */
async function removeProductFromUser(db, email, productName) {
  try {
    const emailLower = email.toLowerCase().trim();
    const userRef = db.collection('users').doc(emailLower);

    // Récupérer le document utilisateur
    const userDoc = await userRef.get();

    if (!userDoc.exists) {
      console.log(`User document not found for ${emailLower}`);
      return {success: false, message: 'User not found'};
    }

    const userData = userDoc.data();
    let products = userData.products || [];

    // Si products n'existe pas mais product existe (ancien format), migrer
    if (products.length === 0 && userData.product) {
      products = [{
        name: userData.product,
        startDate: userData.registrationDate || userData.createdAt,
        purchasedAt: userData.createdAt,
      }];
    }

    // Retirer le produit du tableau
    const initialLength = products.length;
    products = products.filter((p) => p.name !== productName);

    if (products.length === initialLength) {
      console.log(`Product ${productName} not found in user ${emailLower} products`);
      return {success: false, message: 'Product not found in user products'};
    }

    // Mettre à jour le document utilisateur
    await userRef.update({
      products: products,
    });

    console.log(`Product ${productName} removed from user ${emailLower}`);
    return {success: true, message: 'Product removed successfully'};
  } catch (error) {
    console.error(`Error removing product ${productName} from user ${email}:`, error);
    throw error;
  }
}

// Gérer les événements de paiement échoué (réservations de cours)
async function onBookingPaymentFailed({db, sendCartAbandonmentEmail, getServices}, event, res) {
  const {bookingService} = getServices();
  const paymentIntent = event.data.object;
  const bookingId = paymentIntent.metadata?.bookingId;

  // Uniquement pour Fluance (system: firebase)
  if (paymentIntent.metadata?.system !== 'firebase') {
    return res.status(200).json({received: true, ignored: true, reason: 'not_fluance_system'});
  }

  if (bookingId && bookingService) {
    console.log(`❌ Payment failed for booking ${bookingId}`);
    try {
      const bookingDoc = await db.collection('bookings').doc(bookingId).get();
      if (bookingDoc.exists) {
        const booking = bookingDoc.data();
        await db.collection('bookings').doc(bookingId).update({
          status: 'payment_failed',
          paymentError: paymentIntent.last_payment_error?.message || 'Payment failed',
          paymentFailedAt: new Date(),
          updatedAt: new Date(),
          // Marquer pour relance abandon de panier (sera envoyé par la fonction scheduled)
          cartAbandonmentEmailSent: false,
        });

        // Envoyer immédiatement un email d'abandon de panier pour paiement échoué
        try {
          const courseDoc = await db.collection('courses').doc(booking.courseId).get();
          const course = courseDoc.exists ? courseDoc.data() : null;

          if (process.env.MAILJET_API_KEY && process.env.MAILJET_API_SECRET) {
            await sendCartAbandonmentEmail(
                booking.email,
                booking.firstName || '',
                booking.courseName || course?.title || 'Cours Fluance',
                booking.courseDate || course?.date || '',
                booking.courseTime || course?.time || '',
                booking.amount || 0,
                booking.stripeClientSecret || null,
                booking.bookingId,
                'payment_failed',
                process.env.MAILJET_API_KEY,
                process.env.MAILJET_API_SECRET,
            );

            await db.collection('bookings').doc(bookingId).update({
              cartAbandonmentEmailSent: true,
              cartAbandonmentEmailSentAt: new Date(),
            });
          }
        } catch (emailError) {
          console.error('Error sending cart abandonment email:', emailError);
        // Ne pas bloquer le processus
        }
      }
      return res.status(200).json({received: true, bookingUpdated: true});
    } catch (error) {
      console.error('Error updating booking status:', error);
    }
  }
}

// Gérer les événements d'annulation d'abonnement
async function onSubscriptionDeleted({db, getServices}, event, res) {
  const {passService} = getServices();
  const subscription = event.data.object;
  const customerEmail = subscription.metadata?.email || subscription.customer_email;

  // Gérer l'annulation du Pass Semestriel
  if (passService) {
    const existingPass = await db.collection('userPasses')
        .where('stripeSubscriptionId', '==', subscription.id)
        .limit(1)
        .get();

    if (!existingPass.empty) {
      console.log(`⚠️ Semester Pass subscription cancelled: ${subscription.id}`);
      try {
        await existingPass.docs[0].ref.update({
          status: 'cancelled',
          cancelledAt: new Date(),
          updatedAt: new Date(),
        });
        return res.status(200).json({received: true, passCancelled: true});
      } catch (error) {
        console.error('Error cancelling pass:', error);
      }
    }
  }

  if (!customerEmail) {
    console.error('No email found in subscription cancellation event');
    return res.status(400).send('No email found');
  }

  // Vérifier si c'est pour le système Firebase (produits en ligne)
  const system = subscription.metadata?.system;
  if (system !== 'firebase') {
    console.log(`Subscription cancellation ignored - système: ${system || 'non défini'}`);
    return res.status(200).json({received: true, ignored: true});
  }

  // Vérifier le produit
  const product = subscription.metadata?.product;
  if (product !== 'complet' && product !== 'rdv-clarte') {
    console.log(
        `Subscription cancellation ignored - produit: ${product} ` +
    `(seul 'complet' ou 'rdv-clarte' peuvent être annulés)`,
    );
    return res.status(200).json({received: true, ignored: true});
  }

  try {
    if (product === 'rdv-clarte') {
    // Pour le RDV Clarté, pas d'espace membre, juste logger l'annulation
      console.log(`Abonnement RDV Clarté annulé - Email: ${customerEmail}, Subscription: ${subscription.id}`);
      // TODO: Si vous avez besoin de notifier le client ou de faire d'autres actions, ajoutez-les ici
      return res.status(200).json({
        received: true,
        product: 'rdv-clarte',
        message: 'Subscription cancelled successfully',
      });
    } else {
    // Pour 'complet', retirer le produit de l'utilisateur
      await removeProductFromUser(db, customerEmail, 'complet');
      console.log(`Subscription cancelled and product 'complet' removed for ${customerEmail}`);
      return res.status(200).json({received: true});
    }
  } catch (error) {
    console.error('Error removing product after subscription cancellation:', error);
    return res.status(500).send('Error processing cancellation');
  }
}

// Gérer les événements d'échec de paiement
async function onInvoicePaymentFailed(deps, event, res) {
  const invoice = event.data.object;
  const customerEmail = invoice.customer_email;

  if (!customerEmail) {
    console.error('No email found in payment failed event');
    return res.status(400).send('No email found');
  }

  // Récupérer les métadonnées de la subscription si disponible
  const subscriptionId = getInvoiceSubscriptionId(invoice);
  if (subscriptionId) {
    try {
    // Récupérer la subscription depuis Stripe pour avoir les métadonnées
      let subscription = null;
      if (process.env.STRIPE_SECRET_KEY && typeof require !== 'undefined') {
        try {
          const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
          subscription = await stripe.subscriptions.retrieve(subscriptionId, {
            expand: ['customer', 'items.data.price'],
          });
        } catch (stripeError) {
          console.warn('Error retrieving subscription from Stripe:', stripeError.message);
        }
      }

      // Vérifier si c'est pour le système Firebase
      const system = subscription?.metadata?.system;
      if (system !== 'firebase') {
        console.log(`Payment failure ignored - système: ${system || 'non défini'}`);
        return res.status(200).json({received: true, ignored: true});
      }

      // Gérer l'échec de paiement avec relances progressives
      console.log(`Payment failed for ${customerEmail}, subscription: ${subscriptionId}`);
      await handlePaymentFailure(
          deps,
          invoice,
          subscription,
          customerEmail,
          process.env.MAILJET_API_KEY,
          process.env.MAILJET_API_SECRET,
      );

      return res.status(200).json({received: true});
    } catch (error) {
      console.error('Error processing payment failed event:', error);
      return res.status(200).json({received: true});
    }
  }

  // Pour les paiements sans subscription (one-time), juste logger
  console.log(`Payment failed for ${customerEmail}, no subscription (one-time payment)`);
  return res.status(200).json({received: true});
}

// Gérer les événements de remboursement
// Note: Stripe n'a pas d'événement payment_intent.refunded
// Les remboursements déclenchent charge.refunded (pour les charges directes)
// ou peuvent être liés à un Payment Intent via la charge associée
async function onChargeRefunded({db}, event, res) {
  const charge = event.data.object;
  let customerEmail;
  let product;
  let system;

  // Récupérer l'email depuis les métadonnées de la charge ou du customer
  customerEmail = charge.metadata?.email || charge.billing_details?.email;
  product = charge.metadata?.product;
  system = charge.metadata?.system;

  // Si l'email n'est pas dans les métadonnées, essayer de récupérer depuis le customer
  if (!customerEmail && charge.customer) {
    try {
      if (process.env.STRIPE_SECRET_KEY && typeof require !== 'undefined') {
        const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
        const customer = await stripe.customers.retrieve(charge.customer);
        customerEmail = customer.email || customer.metadata?.email;
        // Si le produit n'est pas dans les métadonnées de la charge, vérifier le customer
        if (!product) {
          product = customer.metadata?.product;
        }
        if (!system) {
          system = customer.metadata?.system;
        }
      }
    } catch (stripeError) {
      console.warn('Error retrieving customer from Stripe:', stripeError.message);
    }
  }

  // Si l'email n'est toujours pas trouvé, essayer de récupérer depuis le Payment Intent associé
  if (!customerEmail && charge.payment_intent) {
    try {
      if (process.env.STRIPE_SECRET_KEY && typeof require !== 'undefined') {
        const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
        const paymentIntent = await stripe.paymentIntents.retrieve(charge.payment_intent);
        customerEmail = paymentIntent.metadata?.email || customerEmail;
        if (!product) {
          product = paymentIntent.metadata?.product;
        }
        if (!system) {
          system = paymentIntent.metadata?.system;
        }
      }
    } catch (stripeError) {
      console.warn('Error retrieving payment intent from Stripe:', stripeError.message);
    }
  }

  if (!customerEmail) {
    console.error('No email found in refund event');
    return res.status(200).json({received: true, ignored: true});
  }

  // Vérifier si c'est pour le système Firebase
  if (system !== 'firebase') {
    console.log(`Refund ignored - système: ${system || 'non défini'}`);
    return res.status(200).json({received: true, ignored: true});
  }

  // Vérifier le produit (seuls 21jours et sos-dos-cervicales peuvent être remboursés,
  // pas "complet" qui est un abonnement)
  if (!product || (product !== '21jours' && product !== 'sos-dos-cervicales')) {
    console.log(
        `Refund ignored - produit: ${product} ` +
    `(seuls '21jours' et 'sos-dos-cervicales' peuvent être remboursés)`,
    );
    return res.status(200).json({received: true, ignored: true});
  }

  try {
  // Retirer le produit de l'utilisateur
    await removeProductFromUser(db, customerEmail, product);
    console.log(`Refund processed and product '${product}' removed for ${customerEmail}`);
    return res.status(200).json({received: true});
  } catch (error) {
    console.error('Error removing product after refund:', error);
    return res.status(500).send('Error processing refund');
  }
}

/** Retire l'accès des abonnements impayés dont le délai de grâce est écoulé. */
async function processPendingSuspensions({db, sendMailjetEmail}) {
  console.log('🔍 Starting scheduled job for pending subscription suspensions');
  const now = Timestamp.now();
  const mailjetApiKey = process.env.MAILJET_API_KEY;
  const mailjetApiSecret = process.env.MAILJET_API_SECRET;

  if (!mailjetApiKey || !mailjetApiSecret) {
    console.error('❌ Mailjet credentials not configured');
    return;
  }

  try {
  // Récupérer tous les échecs de paiement en attente de suspension
    const pendingSuspensions = await db.collection('paymentFailures')
        .where('status', '==', 'pending_suspension')
        .where('suspendAt', '<=', now)
        .get();

    console.log(`📊 Found ${pendingSuspensions.size} subscriptions to suspend`);

    for (const doc of pendingSuspensions.docs) {
      const failureData = doc.data();
      const email = failureData.email;
      const product = failureData.product;
      const subscriptionId = failureData.subscriptionId;

      try {
      // Retirer l'accès au produit
        await removeProductFromUser(db, email, product);
        console.log(`✅ Access removed for ${email} (product: ${product})`);

        // Mettre à jour le statut
        await doc.ref.update({
          status: 'suspended',
          suspendedAt: FieldValue.serverTimestamp(),
        });

        // Récupérer le prénom pour l'email
        let firstName = '';
        try {
          const userQuery = await db.collection('users')
              .where('email', '==', email)
              .limit(1)
              .get();
          if (!userQuery.empty) {
            const userData = userQuery.docs[0].data();
            firstName = userData.name?.split(' ')[0] || '';
          }
        } catch (error) {
          console.warn('Error fetching user data:', error.message);
        }

        // Générer le lien de réactivation
        let reactivateLink = 'https://fluance.io/mon-compte';
        if (subscriptionId && process.env.STRIPE_SECRET_KEY && typeof require !== 'undefined') {
          try {
            const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
            const subscription = await stripe.subscriptions.retrieve(subscriptionId);
            if (subscription.customer) {
              const customerPortal = await stripe.billingPortal.sessions.create({
                customer: subscription.customer,
                return_url: 'https://fluance.io/mon-compte',
              });
              reactivateLink = customerPortal.url;
            }
          } catch (stripeError) {
            console.warn('Error creating reactivation link:', stripeError.message);
          }
        }

        // Envoyer l'email de suspension
        const productName = product === 'complet' ? 'Approche Fluance complète' : product;
        const suspendEmailHtml = loadEmailTemplate('suspension-abonnement', {
          firstName: firstName || 'Bonjour',
          productName: productName,
          reactivateLink: reactivateLink,
        });
        const suspendEmailText =
        `Votre abonnement ${productName} a été suspendu après plusieurs tentatives de paiement échouées.`;

        await sendMailjetEmail(
            email,
            `Votre abonnement Fluance a été suspendu`,
            suspendEmailHtml,
            suspendEmailText,
            mailjetApiKey,
            mailjetApiSecret,
            'fluance@actu.fluance.io',
            'Cédric de Fluance',
        );

        console.log(`✅ Suspension email sent to ${email}`);
      } catch (error) {
        console.error(`❌ Error processing suspension for ${email}:`, error.message);
      }
    }

    console.log(`✅ Processed ${pendingSuspensions.size} pending suspensions`);
  } catch (error) {
    console.error('❌ Error in processPendingSuspensions:', error);
    throw error;
  }
}

/**
 * @param {Object} deps
 * @param {Object} deps.db base Firestore
 * @param {string} deps.adminEmail adresse du support (liens « demander un lien PayPal »)
 * @param {Function} deps.sendMailjetEmail
 * @param {Function} deps.sendCartAbandonmentEmail
 * @param {Function} deps.getServices services de réservation, chargés plus tard par index.js
 * @returns {{webhookHandlers: Object<string, Function>, processPendingSuspensions: Function}}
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
    processPendingSuspensions: () => processPendingSuspensions(deps),
  };
}

module.exports = {createPaymentFailures};
