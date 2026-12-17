const test = require('node:test');
const assert = require('node:assert/strict');
const {taxId, attachTaxId} = require('../services/cedricTaxId');
const {configureCheckout} = require('../services/cedricOrders');

const order = {
  kind: 'business', company: 'Test SA', firstName: 'Jean', lastName: 'Test',
  country: 'CH', email: 'test@example.org', vat: 'CHE-123.456.789 TVA',
};

test('Swiss, EU and international formats use the matching Stripe type', () => {
  for (const value of ['CHE-123.456.789 TVA', 'che123456789iva', '123 456 789', 'CHE-123.456.789 MWST']) {
    assert.deepEqual(taxId('CH', value), {type: 'ch_vat', value: 'CHE-123.456.789 MWST'});
  }
  assert.deepEqual(taxId('FR', 'fr 12 123 456 789'), {type: 'eu_vat', value: 'FR12123456789'});
  assert.equal(taxId('GR', 'EL123456789').type, 'eu_vat');
  assert.equal(taxId('GB', 'GB123456789').type, 'gb_vat');
  assert.equal(taxId('LI', '12345').type, 'li_vat');
  assert.equal(taxId('CA', '123456789RT0002').type, 'ca_gst_hst');
  assert.equal(taxId('US', '123'), null);
  for (const [country, value] of [['CH', '123'], ['DE', 'FR123456789'], ['FR', 'FR!']]) {
    assert.throws(() => taxId(country, value), {code: 'invalid-argument', details: {field: 'vat'}});
  }
});

test('both payment modes bind a customer with tax ID, retry safely and never search by email', async () => {
  const keys = [];
  const stripe = {customers: {create: async (data, options) => {
    keys.push(options.idempotencyKey);
    assert.equal(data.email, order.email);
    assert.equal(data.business_name, order.company);
    assert.equal(data.individual_name, 'Jean Test');
    assert.equal(data.address.country, 'CH');
    assert.deepEqual(data.tax_id_data, [taxId('CH', order.vat)]);
    return {id: 'cus_new'};
  }}};
  for (const variant of ['unique', '3x']) {
    const params = {metadata: {}, customer_email: order.email};
    configureCheckout(params, {...order, variant}, 'prod_test');
    await attachTaxId(stripe, params, order, 'same-attempt');
    assert.equal(params.customer, 'cus_new');
    assert.equal(params.customer_email, undefined);
    assert.equal(params.customer_update.address, 'auto');
    assert.equal(params.tax_id_collection.enabled, false);
    assert.equal(params.automatic_tax.enabled, true);
  }
  await attachTaxId(stripe, {}, order, 'different-attempt');
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[0], keys[2]);
});

test('private checkout skips the business prompt, cached forms keep it', async () => {
  for (const kind of ['private', 'unknown', 'business']) {
    const params = {customer_email: order.email, tax_id_collection: {enabled: true}};
    await attachTaxId({}, params, {...order, kind, company: ''});
    assert.equal(params.customer_email, order.email);
    assert.equal(params.customer, undefined);
    assert.equal(params.tax_id_collection.enabled, kind !== 'private');
  }
});

test('a freelancer without VAT keeps the business name and no tax ID is fabricated', async () => {
  const stripe = {customers: {create: async (data) => {
    assert.equal(data.business_name, order.company);
    assert.equal(data.tax_id_data, undefined);
    return {id: 'cus_freelancer'};
  }}};
  for (const vat of ['', 'local-number']) {
    const params = {metadata: {}};
    configureCheckout(params, order, 'prod_test');
    await attachTaxId(stripe, params, {...order, country: 'US', vat});
    assert.equal(params.customer, 'cus_freelancer');
    assert.equal(params.tax_id_collection.enabled, Boolean(vat));
    assert.equal(params.automatic_tax.enabled, true);
  }
});

test('EU tax ID is attached before the collection prompt is disabled', async () => {
  const params = {metadata: {}};
  configureCheckout(params, order, 'prod_test');
  const stripe = {customers: {create: async (data) => {
    assert.equal(params.tax_id_collection.enabled, true);
    assert.deepEqual(data.tax_id_data, [{type: 'eu_vat', value: 'DE123456789'}]);
    return {id: 'cus_eu'};
  }}};
  await attachTaxId(stripe, params, {...order, country: 'DE', vat: 'DE123456789'});
  assert.equal(params.tax_id_collection.enabled, false);
  assert.equal(params.automatic_tax.enabled, true);
  assert.deepEqual(params.customer_update, {address: 'auto'});
});

test('Stripe tax format errors point to the input and infrastructure failures propagate', async () => {
  for (const reason of [{code: 'tax_id_invalid'}, {param: 'tax_id_data[0][value]'}, {code: 'network'}]) {
    const stripe = {customers: {create: async () => {
      throw reason;
    }}};
    await assert.rejects(attachTaxId(stripe, {}, order),
        reason.code === 'network' ? reason : {code: 'invalid-argument', details: {field: 'vat'}});
  }
});
