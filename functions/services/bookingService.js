/**
 * Booking Service - Système de réservation de cours
 *
 * Ce service gère :
 * - Synchronisation Google Calendar -> Firestore
 * - Vérification des places disponibles
 * - Réservation transactionnelle
 * - Gestion des paiements (Stripe, espèces, SEPA)
 * - Liste d'attente
 * - Notifications email
 */

const {googleService} = require('./googleService');
const {ensureStripePrice} = require('./stripePrices');
const {getInvoiceClientSecret} = require('./stripeCompat');
const crypto = require('crypto');

/**
 * Configuration des prix (en centimes CHF)
 */
const PRICING = {
  SINGLE: {
    id: 'single',
    name: 'À la carte',
    amount: 2500, // 25 CHF
    description: 'Séance unique',
  },
  FLOW_PASS: {
    id: 'flow_pass',
    name: 'Flow Pass',
    amount: 21000, // 210 CHF
    sessions: 10, // 10 séances
    validityDays: 365,
    description: '10 séances (valable 12 mois)',
  },
  SEMESTER_PASS: {
    id: 'semester_pass',
    name: 'Pass Semestriel',
    amount: 34000, // 340 CHF
    recurring: true,
    intervalMonths: 6,
    description: 'Accès illimité pendant 6 mois (renouvellement automatique)',
  },
  TRIAL: {
    id: 'trial',
    name: 'Cours d\'essai',
    amount: 0,
    description: 'Première séance offerte',
  },
};

/**
 * Types de paiement supportés
 */
const PAYMENT_METHODS = {
  CARD: 'card', // Carte bancaire via Stripe
  TWINT: 'twint', // TWINT via Stripe
  SEPA: 'sepa_debit', // Prélèvement SEPA via Stripe
  CASH: 'cash', // Espèces (paiement sur place)
};

/**
 * Statuts de réservation
 */
const BOOKING_STATUS = {
  PENDING: 'pending', // En attente de paiement
  CONFIRMED: 'confirmed', // Confirmé et payé
  PENDING_CASH: 'pending_cash', // Confirmé, paiement espèces attendu
  CANCELLED: 'cancelled', // Annulé
  WAITING: 'waiting', // En liste d'attente
  COMPLETED: 'completed', // Cours terminé
};

/**
 * Vérifie la disponibilité d'un cours et retourne les infos
 * @param {Object} db - Instance Firestore
 * @param {string} courseId - ID du cours
 * @returns {Promise<Object>} - Status du cours
 */
async function getCourseAvailability(db, courseId) {
  const courseDoc = await db.collection('courses').doc(courseId).get();

  if (!courseDoc.exists) {
    return {
      available: false,
      error: 'COURSE_NOT_FOUND',
      message: 'Ce cours n\'existe pas',
    };
  }

  const course = courseDoc.data();

  // Un cours annulé (ex. nombre minimum de participants non atteint) ne peut
  // plus accueillir d'inscription, même via un lien direct ou un cache périmé.
  const isCancelled = course.status === 'cancelled';

  // Compter les réservations confirmées
  const confirmedBookings = await db.collection('bookings')
      .where('courseId', '==', courseId)
      .where('status', 'in', [BOOKING_STATUS.CONFIRMED, BOOKING_STATUS.PENDING_CASH])
      .get();

  const participantCount = confirmedBookings.size;
  const spotsRemaining = course.maxCapacity - participantCount;

  // Vérifier si le cours est passé
  const now = new Date();
  const courseDate = course.startTime?.toDate ? course.startTime.toDate() : new Date(course.startTime);
  const isPast = courseDate < now;

  if (isCancelled) {
    return {
      available: false,
      error: 'COURSE_CANCELLED',
      message: 'Ce cours a été annulé',
      isCancelled: true,
      cancelledReason: course.cancelledReason || null,
      courseId: courseId,
      title: course.title,
      date: course.date,
      time: course.time,
      location: course.location,
      maxCapacity: course.maxCapacity,
      minParticipants: course.minParticipants || 1,
      participantCount: participantCount,
      spotsRemaining: 0,
      isFull: true,
      isPast: isPast,
      price: course.price || PRICING.SINGLE.amount / 100,
    };
  }

  return {
    available: !isPast && spotsRemaining > 0,
    isCancelled: false,
    courseId: courseId,
    title: course.title,
    date: course.date,
    time: course.time,
    location: course.location,
    maxCapacity: course.maxCapacity,
    minParticipants: course.minParticipants || 1,
    participantCount: participantCount,
    spotsRemaining: spotsRemaining,
    isFull: spotsRemaining <= 0,
    isPast: isPast,
    price: course.price || PRICING.SINGLE.amount / 100,
  };
}

/**
 * Configuration des codes partenaires
 * Format: { code: { discountPercent: number, description: string, validFor: string[] } }
 */
const PARTNER_CODES = {
  'DUPLEX10': {
    discountPercent: 10,
    description: 'Remise Duplex 10%',
    validFor: ['semester_pass'], // Valide uniquement pour Pass Semestriel
  },
  'RETRAITE50': {
    discountPercent: 50,
    description: 'Remise Retraite 50%',
    validFor: ['flow_pass', 'semester_pass'], // Valide pour Flow Pass et Pass Semestriel
  },
  // Ajoutez d'autres codes ici si nécessaire
};

/**
 * Calcule le montant avec remise si un code partenaire est fourni
 * @param {number} originalAmount - Montant original en centimes
 * @param {string} pricingOption - Option tarifaire
 * @param {string} partnerCode - Code partenaire (optionnel)
 * @returns {Object} - { finalAmount, discountAmount, discountPercent, appliedCode }
 */
