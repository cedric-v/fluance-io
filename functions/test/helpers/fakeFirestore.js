'use strict';

/**
 * Fausse base Firestore en mémoire pour tester `index.js` sans émulateur.
 *
 * Chaque écriture passe d'abord par le VRAI SDK (un batch jamais envoyé) : les
 * données que Firestore refuserait en production (ex. `serverTimestamp()` dans
 * un tableau, valeur `undefined`) sont donc refusées ici aussi.
 */

const {Firestore, FieldValue, Timestamp} = require('firebase-admin/firestore');

const validator = new Firestore({projectId: 'test'});

/** Remplace les `serverTimestamp()` par une date, comme le fait le serveur. */
function resolveSentinels(value) {
  if (value instanceof FieldValue) {
    if (value.isEqual(FieldValue.serverTimestamp())) return Timestamp.now();
    throw new Error('fakeFirestore : seule la sentinelle serverTimestamp() est gérée');
  }
  if (Array.isArray(value)) return value.map(resolveSentinels);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveSentinels(v)]));
  }
  return value instanceof Date ? Timestamp.fromDate(value) : value;
}

function comparable(value) {
  if (value instanceof Date) return value.getTime();
  return value && typeof value.toMillis === 'function' ? value.toMillis() : value;
}

const OPERATORS = {
  '==': (a, b) => a === b,
  '<=': (a, b) => a !== undefined && a <= b,
  'in': (a, b) => b.includes(a),
};

/**
 * @param {Object<string, Object<string, Object>>} seed collections -> documents
 */
function createFakeFirestore(seed = {}) {
  const store = {};
  let autoId = 0;

  function reset(data = {}) {
    for (const name of Object.keys(store)) delete store[name];
    for (const [name, docs] of Object.entries(data)) {
      store[name] = Object.fromEntries(
          Object.entries(docs).map(([id, doc]) => [id, resolveSentinels(doc)]));
    }
  }

  function snapshot(ref) {
    const data = (store[ref.parentName] || {})[ref.id];
    return {id: ref.id, ref, exists: data !== undefined, data: () => (data === undefined ? undefined : {...data})};
  }

  function docRef(name, id) {
    const realRef = validator.collection(name).doc(id);
    const ref = {
      id,
      parentName: name,
      get: async () => snapshot(ref),
      set: async (data, options = {}) => {
        validator.batch().set(realRef, data, options);
        const previous = options.merge ? (store[name] || {})[id] : {};
        store[name] = {...store[name], [id]: {...previous, ...resolveSentinels(data)}};
      },
      update: async (data) => {
        validator.batch().update(realRef, data);
        if (!snapshot(ref).exists) throw new Error(`NOT_FOUND: ${name}/${id}`);
        store[name][id] = {...store[name][id], ...resolveSentinels(data)};
      },
      create: async (data) => {
        validator.batch().create(realRef, data);
        if (snapshot(ref).exists) throw new Error(`ALREADY_EXISTS: ${name}/${id}`);
        store[name] = {...store[name], [id]: resolveSentinels(data)};
      },
    };
    return ref;
  }

  function query(name, filters = [], max = Infinity) {
    return {
      where: (field, op, value) => {
        if (!OPERATORS[op]) throw new Error(`fakeFirestore : opérateur non géré ${op}`);
        return query(name, [...filters, {field, op, value: comparable(value)}], max);
      },
      limit: (n) => query(name, filters, n),
      get: async () => {
        const docs = Object.keys(store[name] || {})
            .map((id) => snapshot(docRef(name, id)))
            .filter((doc) => filters.every(({field, op, value}) =>
              OPERATORS[op](comparable(doc.data()[field]), value)))
            .slice(0, max);
        return {docs, size: docs.length, empty: docs.length === 0};
      },
    };
  }

  function collection(name) {
    return {
      ...query(name),
      doc: (id) => docRef(name, id || `auto_${++autoId}`),
      add: async (data) => {
        const ref = docRef(name, `auto_${++autoId}`);
        await ref.set(data);
        return ref;
      },
    };
  }

  const db = {
    collection,
    // Écritures appliquées à la fin, seulement si la fonction réussit.
    runTransaction: async (fn) => {
      const writes = [];
      const result = await fn({
        get: (ref) => ref.get(),
        set: (...args) => writes.push(['set', ...args]),
        update: (...args) => writes.push(['update', ...args]),
        create: (...args) => writes.push(['create', ...args]),
      });
      for (const [method, ref, ...args] of writes) await ref[method](...args);
      return result;
    },
  };

  reset(seed);
  return {db, store, reset};
}

module.exports = {createFakeFirestore};
