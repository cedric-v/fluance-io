'use strict';

/**
 * Charge le vrai `functions/index.js` avec une base en mémoire, un faux client
 * Stripe et un faux Mailjet : les tests passent par les fonctions déployées
 * (`webhookStripe`, `processPendingSuspensions`), pas par leur code interne.
 * Aucun appel réseau n'est possible.
 */

const Module = require('node:module');
const Stripe = require('stripe');
const adminFirestore = require('firebase-admin/firestore');
const {createFakeFirestore} = require('./fakeFirestore');

const WEBHOOK_SECRET = 'whsec_test';
const ENV = {
  STRIPE_SECRET_KEY: 'sk_test_x',
  STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
  MAILJET_API_KEY: 'key',
  MAILJET_API_SECRET: 'secret',
  GCLOUD_PROJECT: 'test',
};

const realStripe = new Stripe('sk_test_x');
const firestore = createFakeFirestore();
const stripeCalls = [];
const emails = [];
let subscriptions = {};
let mailjetDown = false;

function record(name, result) {
  return async (...args) => {
    stripeCalls.push({name, args});
    return result(...args);
  };
}

const fakeStripe = {
  webhooks: realStripe.webhooks,
  subscriptions: {
    retrieve: record('subscriptions.retrieve', (id) => {
      if (!subscriptions[id]) throw new Error(`No such subscription: ${id}`);
      return subscriptions[id];
    }),
    update: record('subscriptions.update', (id, params) => ({...subscriptions[id], ...params})),
  },
  customers: {
    retrieve: record('customers.retrieve', (id) => ({id, email: 'client@example.com', metadata: {}})),
  },
  paymentIntents: {
    retrieve: record('paymentIntents.retrieve', (id) => ({
      id, metadata: {system: 'firebase', product: '21jours', email: 'client@example.com'},
    })),
  },
  prices: {
    retrieve: record('prices.retrieve', (id) => ({
      id, currency: 'chf', tax_behavior: 'inclusive', unit_amount: 3000, product: {tax_code: 'txcd_10000000'},
    })),
  },
  checkout: {sessions: {
    create: record('checkout.sessions.create', () => ({url: 'https://checkout.stripe.test/retry'})),
  }},
  billingPortal: {sessions: {
    create: record('billingPortal.sessions.create', () => ({url: 'https://portal.stripe.test/session'})),
  }},
};

function loadFunctions() {
  const originalLoad = Module._load;
  Module._load = function(request, ...rest) {
    if (request === 'stripe') return () => fakeStripe;
    if (request === 'firebase-admin/firestore') {
      return {
        FieldValue: adminFirestore.FieldValue,
        Timestamp: adminFirestore.Timestamp,
        getFirestore: () => firestore.db,
      };
    }
    return originalLoad.call(this, request, ...rest);
  };
  // Le remplacement reste actif : index.js charge `stripe` au moment de l'appel.
  return require('../../index.js');
}

Object.assign(process.env, ENV);
delete process.env.GOOGLE_SHEET_ID;

global.fetch = async (url, options) => {
  if (!String(url).startsWith('https://api.mailjet.com/')) {
    throw new Error(`Appel réseau inattendu dans un test : ${url}`);
  }
  if (mailjetDown) return new Response('{}', {status: 500});
  if (String(url).endsWith('/send')) {
    for (const message of JSON.parse(options.body).Messages) {
      emails.push({to: message.To[0].Email, subject: message.Subject, html: message.HTMLPart});
    }
  }
  // Fiche contact lue avant un email de relance : contact connu, non désinscrit.
  const contact = /\/contact\/([^/]+)$/.exec(String(url));
  const Data = contact ?
    [{Email: decodeURIComponent(contact[1]), IsExcludedFromCampaigns: false, IsSpamComplaining: false}] : [];
  return new Response(JSON.stringify({Messages: [{Status: 'success'}], Data}), {status: 200});
};

// Les journaux des fonctions noieraient le résultat des tests (DEBUG=1 pour les voir).
if (!process.env.DEBUG) console.log = console.warn = console.error = () => {};

const functions = loadFunctions();

/** Remet la base, Stripe et la boîte d'envoi à zéro avant un test. */
function reset({data = {}, stripeSubscriptions = {}, mailjetFails = false} = {}) {
  Object.assign(process.env, ENV);
  firestore.reset(data);
  subscriptions = stripeSubscriptions;
  mailjetDown = mailjetFails;
  stripeCalls.length = 0;
  emails.length = 0;
}

/** Envoie un événement au webhook, signé comme le fait Stripe. */
async function sendWebhook(type, object, {signature} = {}) {
  const payload = JSON.stringify({id: 'evt_1', object: 'event', type, data: {object}});
  const header = signature !== undefined ? signature :
    realStripe.webhooks.generateTestHeaderString({payload, secret: WEBHOOK_SECRET});
  const response = {statusCode: null, body: undefined};
  const res = {
    on: () => res,
    status(code) {
      response.statusCode = code;
      return res;
    },
    json(body) {
      response.body = body;
      return res;
    },
    send(body) {
      response.body = body;
      return res;
    },
  };
  await functions.webhookStripe(
      {method: 'POST', headers: {'stripe-signature': header}, rawBody: Buffer.from(payload)}, res);
  return response;
}

module.exports = {
  emails, reset, sendWebhook, stripeCalls, store: firestore.store,
  setSubscription: (id, subscription) => {
    subscriptions[id] = subscription;
  },
  runPendingSuspensions: () => functions.processPendingSuspensions.run({}),
};