function calculatePriceWithDiscount(originalAmount, pricingOption, partnerCode = null) {
  if (!partnerCode || !partnerCode.trim()) {
    return {
      finalAmount: originalAmount,
      discountAmount: 0,
      discountPercent: 0,
      appliedCode: null,
    };
  }

  const normalizedCode = partnerCode.toUpperCase().trim();
  const codeConfig = PARTNER_CODES[normalizedCode];

  if (!codeConfig) {
    return {
      finalAmount: originalAmount,
      discountAmount: 0,
      discountPercent: 0,
      appliedCode: null,
    };
  }

  // Vérifier si le code est valide pour cette option tarifaire
  if (codeConfig.validFor && !codeConfig.validFor.includes(pricingOption)) {
    return {
      finalAmount: originalAmount,
      discountAmount: 0,
      discountPercent: 0,
      appliedCode: null,
    };
  }

  const discountPercent = codeConfig.discountPercent;
  const discountAmount = Math.round((originalAmount * discountPercent) / 100);
  const finalAmount = originalAmount - discountAmount;

  return {
    finalAmount,
    discountAmount,
    discountPercent,
    appliedCode: normalizedCode,
  };
}

/** Statuts de réservation dont le paiement peut être repris (en attente ou paiement échoué). */
const RESUMABLE_BOOKING_STATUSES = [BOOKING_STATUS.PENDING, 'payment_failed'];

/** Âge (heures) au-delà duquel une réservation jamais payée expire (après les relances 1 h / 20 h). */
const PENDING_EXPIRY_HOURS = 48;

/**
 * Une réservation `pending` (paiement jamais finalisé) est périmée au-delà de PENDING_EXPIRY_HOURS.
 * @param {Object} booking
 * @param {Date} [now]
 * @param {number} [maxHours]
 * @returns {boolean}
 */
function isStalePendingBooking(booking, now = new Date(), maxHours = PENDING_EXPIRY_HOURS) {
  if (!booking || booking.status !== BOOKING_STATUS.PENDING || !booking.createdAt) return false;
  const createdAt = booking.createdAt.toDate ? booking.createdAt.toDate() : new Date(booking.createdAt);
  if (Number.isNaN(createdAt.getTime())) return false;
  return (now - createdAt) / (1000 * 60 * 60) > maxHours;
}

/** États d'un PaymentIntent où le client peut encore payer. */
const RESUMABLE_PAYMENT_STATUSES = ['requires_payment_method', 'requires_confirmation', 'requires_action'];

/**
 * Réservation « en attente de paiement » déjà créée pour ce cours (paiement
 * abandonné, retour arrière du navigateur) : si le paiement peut encore être
 * finalisé et que l'option tarifaire est la même, on le reprend au lieu de
 * répondre « déjà réservé ».
 *
 * @param {Object} existing  réservation existante (données Firestore)
 * @param {Object} stripe    client Stripe (peut être null)
 * @param {string} pricingOption option tarifaire de la nouvelle demande
 * @returns {Promise<Object|null>} résultat à renvoyer au client, ou null
 */
async function findResumablePayment(existing, stripe, pricingOption) {
  if (!existing || !RESUMABLE_BOOKING_STATUSES.includes(existing.status) || !stripe) return null;
  if (!existing.stripeClientSecret || !existing.stripePaymentIntentId) return null;
  if (existing.pricingOption !== pricingOption) return null;
  try {
    const paymentIntent = await stripe.paymentIntents.retrieve(existing.stripePaymentIntentId);
    if (!paymentIntent || !RESUMABLE_PAYMENT_STATUSES.includes(paymentIntent.status)) return null;
  } catch (error) {
    console.warn('Cannot resume pending payment:', error.message);
    return null;
  }
  return {
    success: true,
    status: 'pending_payment',
    bookingId: existing.bookingId,
    requiresPayment: true,
    resumed: true,
    clientSecret: existing.stripeClientSecret,
    stripeClientSecret: existing.stripeClientSecret,
    stripeCustomerId: existing.stripeCustomerId,
    stripeSubscriptionId: existing.stripeSubscriptionId,
    message: 'Reprenez le paiement pour confirmer la réservation.',
  };
}

/**
 * Données nécessaires pour rouvrir le paiement d'une réservation (lien « Finaliser ma réservation »).
 * L'identifiant de réservation (aléatoire, 20 caractères) fait office de jeton ; la réponse ne contient
 * que de quoi payer (pas d'email ni de coordonnées).
 *
 * @param {Object} db
 * @param {Object} stripe
 * @param {string} bookingId
 * @returns {Promise<Object|null>} null si la réservation n'existe pas ou n'est pas reprenable
 */
async function getResumablePaymentByBookingId(db, stripe, bookingId) {
  if (!bookingId || typeof bookingId !== 'string' || !/^[A-Za-z0-9]{10,40}$/.test(bookingId)) return null;
  const doc = await db.collection('bookings').doc(bookingId).get();
  if (!doc.exists) return null;
  const booking = {...doc.data(), bookingId: doc.id};
  const resumed = await findResumablePayment(booking, stripe, booking.pricingOption);
  if (!resumed) return null;
  return {
    bookingId: doc.id,
    clientSecret: resumed.clientSecret,
    courseId: booking.courseId || null,
    courseName: booking.courseName || 'Cours Fluance',
    courseDate: booking.courseDate || '',
    courseTime: booking.courseTime || '',
    amount: booking.amount || 0,
    locale: booking.locale === 'en' ? 'en' : 'fr',
  };
}

/**
 * Traite une réservation de manière transactionnelle
 * @param {Object} db - Instance Firestore
 * @param {Object} stripe - Instance Stripe
 * @param {string} courseId - ID du cours
 * @param {Object} userData - Données utilisateur
 * @param {string} paymentMethod - Méthode de paiement
 * @param {string} pricingOption - Option tarifaire choisie
 * @param {string} partnerCode - Code partenaire (optionnel)
 * @returns {Promise<Object>} - Résultat de la réservation
 */
