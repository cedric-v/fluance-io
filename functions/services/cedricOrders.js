const {createHash} = require('node:crypto');
const {HttpsError} = require('firebase-functions/v2/https');
const {PRICE_DEFINITIONS} = require('./stripePrices');

const names = {
  'focus-sos': 'Focus SOS',
  'croissance': 'Croissance',
  'immersion': 'Immersion',
  'diagnostic-digital': 'Diagnostic Clarté',
};
const covers = (product) => typeof product === 'string' && Object.hasOwn(names, product);
const hash = (value) => createHash('sha256').update(value).digest('hex');
const invalid = () => {
  throw new HttpsError('invalid-argument', 'Invalid order details');
};

function businessFields(data, field) {
  if (data.kind !== 'business') return data.method === 'card' ? {} : {company: '', vat: ''};
  // Cached card forms did not send business fields.
  const legacy = data.method === 'card' && data.billingVersion !== 2 && data.company === undefined;
  return {company: field('company', legacy), vat: field('vat', true, 40)};
}

function validate(data) {
  if (!data) invalid();
  // Cached versions of payment.js only sent contact details. Checkout still
  // collects the actual billing address and applies Stripe Tax.
  const legacyCard = data.method === 'card' && data.kind === undefined &&
    data.country === undefined && !data.attemptId;
  if (!covers(data.product) || data.website ||
      !['unique', '3x'].includes(data.variant) ||
      (!legacyCard && !['business', 'private'].includes(data.kind)) ||
      !['fr', 'en'].includes(data.locale) ||
      !['CHF', 'EUR', 'card'].includes(data.method)) invalid();
  const {product, variant, locale, method, kind = 'unknown'} = data;
  const price = PRICE_DEFINITIONS[product + '_' + variant];
  if (!price || (method !== 'card' && variant !== 'unique')) invalid();
  function field(key, optional = false, max = 120) {
    const value = data[key] ?? '';
    if (typeof value !== 'string' || value.length > max || /\p{Cc}/u.test(value) ||
        (!optional && !value.trim())) invalid();
    return value.trim();
  }
  const email = field('email', false, 254).toLowerCase();
  const country = legacyCard ? 'unknown' : field('country');
  if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email) ||
      (!legacyCard && !/^[A-Z]{2}$/.test(country))) invalid();
  const domestic = ['CH', 'LI'].includes(country);
  const order = {
    product, variant, locale, method, kind, email, country,
    firstName: field('firstName'), lastName: field('lastName'),
    netCHF: price.amount, estimatedTaxCHF: domestic ? Math.round(price.amount * 81 / 1000) : null,
  };
  Object.assign(order, businessFields(data, field));
  if (method !== 'card') {
    Object.assign(order, {
      street: field('street'), city: field('city'), postal: field('postal', !domestic, 20),
    });
  }
  return order;
}

// All amounts are in minor units. Stripe determines final tax from billing details.
function configureCheckout(params, order, stripeProduct) {
  const split = order.variant === '3x';
  params.line_items = [{
    quantity: 1,
    price_data: {
      product: stripeProduct, currency: 'chf', unit_amount: order.netCHF, tax_behavior: 'exclusive',
      ...(split ? {recurring: {interval: 'month'}} : {}),
    },
  }];
  params.automatic_tax = {enabled: true};
  params.billing_address_collection = 'required';
  params.tax_id_collection = {enabled: true};
  params.allowed_payment_method_types = ['card'];
  if (!split) params.adaptive_pricing = {enabled: false};
  if (split) {
    params.custom_text = {submit: {message: order.locale === 'en' ?
      'Three monthly payments. Billing stops automatically after the third payment.' :
      'Trois mensualités. Les prélèvements cessent automatiquement après la troisième échéance.'}};
  }
  // Keep declared billing details on Checkout only. Stripe Tax uses its own tax ID collection.
  params.metadata = {...params.metadata};
  if (order.company) params.metadata.company = order.company;
  if (order.vat) params.metadata.declaredVat = order.vat;
  Object.assign(params.metadata, {kind: order.kind, declaredCountry: order.country, cedricOrder: 'v1'});
}

async function requestInvoice(db, order, now = Date.now()) {
  const key = hash([order.product, order.email].join('|'));
  const lock = db.collection('cedricInvoiceLocks').doc(key);
  const ref = db.collection('cedricOrders').doc();
  return db.runTransaction(async (tx) => {
    const previous = (await tx.get(lock)).data();
    const fingerprint = hash(JSON.stringify(order));
    if (previous && previous.until > now) {
      if (previous.fingerprint !== fingerprint) {
        throw new HttpsError('already-exists', 'Invoice already requested');
      }
      return previous.reference;
    }
    const reference = 'CV-' + ref.id.slice(0, 10).toUpperCase();
    tx.create(ref, {...order, reference, status: 'invoice_requested', createdAt: new Date(now)});
    tx.set(lock, {fingerprint, reference, until: now + 30 * 60 * 1000});
    return reference;
  });
}

