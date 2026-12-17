const test = require('node:test');
const assert = require('node:assert/strict');
const orders = require('../services/cedricOrders');

const data = {
  product: 'diagnostic-digital', variant: 'unique', locale: 'fr', method: 'CHF', kind: 'business',
  firstName: 'Jean', lastName: 'Test', email: 'TEST@example.org', company: 'Sàrl', street: 'Rue 1',
  city: 'Sion', country: 'CH', postal: '1950',
};

function database() {
  const rows = new Map();
  const db = {
    collection: (name) => ({doc: (id = 'abcdefghijlmnop') => ({id, path: name + '/' + id})}),
    runTransaction: (fn) => fn({
      get: ({path: key}) => ({data: () => rows.get(key), exists: rows.has(key)}),
      create: ({path: key}, value) => {
        assert.ok(!rows.has(key));
        rows.set(key, value);
      },
      set: ({path: key}, value) => rows.set(key, value),
    }),
  };
  return {db, rows};
}

test('Swiss prices use server catalogue and round VAT per invoice', () => {
  for (const [product, variant, gross] of [
    ['diagnostic-digital', 'unique', 81075], ['focus-sos', 'unique', 32430],
    ['croissance', 'unique', 94588], ['immersion', 'unique', 270250],
    ['focus-sos', '3x', 10810], ['croissance', '3x', 32322], ['immersion', '3x', 91885],
  ]) {
    const order = orders.validate({...data, product, variant, method: 'card', netCHF: 1});
    assert.equal(order.netCHF + order.estimatedTaxCHF, gross);
    const params = {metadata: {}};
    orders.configureCheckout(params, order, 'prod_test');
    const price = params.line_items[0].price_data;
    assert.equal(price.unit_amount, order.netCHF);
    assert.equal(price.tax_behavior, 'exclusive');
    assert.equal(price.recurring?.interval, variant === '3x' ? 'month' : undefined);
    assert.equal(params.automatic_tax.enabled, true);
    assert.equal(params.tax_id_collection.enabled, true);
    assert.deepEqual(params.allowed_payment_method_types, ['card']);
    assert.equal(params.billing_address_collection, 'required');
  }
});

test('invalid product, terms, missing details and spam rejected', () => {
  for (const change of [
    {product: 'complet'}, {product: '__proto__'}, {method: 'USD'}, {email: 'invalid'},
    {company: ' '}, {website: 'bot'}, {street: 'a\nb'}, {variant: '3x', method: 'card'},
    {product: 'croissance', variant: '3x'}, {country: 'INVALID'}, {postal: ''},
  ]) assert.throws(() => orders.validate({...data, ...change}), {code: 'invalid-argument'});
  assert.equal(orders.validate({...data, country: 'LI'}).estimatedTaxCHF, 6075);
});

test('international invoices require review and identical requests share a reference', async () => {
  const {db, rows} = database();
  const order = orders.validate({...data, country: 'FR', method: 'EUR', locale: 'en'});
  assert.equal(order.estimatedTaxCHF, null);
  const reference = await orders.requestInvoice(db, order);
  assert.equal(await orders.requestInvoice(db, order), reference);
  await assert.rejects(orders.requestInvoice(db, {...order, method: 'CHF'}), {code: 'already-exists'});
  const saved = rows.get('cedricOrders/abcdefghijlmnop');
  assert.equal(saved.status, 'invoice_requested');
  const mail = orders.messages(saved, 'admin@example.org');
  assert.match(mail.admin.body, /Revolut/);
  assert.match(mail.client.body, /Invoice requested/);
  assert.equal(mail.client.to, 'test@example.org');
});

test('paid checkout is saved once, with the actual Stripe tax and address', async () => {
  const {db, rows} = database();
  const session = {
    id: 'cs_test', metadata: {...data, product: 'croissance', variant: '3x'},
    customer_details: {email: data.email, address: {country: 'BE'}},
    amount_subtotal: 29900, amount_total: 29900, total_details: {amount_tax: 0},
  };
  await orders.recordCard(db, session);
  await orders.recordCard(db, session);
  const saved = rows.get('cedricOrders/cs_test');
  assert.equal(saved.taxCHF, 0);
  assert.equal(saved.country, 'BE');
  assert.match(orders.messages(saved, 'admin@example.org').client.body, /1 sur 3/);
});

test('invoice retries do not advance the installment count', async () => {
  const {db} = database();
  const pay = (id) => orders.countPayment(db, 'sub_test', id, 'immersion', '3x');
  for (const [id, n] of [['a', 1], ['b', 2], ['a', 2], ['c', 3], ['c', 3]]) {
    assert.equal(await pay(id), n);
  }
});

