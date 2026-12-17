const {createHash, randomUUID} = require('node:crypto');
const {HttpsError} = require('firebase-functions/v2/https');

const eu = new Set('AT BE BG HR CY CZ DE DK EE ES FI FR GR HU IE IT LT LU LV MT NL PL PT RO SE SI SK'.split(' '));
const international = new Map(
    ('ae_trn au_abn bh_vat bw_vat ca_gst_hst ci_vat ge_vat in_gst is_vat li_vat lk_vat ma_vat md_vat ' +
    'mk_vat mu_vat no_vat nz_gst om_vat sa_vat sg_gst th_vat tw_vat tz_vat ua_vat uz_vat za_vat')
        .split(' ').map((type) => [type.slice(0, 2).toUpperCase(), type]),
);

function invalidVat() {
  throw new HttpsError('invalid-argument', 'Check your tax ID and billing country', {field: 'vat'});
}

function taxId(country, vat) {
  const value = vat.toUpperCase().replace(/\s/g, '');
  if (country === 'CH') {
    const parts = /^(?:CHE-?)?(\d{3})\.?(\d{3})\.?(\d{3})(?:TVA|MWST|IVA)?$/.exec(value);
    if (!parts) invalidVat();
    return {type: 'ch_vat', value: 'CHE-' + parts.slice(1).join('.') + ' MWST'};
  }
  if (eu.has(country) || country === 'GB') {
    const prefix = country === 'GR' ? 'EL' : country;
    const compact = value.replace(/[.-]/g, '');
    if (!compact.startsWith(prefix) || !/^[A-Z]{2}[A-Z0-9]{2,14}$/.test(compact)) invalidVat();
    return {type: country === 'GB' ? 'gb_vat' : 'eu_vat', value: compact};
  }
  const type = international.get(country);
  return type ? {type, value} : null;
}

async function attachTaxId(stripe, params, order, attemptId) {
  if (order.kind === 'private') {
    params.tax_id_collection = {enabled: false};
    return;
  }
  // Legacy forms lack business details. Leave native collection available in that case.
  if (order.kind !== 'business' || !order.company) return;
  const id = order.vat ? taxId(order.country, order.vat) : null;
  // For unmapped identifiers, Checkout can still offer local tax ID formats.
  const nativeCollection = Boolean(order.vat && !id);
  const data = {
    name: order.company, business_name: order.company, individual_name: (order.firstName + ' ' + order.lastName).slice(0, 150),
    email: order.email, address: {country: order.country}, ...(id ? {tax_id_data: [id]} : {}),
  };
  // Never look up or modify a customer by unverified email. Deduplicate only retries.
  const key = createHash('sha256').update(JSON.stringify([attemptId || randomUUID(), data])).digest('hex');
  let customer;
  try {
    customer = await stripe.customers.create(data, {idempotencyKey: 'cedric-tax-' + key});
  } catch (error) {
    if (error.code === 'tax_id_invalid' || error.param?.startsWith('tax_id_data')) invalidVat();
    throw error;
  }
  delete params.customer_email;
  params.customer = customer.id;
  params.customer_update = {address: 'auto', ...(nativeCollection ? {name: 'auto'} : {})};
  params.tax_id_collection = {enabled: nativeCollection};
}

module.exports = {taxId, attachTaxId};
