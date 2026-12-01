const test = require('node:test');
const assert = require('node:assert');

const {getPayPalConfig, verifyPayPalWebhook} = require('../services/paypalWebhook');

const CONFIG = {
  clientId: 'client',
  clientSecret: 'secret',
  webhookId: 'WH-1',
  apiBase: 'https://api-m.sandbox.paypal.com',
};

const SIGNED_HEADERS = {
  'paypal-transmission-id': 'tid',
  'paypal-transmission-time': '2026-12-01T00:00:00Z',
  'paypal-cert-url': 'https://api.paypal.com/cert',
  'paypal-auth-algo': 'SHA256withRSA',
  'paypal-transmission-sig': 'sig',
};

function jsonResponse(body, ok = true, status = 200) {
  return {ok, status, json: async () => body};
}

function fakeFetch(verificationStatus, calls = []) {
  return async (url, options) => {
    calls.push({url, options});
    if (url.endsWith('/v1/oauth2/token')) return jsonResponse({access_token: 'tok'});
    return jsonResponse({verification_status: verificationStatus});
  };
}

test('getPayPalConfig returns null when a value is missing', () => {
  assert.strictEqual(getPayPalConfig({}), null);
  assert.strictEqual(getPayPalConfig({PAYPAL_CLIENT_ID: 'a', PAYPAL_CLIENT_SECRET: 'b'}), null);
  const config = getPayPalConfig({
    PAYPAL_CLIENT_ID: 'a',
    PAYPAL_CLIENT_SECRET: 'b',
    PAYPAL_WEBHOOK_ID: 'c',
  });
  assert.strictEqual(config.apiBase, 'https://api-m.paypal.com');
});

test('a forged event without PayPal headers is rejected without calling PayPal', async () => {
  const calls = [];
  const ok = await verifyPayPalWebhook(
      {headers: {}, body: {event_type: 'PAYMENT.CAPTURE.COMPLETED'}},
      CONFIG,
      fakeFetch('SUCCESS', calls),
  );
  assert.strictEqual(ok, false);
  assert.strictEqual(calls.length, 0);
});

test('an event PayPal does not confirm is rejected', async () => {
  const ok = await verifyPayPalWebhook(
      {headers: SIGNED_HEADERS, body: {id: 'WH-EVT'}},
      CONFIG,
      fakeFetch('FAILURE'),
  );
  assert.strictEqual(ok, false);
});

test('an event confirmed by PayPal is accepted and sent with the webhook id', async () => {
  const calls = [];
  const ok = await verifyPayPalWebhook(
      {headers: SIGNED_HEADERS, body: {id: 'WH-EVT'}},
      CONFIG,
      fakeFetch('SUCCESS', calls),
  );
  assert.strictEqual(ok, true);
  const payload = JSON.parse(calls[1].options.body);
  assert.strictEqual(payload.webhook_id, 'WH-1');
  assert.strictEqual(payload.transmission_sig, 'sig');
  assert.deepStrictEqual(payload.webhook_event, {id: 'WH-EVT'});
});

test('a PayPal API error throws instead of accepting the event', async () => {
  const failingFetch = async () => jsonResponse({}, false, 500);
  await assert.rejects(
      verifyPayPalWebhook({headers: SIGNED_HEADERS, body: {}}, CONFIG, failingFetch),
  );
});
