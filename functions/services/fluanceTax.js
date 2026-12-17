const {PRICE_DEFINITIONS, getPriceKey} = require('./stripePrices');

const CLASS_CODE = 'txcd_50021003';
const venue = {country: 'CH', postal_code: '1763', city: 'Granges-Paccot', line1: 'Rte de Chantemerle 58d'};

async function requireInclusive(stripe, priceId, key) {
  const price = await stripe.prices.retrieve(priceId, {expand: ['product']});
  // Legacy retry links may lack the variant. Match only an exact historical price ID.
  const def = key === 'complet' ? Object.values(PRICE_DEFINITIONS).find((v) =>
    v.existingPriceId === priceId && v.interval) : PRICE_DEFINITIONS[key];
  if (!def?.inclusive || price.tax_behavior !== 'inclusive' || price.currency !== 'chf' ||
      price.unit_amount !== def.amount || price.product.tax_code !== def.taxCode) {
    throw new Error('Unexpected Fluance TTC price for ' + key);
  }
}

async function checkoutTax(stripe, product, variant, items) {
  if (!['21jours', 'complet', 'flow_pass', 'semester_pass'].includes(product)) return {};
  await Promise.all(items.map((item, index) =>
    requireInclusive(stripe, item.price, index ? 'sos-dos-cervicales' : getPriceKey(product, variant))));
  return {automatic_tax: {enabled: true}, billing_address_collection: 'required'};
}

// The venue is the place of delivery. Never overwrite an online customer's billing address.
async function classCustomer(stripe, user, bookingId) {
  const email = user.email.toLowerCase();
  const customers = await stripe.customers.list({email, limit: 100});
  const existing = customers.data.find((c) => c.metadata?.fluanceVenue === '1763' &&
    c.shipping?.address?.country === 'CH' && c.shipping.address.postal_code === venue.postal_code);
  if (existing) return existing;
  const name = [user.firstName, user.lastName].join(' ').trim();
  return stripe.customers.create({
    email, name, phone: user.phone || undefined, shipping: {name, address: venue},
    metadata: {bookingId, fluanceVenue: '1763'},
  }, {idempotencyKey: 'venue-' + bookingId});
}

async function payForClass(stripe, params, bookingId) {
  const calculation = await stripe.tax.calculations.create({
    currency: 'chf',
    customer_details: {address_source: 'shipping', address: venue},
    line_items: [{amount: params.amount, reference: bookingId, tax_code: CLASS_CODE, tax_behavior: 'inclusive'}],
  });
  if (calculation.amount_total !== params.amount || !calculation.tax_amount_inclusive) {
    throw new Error('Invalid Swiss class tax calculation');
  }
  return stripe.paymentIntents.create({...params, hooks: {inputs: {tax: {calculation: calculation.id}}}});
}

async function retryItems(stripe, product, subscription, invoice) {
  const line = invoice.lines.data[0];
  const price = subscription?.items?.data[0]?.price?.id || line?.pricing?.price_details?.price || line?.price?.id;
  const items = [{price, quantity: 1}];
  const settings = await checkoutTax(stripe, product, subscription?.metadata?.variant, items);
  return {...settings, line_items: items};
}

module.exports = {retryItems, classCustomer, payForClass, checkoutTax, requireInclusive};
