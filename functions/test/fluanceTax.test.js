const test = require('node:test');
const assert = require('node:assert/strict');
const tax = require('../services/fluanceTax');
const {PRICE_DEFINITIONS} = require('../services/stripePrices');

function stripePrice(key) {
  const def = PRICE_DEFINITIONS[key];
  return {unit_amount: def.amount, currency: 'chf', product: {tax_code: def.taxCode}, tax_behavior: 'inclusive'};
}

test('Fluance checkout requires TTC for all prices including the SOS add-on', async () => {
  const stripe = {prices: {retrieve: async (key) => stripePrice(key)}};
  for (const [product, variant, amount] of [
    ['21jours', null, 1900], ['complet', 'mensuel', 3000], ['complet', 'trimestriel', 7500],
    ['complet', 'ma_pratique_mensuel', 1490], ['complet', 'ma_pratique_annuel', 11900],
    ['semester_pass', null, 34000], ['flow_pass', null, 21000],
  ]) {
    const key = variant ? product + '_' + variant : product;
    assert.equal(PRICE_DEFINITIONS[key].amount, amount);
    const params = await tax.checkoutTax(stripe, product, variant, [{price: key}, {price: 'sos-dos-cervicales'}]);
    assert.equal(params.automatic_tax.enabled, true);
  }
  assert.equal(PRICE_DEFINITIONS['sos-dos-cervicales'].amount, 1700);
  assert.deepEqual(await tax.checkoutTax(stripe, 'diagnostic-digital', 'unique', []), {});
  for (const change of [{tax_behavior: 'exclusive'}, {currency: 'eur'}, {unit_amount: 2000}, {product: {}}]) {
    stripe.prices.retrieve = async () => ({...stripePrice('21jours'), ...change});
    await assert.rejects(tax.requireInclusive(stripe, 'price', '21jours'), /Unexpected/);
  }
});

test('in-person payments link the Swiss calculation and never add VAT to the discounted total', async () => {
  const stripe = {
    tax: {calculations: {create: async (args) => {
      assert.equal(args.customer_details.address.country, 'CH');
      assert.equal(args.line_items[0].tax_behavior, 'inclusive');
      assert.equal(args.line_items[0].tax_code, 'txcd_50021003');
      return {id: 'calc', amount_total: args.line_items[0].amount, tax_amount_inclusive: 1574};
    }}},
    paymentIntents: {create: async (params) => params},
  };
  for (const amount of [2500, 21000, 18900]) {
    const params = await tax.payForClass(stripe, {amount}, 'booking');
    assert.equal(params.amount, amount);
    assert.equal(params.hooks.inputs.tax.calculation, 'calc');
  }
  stripe.tax.calculations.create = async () => ({amount_total: 22701});
  await assert.rejects(tax.payForClass(stripe, {amount: 21000}, 'booking'), /Invalid/);
});

test('physical classes do not change the address of an online subscriber', async () => {
  const user = {firstName: 'A', lastName: 'B', email: 'a@example.org'};
  const existing = {id: 'online', address: {country: 'FR'}};
  const customers = [existing];
  const stripe = {customers: {list: async () => ({data: customers}), create: async (params) => params}};
  const created = await tax.classCustomer(stripe, user, 'booking');
  assert.equal(created.shipping.address.country, 'CH');
  assert.equal(existing.address.country, 'FR');
  customers.push(created);
  assert.equal(await tax.classCustomer(stripe, user, 'booking'), created);
});

test('retry links retain TTC for legacy and current invoice prices', async () => {
  const id = PRICE_DEFINITIONS.complet_mensuel.existingPriceId;
  const stripe = {prices: {retrieve: async () => stripePrice('complet_mensuel')}};
  for (const line of [{price: {id}}, {pricing: {price_details: {price: id}}}]) {
    const settings = await tax.retryItems(stripe, 'complet', {}, {lines: {data: [line]}});
    assert.deepEqual(settings.line_items, [{price: id, quantity: 1}]);
    assert.equal(settings.automatic_tax.enabled, true);
  }
});

test('subscription price takes priority over invoice fallback in retry links', async () => {
  const stripe = {prices: {retrieve: async () => stripePrice('complet_mensuel')}};
  const subscription = {metadata: {variant: 'mensuel'}, items: {data: [{price: {id: 'monthly'}}]}};
  const settings = await tax.retryItems(stripe, 'complet', subscription, {lines: {data: []}});
  assert.deepEqual(settings.line_items, [{price: 'monthly', quantity: 1}]);
  assert.equal(settings.automatic_tax.enabled, true);
});