async function processBooking(db, stripe, courseId, userData, paymentMethod, pricingOption = 'single', partnerCode = null, _origin = 'https://fluance.io') {
  console.log(`🚀 processBooking started for course ${courseId}, email ${userData.email}`);
  const bookingId = db.collection('bookings').doc().id;

  try {
    const result = await db.runTransaction(async (transaction) => {
      console.log('--- Start Transaction ---');
      // 1. Vérifier la disponibilité
      const courseRef = db.collection('courses').doc(courseId);
      const courseDoc = await transaction.get(courseRef);

      if (!courseDoc.exists) {
        console.warn(`❌ Course ${courseId} not found`);
        throw new Error('COURSE_NOT_FOUND');
      }

      const course = courseDoc.data();
      console.log(`📖 Course found: ${course.title}`);

      // 1bis. Refuser toute inscription sur un cours annulé (nombre minimum
      // de participants non atteint, ou annulation manuelle). Écriture
      // atomique dans la transaction : aucune place ne peut être vendue sur
      // un cours qui vient d'être annulé.
      if (course.status === 'cancelled') {
        console.warn(`❌ Course ${courseId} is cancelled (${course.cancelledReason || 'unknown'})`);
        throw new Error('COURSE_CANCELLED');
      }

      // 2. Vérifier si l'utilisateur a déjà réservé ce cours (AVANT de compter les places)
      // Cette vérification doit être faite en premier pour éviter les doublons
      const existingBookingQuery = db.collection('bookings')
          .where('courseId', '==', courseId)
          .where('email', '==', userData.email.toLowerCase())
          .where('status', 'in', [
            BOOKING_STATUS.CONFIRMED,
            BOOKING_STATUS.PENDING_CASH,
            BOOKING_STATUS.PENDING,
          ])
          .limit(1);

      // Utiliser transaction.get() pour rendre la vérification atomique
      // Note: transaction.get() ne supporte pas les requêtes avec where(),
      // mais on peut lire les documents retournés dans la transaction
      const existingBookingSnapshot = await existingBookingQuery.get();

      if (!existingBookingSnapshot.empty) {
        const existingDoc = existingBookingSnapshot.docs[0];
        const resumed = await findResumablePayment(
            {...existingDoc.data(), bookingId: existingDoc.data().bookingId || existingDoc.id},
            stripe,
            pricingOption,
        );
        if (resumed) {
          console.log(`↩️ Resuming pending payment for booking ${resumed.bookingId}`);
          return resumed;
        }
        throw new Error('ALREADY_BOOKED');
      }

      // 3. Compter les réservations existantes (après vérification doublon)
      const bookingsSnapshot = await db.collection('bookings')
          .where('courseId', '==', courseId)
          .where('status', 'in', [BOOKING_STATUS.CONFIRMED, BOOKING_STATUS.PENDING_CASH])
          .get();

      const participantCount = bookingsSnapshot.size;
      const spotsRemaining = course.maxCapacity - participantCount;

      // 4. Déterminer le prix et appliquer la remise si code partenaire
      const pricing = PRICING[pricingOption.toUpperCase()] || PRICING.SINGLE;
      const originalAmount = pricing.amount;
      const priceCalculation = calculatePriceWithDiscount(originalAmount, pricingOption, partnerCode);
      const amount = priceCalculation.finalAmount;

      // 5. Si plein, ajouter à la liste d'attente
      if (spotsRemaining <= 0) {
        const waitlistData = {
          bookingId: bookingId,
          courseId: courseId,
          email: userData.email.toLowerCase(),
          firstName: userData.firstName || '',
          lastName: userData.lastName || '',
          phone: userData.phone || '',
          // Langue de la page : emails (annulation du cours) dans la bonne langue
          locale: userData.locale === 'en' ? 'en' : 'fr',
          status: BOOKING_STATUS.WAITING,
          position: participantCount - course.maxCapacity + 1,
          createdAt: new Date(),
          notifiedAt: null,
        };

        const waitlistRef = db.collection('waitlist').doc(bookingId);
        transaction.set(waitlistRef, waitlistData);

        return {
          success: true,
          status: 'waitlisted',
          bookingId: bookingId,
          position: waitlistData.position,
          message: 'Vous avez été ajouté à la liste d\'attente',
        };
      }

      // 6. Créer la réservation
      const bookingData = {
        bookingId: bookingId,
        courseId: courseId,
        courseName: course.title,
        courseDate: course.date,
        courseTime: course.time,
        courseLocation: course.location,
        email: userData.email.toLowerCase(),
        firstName: userData.firstName || '',
        lastName: userData.lastName || '',
        phone: userData.phone || '',
        // Langue de la page de réservation : sert aux emails (annulation,
        // rappels) pour écrire dans la bonne langue.
        locale: userData.locale === 'en' ? 'en' : 'fr',
        paymentMethod: paymentMethod,
        pricingOption: pricingOption,
        amount: amount,
        originalAmount: originalAmount, // Montant avant remise
        currency: 'CHF',
        status: BOOKING_STATUS.PENDING,
        createdAt: new Date(),
        updatedAt: new Date(),
        stripePaymentIntentId: null,
        stripeClientSecret: null,
        paidAt: null,
        notes: '',
        // Informations de remise si code partenaire appliqué
        partnerCode: priceCalculation.appliedCode || null,
        discountAmount: priceCalculation.discountAmount || 0,
        discountPercent: priceCalculation.discountPercent || 0,
      };

      // 7. Gérer selon le mode de paiement
      if (paymentMethod === PAYMENT_METHODS.CASH) {
        // Paiement espèces : confirmer immédiatement avec flag
        bookingData.status = BOOKING_STATUS.PENDING_CASH;
        bookingData.notes = 'Paiement en espèces à régler sur place';

        const bookingRef = db.collection('bookings').doc(bookingId);
        transaction.set(bookingRef, bookingData);

        // Mettre à jour le compteur de participants
        transaction.update(courseRef, {
          participantCount: participantCount + 1,
        });

        return {
          success: true,
          status: 'confirmed_pending_cash',
          bookingId: bookingId,
          message: 'Réservation confirmée. Paiement à régler sur place.',
          requiresPayment: false,
        };
      }

      // 8. Pour les paiements en ligne — tout passe par Stripe
      if (amount > 0 && stripe) {
        // STRIPE LOGIC (Passerelle de paiement unique)
        // 8a. Pass Semestriel : Créer une Subscription Stripe (abonnement récurrent)
        if (pricingOption === 'semester_pass') {
          // Créer ou récupérer le customer Stripe
          let customer;
          const customers = await stripe.customers.list({
            email: userData.email.toLowerCase(),
            limit: 1,
          });

          if (customers.data.length > 0) {
            customer = customers.data[0];
          } else {
            customer = await stripe.customers.create({
              email: userData.email.toLowerCase(),
              name: `${userData.firstName} ${userData.lastName}`,
              phone: userData.phone || undefined,
              metadata: {
                bookingId: bookingId,
              },
            });
          }

          // Récupérer le Price ID du Pass Semestriel
          // (auto-provisioning : créé automatiquement dans Stripe si nécessaire,
          //  ou réutilise le secret STRIPE_PRICE_ID_SEMESTER_PASS s'il est configuré)
          const semesterPassPriceId = await ensureStripePrice(stripe, db, 'semester_pass', null);

          // Déterminer les méthodes de paiement acceptées
          // Pour les abonnements : Carte uniquement (TWINT ne supporte pas les abonnements récurrents)
          // SEPA optionnel si activé (nécessite un Price en EUR)
          const paymentMethodTypes = ['card'];
          // Note: Pour activer SEPA, décommenter la ligne suivante et créer un Price en EUR
          // if (paymentMethod === PAYMENT_METHODS.SEPA) {
          //   paymentMethodTypes.push('sepa_debit');
          // }

          // Gérer le coupon Stripe si un code partenaire est appliqué
          let couponId = null;
          if (partnerCode && priceCalculation.discountPercent > 0) {
            // Créer ou récupérer un coupon Stripe avec la remise
            const couponName = `PARTNER_${partnerCode}_${priceCalculation.discountPercent}`;
            try {
              // Essayer de récupérer un coupon existant
              const existingCoupons = await stripe.coupons.list({
                limit: 100,
              });
              const existingCoupon = existingCoupons.data.find((c) => c.id === couponName);

              if (existingCoupon) {
                couponId = existingCoupon.id;
              } else {
                // Créer un nouveau coupon
                const coupon = await stripe.coupons.create({
                  id: couponName,
                  percent_off: priceCalculation.discountPercent,
                  duration: 'once', // Remise uniquement sur le premier paiement
                  name: `Partner Code ${partnerCode} - ${priceCalculation.discountPercent}%`,
                });
                couponId = coupon.id;
              }
            } catch (error) {
              console.error('Error creating/retrieving Stripe coupon:', error);
              // Continuer sans coupon si erreur (le montant sera quand même enregistré avec la remise dans Firestore)
            }
          }

          // Créer la Subscription Stripe
          const subscriptionData = {
            customer: customer.id,
            items: [{
              price: semesterPassPriceId,
            }],
            payment_behavior: 'default_incomplete',
            payment_settings: {
              payment_method_types: paymentMethodTypes,
            },
            expand: ['latest_invoice.confirmation_secret'],
            metadata: {
              bookingId: bookingId,
              courseId: courseId,
              email: userData.email,
              type: 'semester_pass',
              partnerCode: partnerCode || '',
            },
          };

          // Ajouter le coupon si disponible
          if (couponId) {
            // `coupon` n'existe plus sur Subscriptions : utiliser `discounts`.
            subscriptionData.discounts = [{coupon: couponId}];
          }

          const subscription = await stripe.subscriptions.create(subscriptionData);

          // Stocker les informations de la subscription
          bookingData.stripeSubscriptionId = subscription.id;
          bookingData.stripeCustomerId = customer.id;
          const invoicePayment = getInvoiceClientSecret(subscription.latest_invoice);
          bookingData.stripeClientSecret = invoicePayment.clientSecret;
          bookingData.stripePaymentIntentId = invoicePayment.paymentIntentId;
          bookingData.isSubscription = true;
        } else {
          // 8b. Autres options (single, flow_pass) : Créer un PaymentIntent (paiement unique)
          const paymentIntentData = {
            amount: amount,
            currency: 'chf',
            // `payment_method_types` n'existe plus sur PaymentIntent (API 2026) : les moyens
            // de paiement (carte, TWINT…) sont gérés dans le Dashboard Stripe.
            automatic_payment_methods: {enabled: true},
            metadata: {
              // Marqueur utilisé par webhookStripe pour filtrer les événements
              // provenant de Fluance (réservations, achats de pass).
              system: 'firebase',
              bookingId: bookingId,
              courseId: courseId,
              email: userData.email,
              type: 'course_booking',
              // Ajouter passType si c'est un achat de Flow Pass avec cours
              ...(pricingOption === 'flow_pass' ? {passType: 'flow_pass'} : {}),
              // Ajouter les infos utilisateur pour la création du pass
              ...(pricingOption === 'flow_pass' ? {
                firstName: userData.firstName || '',
                lastName: userData.lastName || '',
                phone: userData.phone || '',
              } : {}),
            },
          };

          // SEPA : le moyen de paiement n'est plus forcé côté serveur (`payment_method_types` retiré
          // de l'API) ; il est proposé par le Payment Element s'il est activé dans le Dashboard.

          const paymentIntent = await stripe.paymentIntents.create(paymentIntentData);

          bookingData.stripePaymentIntentId = paymentIntent.id;
          bookingData.stripeClientSecret = paymentIntent.client_secret;
          bookingData.isSubscription = false;
        }

        // Finaliser la réservation Stripe (set document et retour)
        const bookingRef = db.collection('bookings').doc(bookingId);
        transaction.set(bookingRef, bookingData);

        // Mettre à jour le compteur de participants
        transaction.update(courseRef, {
          participantCount: participantCount + 1,
        });

        return {
          success: true,
          status: 'pending_payment',
          bookingId: bookingId,
          requiresPayment: true,
          clientSecret: bookingData.stripeClientSecret, // FIX: clientSecret for booking.js
          stripeClientSecret: bookingData.stripeClientSecret, // Keep for compatibility
          stripeCustomerId: bookingData.stripeCustomerId,
          stripeSubscriptionId: bookingData.stripeSubscriptionId,
          message: 'Procéder au paiement pour confirmer la réservation.',
        };
      } else if (amount === 0) {
        // Cours gratuit (essai)
        bookingData.status = BOOKING_STATUS.CONFIRMED;
        bookingData.paidAt = new Date();
        bookingData.paymentMethod = 'Cours d\'essai gratuit'; // Mettre à jour le mode de paiement pour cohérence
        bookingData.paymentGateway = 'none';

        const bookingRef = db.collection('bookings').doc(bookingId);
        transaction.set(bookingRef, bookingData);

        return {
          success: true,
          status: 'confirmed',
          bookingId: bookingId,
          message: 'Réservation confirmée pour votre cours d\'essai gratuit !',
          requiresPayment: false,
        };
      }
    });

    return result;
  } catch (error) {
    console.error('Error processing booking:', error);

    const errorMessages = {
      'COURSE_NOT_FOUND': 'Ce cours n\'existe pas ou n\'est plus disponible.',
      'COURSE_CANCELLED': 'Ce cours a été annulé. Choisissez un autre créneau.',
      'ALREADY_BOOKED': 'Vous avez déjà une réservation pour ce cours.',
    };

    return {
      success: false,
      error: error.message,
      message: errorMessages[error.message] || 'Une erreur est survenue lors de la réservation.',
    };
  }
}