test('cached card forms can still use Stripe Tax during rollout without assuming a country', () => {
  const legacy = {...data, kind: undefined, country: undefined};
  const order = orders.validate({...legacy, method: 'card'});
  const params = {metadata: {}};
  orders.configureCheckout(params, order, 'prod_test');
  assert.equal(params.metadata.declaredCountry, 'unknown');
  assert.equal(params.automatic_tax.enabled, true);
  assert.equal(params.billing_address_collection, 'required');
  assert.throws(() => orders.validate(legacy), {code: 'invalid-argument'});
  assert.throws(() => orders.validate({...legacy, method: 'card', attemptId: 'new'}), {code: 'invalid-argument'});
});

test('consulting tax code only applies to the seven CedricV prices', () => {
  const {PRICE_DEFINITIONS} = require('../services/stripePrices');
  const consulting = Object.entries(PRICE_DEFINITIONS).filter(([, price]) => price.taxCode === 'txcd_20060048');
  assert.equal(consulting.length, 7);
  for (const [key] of consulting) assert.ok(orders.covers(key.split('_')[0]));
});

test('Swiss invoice, diagnostic and English installment notifications preserve totals and status', () => {
  const order = {...orders.validate(data), reference: 'CV-TEST'};
  const mail = orders.messages(order, 'admin@example.org');
  assert.match(mail.admin.body, /TVA estimée 60.75 CHF · Total 810.75 CHF/);
  assert.match(mail.client.body, /Demande reçue/);
  assert.doesNotMatch(mail.client.body, /Paiement reçu/);
  const paid = {...order, method: 'card', taxCHF: 6075, totalCHF: 81075};
  assert.match(orders.messages(paid, 'admin@example.org').client.body, /votre diagnostic/);
  const split = {...paid, variant: '3x', locale: 'en', product: 'croissance', totalCHF: 32322};
  const receipt = orders.messages(split, 'admin@example.org').client;
  assert.match(receipt.subject, /Growth/);
  assert.match(receipt.body, /Payment 1 of 3/);
  assert.match(receipt.body, /323.22 CHF/);
});

test('Stripe provision requests set the consulting code only on CedricV services', async () => {
  const {ensureStripePrice} = require('../services/stripePrices');
  const products = [];
  const prices = [];
  const stripe = {
    products: {create: async (input) => products.push(input)},
    prices: {create: async (input) => {
      prices.push(input);
      return {id: 'price_test'};
    }},
  };
  const cache = {get: async () => ({exists: false}), set: async (value) => assert.equal(value.priceId, 'price_test')};
  const db = {collection: () => ({doc: () => cache})};
  await ensureStripePrice(stripe, db, 'immersion', '3x');
  await ensureStripePrice(stripe, db, 'site-vitrine', '5x');
  assert.equal(products[0].tax_code, 'txcd_20060048');
  assert.equal(prices[0].unit_amount, 85000);
  assert.equal(prices[0].recurring.interval, 'month');
  assert.equal(products[1].tax_code, undefined);
});

test('card billing details survive checkout without a tax ID or Stripe business name', async () => {
  const card = {...data, method: 'card', billingVersion: 2};
  assert.throws(() => orders.validate({...card, company: '  '}), {code: 'invalid-argument'});
  assert.equal(orders.validate({...card, billingVersion: undefined, company: undefined}).company, '');
  for (const vat of ['', 'CHE-123.456.789 TVA']) {
    const order = orders.validate({...card, vat});
    const metadata = {...data};
    delete metadata.company;
    const params = {metadata};
    orders.configureCheckout(params, order, 'prod_test');
    assert.equal(metadata.company, undefined);
    assert.equal(params.metadata.company, data.company);
    assert.equal(params.tax_id_collection.enabled, true);
    const {db, rows} = database();
    const session = {id: 'cs_demo', metadata: params.metadata, customer_email: data.email,
      customer_details: {name: 'Card holder'}, amount_subtotal: 75000, amount_total: 81075};
    await orders.recordCard(db, session);
    const saved = rows.get('cedricOrders/cs_demo');
    assert.equal(saved.company, data.company);
    assert.equal(saved.vat, vat);
    assert.equal(saved.vatFromFormOnly, Boolean(vat));
    await orders.recordCard(db, {...session, id: 'cs_native',
      customer_details: {business_name: 'Stripe SA', tax_ids: [{value: 'CH123'}]}});
    const native = rows.get('cedricOrders/cs_native');
    assert.equal(native.company, 'Stripe SA');
    assert.equal(native.vat, 'CH123');
    assert.equal(native.vatFromFormOnly, false);
  }
  const privateOrder = orders.validate({...card, kind: 'private', vat: 'stale'});
  assert.equal(privateOrder.company, undefined);
  assert.equal(privateOrder.vat, undefined);
});