async function recordCard(db, session) {
  const details = session.customer_details || {};
  const ref = db.collection('cedricOrders').doc(session.id);
  await db.runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) return;
    const {product, variant, locale, kind, firstName, lastName} = session.metadata;
    tx.create(ref, {
      product, variant, locale, kind, firstName, lastName,
      email: details.email || session.customer_email, method: 'card', status: 'paid',
      reference: 'CV-' + hash(session.id).slice(0, 10).toUpperCase(),
      createdAt: new Date(), netCHF: session.amount_subtotal, totalCHF: session.amount_total,
      taxCHF: session.total_details?.amount_tax ?? 0, country: details.address?.country || '',
      company: details.business_name || session.metadata.company || '', address: details.address || {},
      vat: (details.tax_ids || []).map((t) => t.value).join(', ') || session.metadata.declaredVat || '',
      vatFromFormOnly: Boolean(session.metadata.declaredVat && !details.tax_ids?.length),
    });
  });
}

function clientMessage(order, card, en) {
  return card ? (en ? 'Payment received. I will contact you to schedule our session.' :
    order.product === 'diagnostic-digital' ? 'Paiement reçu. Je vous contacte pour planifier votre diagnostic.' :
      'Paiement reçu. Je te contacte pour planifier notre séance.') :
    (en ? 'Invoice requested. I will send the invoice within one business day. Booking is confirmed after payment.' :
      'Demande reçue. La facture sera envoyée sous un jour ouvré. La réservation sera confirmée après règlement.');
}

function messages(order, admin) {
  const en = order.locale === 'en';
  const name = en && order.product === 'croissance' ? 'Growth' : names[order.product];
  const title = name + ' · ' + order.reference;
  const card = order.method === 'card';
  const eur = order.method === 'EUR';
  const amount = (n) => (n / 100).toFixed(2) + ' CHF';
  const tax = card ? order.taxCHF : order.estimatedTaxCHF;
  const address = order.address ? Object.values(order.address) :
    [order.street, order.postal, order.city, order.country];
  const lines = [
    card ? 'Paiement Stripe reçu. Vérifier le règlement dans Stripe avant saisie Odoo.' :
      'Demande non réglée. Vérifier la TVA et envoyer la facture Odoo sous un jour ouvré. Délai de paiement de 10 jours.',
    title, order.method, order.locale, order.kind, order.firstName + ' ' + order.lastName,
    order.email, order.company, address.filter(Boolean).join(', '), order.vat && 'TVA ' + order.vat,
    order.vatFromFormOnly && 'Numéro déclaré sur le formulaire uniquement. Vérifier avant facturation.',
    order.variant === '3x' && 'Première échéance sur trois',
    'HT ' + amount(order.netCHF),
    tax === null ? 'Fiscalité internationale à vérifier' :
      (card ? 'TVA ' : 'TVA estimée ') + amount(tax) + ' · Total ' + amount(order.totalCHF ?? order.netCHF + tax),
    eur && 'Convertir en EUR à la facturation. Utiliser le compte EUR Revolut Business.',
  ];
  const client = clientMessage(order, card, en);
  return {
    admin: {to: admin, subject: (card ? 'Stripe · ' : 'Facture · ') + title, body: lines.filter(Boolean).join('\n')},
    client: {to: order.email, subject: title, body: [
      title, client, order.variant === '3x' && (en ? 'Payment 1 of 3' : 'Échéance 1 sur 3'),
      card ? amount(order.totalCHF) : (en ? 'Invoice currency · ' : 'Devise de facturation · ') + order.method,
      eur && (en ? 'Converted to EUR when invoiced.' : 'Conversion en EUR à la facturation.'),
    ].filter(Boolean).join('\n\n')},
  };
}

module.exports = {covers, hash, validate, configureCheckout, requestInvoice, recordCard, messages};

// A retry must still attempt cancellation if the previous Stripe update failed.
module.exports.countPayment = async function(db, subscriptionId, invoiceId, product, variant) {
  const ref = db.collection('subscriptionPayments').doc(subscriptionId);
  return db.runTransaction(async (tx) => {
    const previous = (await tx.get(ref)).data() || {};
    const seen = previous.invoiceIds || (previous.lastInvoice ? [previous.lastInvoice] : []);
    if (seen.includes(invoiceId)) return previous.paymentCount;
    const paymentCount = (previous.paymentCount || 0) + 1;
    tx.set(ref, {
      subscriptionId, product, variant, paymentCount, invoiceIds: [...seen, invoiceId],
      lastInvoice: invoiceId, lastPaymentAt: new Date(), updatedAt: new Date(),
    }, {merge: true});
    return paymentCount;
  });
};