/**
 * Confirme une réservation après paiement réussi
 * @param {Object} db - Instance Firestore
 * @param {string} bookingId - ID de la réservation
 * @param {string} paymentIntentId - ID du PaymentIntent Stripe
 * @returns {Promise<Object>}
 */
async function confirmBookingPayment(db, bookingId, paymentIntentId) {
  try {
    const bookingRef = db.collection('bookings').doc(bookingId);

    let booking;
    const result = await db.runTransaction(async (transaction) => {
      const bookingDoc = await transaction.get(bookingRef);
      if (!bookingDoc.exists) {
        return {success: false, error: 'BOOKING_NOT_FOUND'};
      }

      booking = bookingDoc.data();

      // Vérifier que le PaymentIntent ou Mollie Payment ID correspond
      if (booking.stripePaymentIntentId !== paymentIntentId && booking.molliePaymentId !== paymentIntentId) {
        return {success: false, error: 'PAYMENT_MISMATCH'};
      }

      // Idempotence: si déjà confirmé, ne pas re-compter
      if (booking.status === BOOKING_STATUS.CONFIRMED) {
        return {success: true, alreadyConfirmed: true};
      }

      // Le cours a pu être annulé entre la création de la réservation et le
      // paiement (ex. nombre minimum de participants non atteint 2 h avant).
      // Dans ce cas on ne confirme PAS la réservation : elle est annulée et
      // marquée « remboursement à traiter » (aucun remboursement automatique,
      // cf. GESTION_MINIMUM_PARTICIPANTS.md).
      const courseRef = db.collection('courses').doc(booking.courseId);
      const courseDoc = await transaction.get(courseRef);
      if (courseDoc.exists && courseDoc.data().status === 'cancelled') {
        console.warn(`⚠️ Payment received for cancelled course ${booking.courseId} (booking ${bookingId})`);
        transaction.update(bookingRef, {
          status: BOOKING_STATUS.CANCELLED,
          cancelledAt: new Date(),
          cancelledReason: 'course_cancelled',
          cancelledByOrganizer: true,
          refundRequired: true,
          refundAmount: booking.amount || 0,
          refundReason: 'payment_on_cancelled_course',
          updatedAt: new Date(),
        });
        return {success: false, error: 'COURSE_CANCELLED'};
      }

      // Mettre à jour la réservation
      transaction.update(bookingRef, {
        status: BOOKING_STATUS.CONFIRMED,
        paidAt: new Date(),
        updatedAt: new Date(),
      });

      // Mettre à jour le compteur du cours
      if (courseDoc.exists) {
        const course = courseDoc.data();
        transaction.update(courseRef, {
          participantCount: (course.participantCount || 0) + 1,
        });
      }

      return {success: true};
    });

    if (!result.success) {
      return result;
    }
    if (result.alreadyConfirmed) {
      return result;
    }
    // Ajouter au Google Sheet
    try {
      const sheetId = process.env.GOOGLE_SHEET_ID;
      if (sheetId) {
        await googleService.appendUserToSheet(
            sheetId,
            booking.courseId,
            {
              firstName: booking.firstName,
              lastName: booking.lastName,
              email: booking.email,
              phone: booking.phone,
              ipAddress: booking.ipAddress || '',
            },
            {
              courseName: booking.courseName,
              courseDate: booking.courseDate,
              courseTime: booking.courseTime,
              location: booking.courseLocation || '',
              paymentMethod: booking.paymentMethod,
              paymentStatus: 'Payé',
              amount: booking.amount / 100 + ' CHF',
              status: 'Confirmé',
              bookingId: bookingId,
              paidAt: booking.paidAt || new Date(),
              source: 'web',
              isCancelled: false,
              isWaitlisted: false,
            },
        );
      }
    } catch (sheetError) {
      console.error('Error updating sheet:', sheetError);
      // Ne pas bloquer le processus
    }

    // Envoyer l'email de confirmation transactionnel
    try {
      await queueBookingConfirmationEmail(db, booking);
    } catch (emailError) {
      console.error('Error sending confirmation email:', emailError);
    }

    // Envoyer notification admin (si fonction disponible)
    try {
      // Appeler la fonction de notification admin depuis index.js
      // Note: Cette fonction sera appelée depuis bookCourse dans index.js pour avoir accès aux secrets
      // On stocke juste un flag ici pour que index.js puisse envoyer la notification
      await bookingRef.update({
        adminNotificationSent: false, // Sera mis à true après envoi
      });
    } catch (notifError) {
      console.error('Error preparing admin notification:', notifError);
      // Ne pas bloquer le processus
    }

    return {
      success: true,
      bookingId: bookingId,
      status: BOOKING_STATUS.CONFIRMED,
    };
  } catch (error) {
    console.error('Error confirming booking:', error);
    return {success: false, error: error.message};
  }
}

/**
 * Annule une réservation
 * @param {Object} db - Instance Firestore
 * @param {Object} stripe - Instance Stripe (optionnel)
 * @param {string} bookingId - ID de la réservation
 * @param {string} reason - Raison de l'annulation
 * @returns {Promise<Object>}
 */
async function cancelBooking(db, stripe, bookingId, reason = '') {
  try {
    const bookingRef = db.collection('bookings').doc(bookingId);
    const bookingDoc = await bookingRef.get();

    if (!bookingDoc.exists) {
      return {success: false, error: 'BOOKING_NOT_FOUND'};
    }

    const booking = bookingDoc.data();

    // Si déjà annulé
    if (booking.status === BOOKING_STATUS.CANCELLED) {
      return {success: false, error: 'ALREADY_CANCELLED'};
    }

    // Note: Pas de remboursement automatique
    // L'utilisateur peut choisir un autre cours à la place
    // Si un remboursement est nécessaire, il doit être fait manuellement

    // Mettre à jour la réservation
    await bookingRef.update({
      status: BOOKING_STATUS.CANCELLED,
      cancelledAt: new Date(),
      cancellationReason: reason,
      updatedAt: new Date(),
    });

    // Décrémenter le compteur du cours si était confirmé
    if ([BOOKING_STATUS.CONFIRMED, BOOKING_STATUS.PENDING_CASH].includes(booking.status)) {
      const courseRef = db.collection('courses').doc(booking.courseId);
      const courseDoc = await courseRef.get();
      if (courseDoc.exists) {
        const course = courseDoc.data();
        await courseRef.update({
          participantCount: Math.max(0, (course.participantCount || 0) - 1),
        });

        // Notifier la première personne en liste d'attente
        await notifyFirstInWaitlist(db, booking.courseId);
      }
    }

    return {
      success: true,
      bookingId: bookingId,
      message: 'Réservation annulée avec succès',
    };
  } catch (error) {
    console.error('Error cancelling booking:', error);
    return {success: false, error: error.message};
  }
}

/**
 * Notifie la première personne en liste d'attente qu'une place s'est libérée
 * @param {Object} db - Instance Firestore
 * @param {string} courseId - ID du cours
 */
async function notifyFirstInWaitlist(db, courseId) {
  try {
    const waitlistSnapshot = await db.collection('waitlist')
        .where('courseId', '==', courseId)
        .where('status', '==', BOOKING_STATUS.WAITING)
        .orderBy('createdAt', 'asc')
        .limit(1)
        .get();

    if (waitlistSnapshot.empty) {
      return;
    }

    const waitlistDoc = waitlistSnapshot.docs[0];
    const waitlistData = waitlistDoc.data();

    // Récupérer les infos du cours
    const courseDoc = await db.collection('courses').doc(courseId).get();
    const course = courseDoc.exists ? courseDoc.data() : null;

    // Mettre à jour le statut
    await waitlistDoc.ref.update({
      status: 'notified',
      notifiedAt: new Date(),
    });

    // Envoyer un email de notification
    await db.collection('mail').add({
      to: waitlistData.email,
      template: {
        name: 'waitlist-spot-available',
        data: {
          firstName: waitlistData.firstName,
          courseName: course?.title || 'Cours Fluance',
          courseDate: course?.date || '',
          courseTime: course?.time || '',
          bookingLink: `https://fluance.io/presentiel/reserver/?course=${courseId}`,
        },
      },
    });

    console.log(`📧 Notified ${waitlistData.email} about available spot`);
  } catch (error) {
    console.error('Error notifying waitlist:', error);
  }
}

/**
 * Récupère la position d'un utilisateur dans la liste d'attente
 * @param {Object} db - Instance Firestore
 * @param {string} email - Email de l'utilisateur
 * @param {string} courseId - ID du cours
 * @returns {Promise<Object>}
 */
async function getWaitlistPosition(db, email, courseId) {
  try {
    // Récupérer toutes les entrées en liste d'attente pour ce cours
    const allWaitlist = await db.collection('waitlist')
        .where('courseId', '==', courseId)
        .where('status', '==', BOOKING_STATUS.WAITING)
        .orderBy('createdAt', 'asc')
        .get();

    if (allWaitlist.empty) {
      return {success: false, error: 'NO_WAITLIST'};
    }

    // Trouver la position de l'utilisateur
    const normalizedEmail = email.toLowerCase();
    let position = 0;
    let userDoc = null;

    for (let i = 0; i < allWaitlist.docs.length; i++) {
      const doc = allWaitlist.docs[i];
      const data = doc.data();
      if (data.email.toLowerCase() === normalizedEmail) {
        position = i + 1;
        userDoc = doc;
        break;
      }
    }

    if (!userDoc) {
      return {success: false, error: 'NOT_IN_WAITLIST'};
    }

    return {
      success: true,
      position: position,
      totalWaiting: allWaitlist.size,
      waitlistId: userDoc.id,
    };
  } catch (error) {
    console.error('Error getting waitlist position:', error);
    return {success: false, error: error.message};
  }
}

/**
 * Retire un utilisateur de la liste d'attente
 * @param {Object} db - Instance Firestore
 * @param {string} waitlistId - ID de l'entrée dans la liste d'attente
 * @param {string} email - Email de l'utilisateur (vérification)
 * @returns {Promise<Object>}
 */
async function removeFromWaitlist(db, waitlistId, email) {
  try {
    const waitlistDoc = await db.collection('waitlist').doc(waitlistId).get();

    if (!waitlistDoc.exists) {
      return {success: false, error: 'WAITLIST_NOT_FOUND'};
    }

    const waitlistData = waitlistDoc.data();

    if (waitlistData.email.toLowerCase() !== email.toLowerCase()) {
      return {success: false, error: 'EMAIL_MISMATCH'};
    }

    if (waitlistData.status !== BOOKING_STATUS.WAITING) {
      return {success: false, error: 'ALREADY_PROCESSED'};
    }

    await waitlistDoc.ref.update({
      status: 'removed',
      removedAt: new Date(),
    });

    return {
      success: true,
      message: 'Vous avez été retiré de la liste d\'attente',
    };
  } catch (error) {
    console.error('Error removing from waitlist:', error);
    return {success: false, error: error.message};
  }
}

/**
 * Transfère une réservation vers un autre cours (sans remboursement)
 * @param {Object} db - Instance Firestore
 * @param {string} bookingId - ID de la réservation à transférer
 * @param {string} newCourseId - ID du nouveau cours
 * @param {string} email - Email de l'utilisateur (vérification)
 * @returns {Promise<Object>}
 */
async function transferBooking(db, bookingId, newCourseId, email) {
  try {
    const bookingRef = db.collection('bookings').doc(bookingId);
    const bookingDoc = await bookingRef.get();

    if (!bookingDoc.exists) {
      return {success: false, error: 'BOOKING_NOT_FOUND'};
    }

    const booking = bookingDoc.data();

    // Vérifier l'email
    if (booking.email.toLowerCase() !== email.toLowerCase()) {
      return {success: false, error: 'EMAIL_MISMATCH'};
    }

    // Vérifier que la réservation peut être transférée
    if (booking.status === BOOKING_STATUS.CANCELLED) {
      return {success: false, error: 'BOOKING_ALREADY_CANCELLED'};
    }

    // Vérifier le nouveau cours
    const newCourseDoc = await db.collection('courses').doc(newCourseId).get();
    if (!newCourseDoc.exists) {
      return {success: false, error: 'NEW_COURSE_NOT_FOUND'};
    }

    const newCourse = newCourseDoc.data();

    // Interdire le transfert vers un cours annulé
    if (newCourse.status === 'cancelled') {
      return {
        success: false,
        error: 'COURSE_CANCELLED',
        message: 'Ce cours a été annulé. Choisissez un autre créneau.',
      };
    }

    // Vérifier la disponibilité du nouveau cours
    const availability = await getCourseAvailability(db, newCourseId);
    if (!availability.available) {
      return {
        success: false,
        error: 'COURSE_FULL',
        message: 'Le nouveau cours est complet',
      };
    }

    // Vérifier si l'utilisateur n'est pas déjà inscrit au nouveau cours
    const existingBooking = await db.collection('bookings')
        .where('courseId', '==', newCourseId)
        .where('email', '==', email.toLowerCase())
        .where('status', 'in', [BOOKING_STATUS.CONFIRMED, BOOKING_STATUS.PENDING_CASH, BOOKING_STATUS.PENDING])
        .limit(1)
        .get();

    if (!existingBooking.empty) {
      return {success: false, error: 'ALREADY_BOOKED', message: 'Vous êtes déjà inscrit à ce cours'};
    }

    // Créer l'ID de la nouvelle réservation avant la transaction
    const newBookingId = db.collection('bookings').doc().id;

    // Utiliser une transaction pour garantir la cohérence
    await db.runTransaction(async (transaction) => {
      // Annuler l'ancienne réservation (sans remboursement)
      transaction.update(bookingRef, {
        status: BOOKING_STATUS.CANCELLED,
        transferredTo: newCourseId,
        cancelledAt: new Date(),
        cancellationReason: 'Transféré vers un autre cours',
        updatedAt: new Date(),
      });

      // Décrémenter le compteur de l'ancien cours
      const oldCourseRef = db.collection('courses').doc(booking.courseId);
      const oldCourseDoc = await transaction.get(oldCourseRef);
      if (oldCourseDoc.exists) {
        const oldCourse = oldCourseDoc.data();
        transaction.update(oldCourseRef, {
          participantCount: Math.max(0, (oldCourse.participantCount || 0) - 1),
        });
      }

      // Créer la nouvelle réservation
      const newBookingData = {
        bookingId: newBookingId,
        courseId: newCourseId,
        courseName: newCourse.title,
        courseDate: newCourse.date,
        courseTime: newCourse.time,
        courseLocation: newCourse.location,
        email: booking.email,
        firstName: booking.firstName,
        lastName: booking.lastName,
        phone: booking.phone,
        paymentMethod: booking.paymentMethod,
        pricingOption: booking.pricingOption,
        amount: booking.amount,
        currency: booking.currency,
        status: booking.status, // Conserver le même statut (confirmé, pending_cash, etc.)
        stripePaymentIntentId: booking.stripePaymentIntentId,
        transferredFrom: bookingId,
        createdAt: new Date(),
        updatedAt: new Date(),
        paidAt: booking.paidAt,
        notes: `Transféré depuis ${booking.courseName} (${booking.courseDate})`,
      };

      transaction.set(db.collection('bookings').doc(newBookingId), newBookingData);

      // Incrémenter le compteur du nouveau cours
      transaction.update(db.collection('courses').doc(newCourseId), {
        participantCount: (newCourse.participantCount || 0) + 1,
      });
    });

    return {
      success: true,
      bookingId: bookingId,
      newBookingId: newBookingId,
      message: 'Réservation transférée avec succès',
    };
  } catch (error) {
    console.error('Error transferring booking:', error);
    return {success: false, error: error.message};
  }
}

/**
 * Génère un token unique pour la désinscription
 * @returns {string}
 */
function generateCancellationToken() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Crée un token de désinscription pour une réservation
 * @param {Object} db - Instance Firestore
 * @param {string} bookingId - ID de la réservation
 * @param {number} expirationDays - Nombre de jours avant expiration (défaut: 30)
 * @returns {Promise<Object>}
 */
async function createCancellationToken(db, bookingId, expirationDays = 30) {
  try {
    const bookingDoc = await db.collection('bookings').doc(bookingId).get();
    if (!bookingDoc.exists) {
      return {success: false, error: 'BOOKING_NOT_FOUND'};
    }

    const booking = bookingDoc.data();
    if (booking.status === BOOKING_STATUS.CANCELLED) {
      return {success: false, error: 'ALREADY_CANCELLED'};
    }

    const token = generateCancellationToken();
    const expirationDate = new Date();
    expirationDate.setDate(expirationDate.getDate() + expirationDays);

    // Stocker le token dans Firestore
    await db.collection('cancellationTokens').doc(token).set({
      bookingId: bookingId,
      email: booking.email,
      courseId: booking.courseId,
      createdAt: new Date(),
      expiresAt: expirationDate,
      used: false,
    });

    return {
      success: true,
      token: token,
      cancellationUrl: `https://fluance.io/presentiel/desinscription?token=${token}`,
      expiresAt: expirationDate,
    };
  } catch (error) {
    console.error('Error creating cancellation token:', error);
    return {success: false, error: error.message};
  }
}

/**
 * Enfile un email de confirmation transactionnel pour une réservation.
 * Cet email ne dépend pas du double opt-in marketing.
 * @param {Object} db - Instance Firestore
 * @param {Object} booking - Réservation
 * @param {Object|null} course - Données du cours (optionnel)
 * @returns {Promise<Object>}
 */
async function queueBookingConfirmationEmail(db, booking, course = null) {
  try {
    const bookingId = booking?.bookingId;
    if (!bookingId) {
      return {success: false, error: 'BOOKING_ID_REQUIRED'};
    }

    if (booking.bookingConfirmationEmailSent) {
      return {success: true, alreadySent: true};
    }

    const cancellationTokenResult = await createCancellationToken(db, bookingId, 30);
    const cancellationUrl = cancellationTokenResult.success ? cancellationTokenResult.cancellationUrl : null;

    await db.collection('mail').add({
      to: booking.email,
      template: {
        name: 'booking-confirmation',
        data: {
          firstName: booking.firstName || '',
          courseName: course?.title || booking.courseName || 'Cours Fluance',
          courseDate: course?.date || booking.courseDate || '',
          courseTime: course?.time || booking.courseTime || '',
          location: course?.location || booking.courseLocation || '',
          bookingId: bookingId,
          paymentMethod: booking.paymentMethod || 'Non spécifié',
          cancellationUrl: cancellationUrl,
        },
      },
    });

    await db.collection('bookings').doc(bookingId).update({
      bookingConfirmationEmailSent: true,
      bookingConfirmationEmailSentAt: new Date(),
    });

    return {success: true, alreadySent: false};
  } catch (error) {
    console.error('Error queueing booking confirmation email:', error);
    return {success: false, error: error.message};
  }
}

/**
 * Valide et utilise un token de désinscription
 * @param {Object} db - Instance Firestore
 * @param {string} token - Token de désinscription
 * @returns {Promise<Object>}
 */
async function validateCancellationToken(db, token) {
  try {
    const tokenDoc = await db.collection('cancellationTokens').doc(token).get();

    if (!tokenDoc.exists) {
      return {success: false, error: 'TOKEN_NOT_FOUND'};
    }

    const tokenData = tokenDoc.data();

    // Vérifier si déjà utilisé
    if (tokenData.used) {
      return {success: false, error: 'TOKEN_ALREADY_USED'};
    }

    // Vérifier l'expiration
    const now = new Date();
    const expiresAt = tokenData.expiresAt.toDate ? tokenData.expiresAt.toDate() : new Date(tokenData.expiresAt);
    if (now > expiresAt) {
      return {success: false, error: 'TOKEN_EXPIRED'};
    }

    // Récupérer la réservation
    const bookingDoc = await db.collection('bookings').doc(tokenData.bookingId).get();
    if (!bookingDoc.exists) {
      return {success: false, error: 'BOOKING_NOT_FOUND'};
    }

    const booking = bookingDoc.data();

    // Vérifier que la réservation n'est pas déjà annulée
    if (booking.status === BOOKING_STATUS.CANCELLED) {
      // Marquer le token comme utilisé quand même
      await tokenDoc.ref.update({used: true, usedAt: new Date()});
      return {success: false, error: 'ALREADY_CANCELLED'};
    }

    return {
      success: true,
      bookingId: tokenData.bookingId,
      booking: booking,
      courseId: tokenData.courseId,
      email: tokenData.email,
    };
  } catch (error) {
    console.error('Error validating cancellation token:', error);
    return {success: false, error: error.message};
  }
}

/**
 * Marque un token de désinscription comme utilisé
 * @param {Object} db - Instance Firestore
 * @param {string} token - Token de désinscription
 * @returns {Promise<void>}
 */
async function markCancellationTokenAsUsed(db, token) {
  await db.collection('cancellationTokens').doc(token).update({
    used: true,
    usedAt: new Date(),
  });
}

/**
 * Crée un token de transfert à usage unique pour choisir un nouveau cours
 * après désinscription. Remplace le passage de bookingId + email dans l'URL
 * (empêche l'IDOR : le token est non devinable et le serveur dérive
 * bookingId/email depuis le token).
 * @param {Object} db - Instance Firestore
 * @param {string} bookingId - ID de la réservation annulée
 * @param {string} email - Email du titulaire de la réservation
 * @param {number} expirationHours - Durée de validité (défaut: 24h)
 * @returns {Promise<string>} token
 */
async function createTransferToken(db, bookingId, email, expirationHours = 24) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + expirationHours * 60 * 60 * 1000);
  await db.collection('transferTokens').doc(token).set({
    bookingId: bookingId,
    email: email.toLowerCase().trim(),
    expiresAt: expiresAt,
    used: false,
    createdAt: new Date(),
  });
  return token;
}

/**
 * Valide un token de transfert : existe, non utilisé, non expiré.
 * @param {Object} db - Instance Firestore
 * @param {string} token
 * @returns {Promise<{success: boolean, error?: string, bookingId?: string, email?: string}>}
 */
async function validateTransferToken(db, token) {
  if (!token) {
    return {success: false, error: 'TOKEN_REQUIRED'};
  }
  const tokenDoc = await db.collection('transferTokens').doc(token).get();
  if (!tokenDoc.exists) {
    return {success: false, error: 'TOKEN_NOT_FOUND'};
  }
  const data = tokenDoc.data();
  if (data.used) {
    return {success: false, error: 'TOKEN_ALREADY_USED'};
  }
  const expiresAt = data.expiresAt && typeof data.expiresAt.toDate === 'function' ?
    data.expiresAt.toDate() :
    new Date(data.expiresAt);
  if (expiresAt < new Date()) {
    return {success: false, error: 'TOKEN_EXPIRED'};
  }
  return {
    success: true,
    bookingId: data.bookingId,
    email: data.email,
  };
}

/**
 * Marque un token de transfert comme utilisé (usage unique).
 * @param {Object} db - Instance Firestore
 * @param {string} token
 * @returns {Promise<void>}
 */
async function markTransferTokenAsUsed(db, token) {
  await db.collection('transferTokens').doc(token).update({
    used: true,
    usedAt: new Date(),
  });
}

module.exports = {
  PRICING,
  PAYMENT_METHODS,
  BOOKING_STATUS,
  getCourseAvailability,
  processBooking,
  findResumablePayment,
  getResumablePaymentByBookingId,

  isStalePendingBooking,
  PENDING_EXPIRY_HOURS,
  confirmBookingPayment,
  cancelBooking,
  notifyFirstInWaitlist,
  getWaitlistPosition,
  removeFromWaitlist,
  transferBooking,
  createCancellationToken,
  queueBookingConfirmationEmail,
  validateCancellationToken,
  markCancellationTokenAsUsed,
  createTransferToken,
  validateTransferToken,
  markTransferTokenAsUsed,
};
