'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const LOGIC = pathToFileURL(path.join(ROOT, 'src/assets/js/practice-logic.mjs')).href;
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/_data/practices.json'), 'utf8'));

test('escapeHtml neutralise le HTML et gère les valeurs vides', async () => {
  const {escapeHtml} = await import(LOGIC);
  assert.equal(escapeHtml('<b>"a" & \'b\'</b>'), '&lt;b&gt;&quot;a&quot; &amp; &#39;b&#39;&lt;/b&gt;');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml(12), '12');
});

test('recommendationsFor : filtre par besoin et droits, trie, limite à 3', async () => {
  const {recommendationsFor} = await import(LOGIC);
  const mini = {practices: [
    {id: 'a', source: 'free', needs: ['calme'], priority: 5, durationMin: 5},
    {id: 'b', source: 'protected', contentId: 'c-b', needs: ['calme'], priority: 20, durationMin: 8},
    {id: 'c', source: 'protected', contentId: 'c-c', needs: ['calme'], priority: 20, durationMin: 3},
    {id: 'd', source: 'protected', contentId: 'c-d', needs: ['calme'], priority: 1, durationMin: 3},
    {id: 'e', source: 'protected', contentId: 'c-e', needs: ['calme'], priority: 1, durationMin: 3},
    {id: 'f', source: 'free', needs: ['tendu'], priority: 99, durationMin: 1},
    {id: 'g', source: 'inconnue', needs: ['calme'], priority: 99},
  ]};
  // Sans droits : seule la pratique gratuite du bon besoin
  assert.deepEqual(recommendationsFor(mini, 'calme', new Map()).map((p) => p.id), ['a']);
  // Avec droits : priorité décroissante puis durée croissante, 3 maximum, source inconnue exclue
  const all = new Map(['c-b', 'c-c', 'c-d', 'c-e'].map((id) => [id, id]));
  assert.deepEqual(recommendationsFor(mini, 'calme', all).map((p) => p.id), ['c', 'b', 'a']);
  assert.deepEqual(recommendationsFor(mini, 'inexistant', all), []);
  assert.deepEqual(recommendationsFor({}, 'calme', all), []);
});

test('recommendationsFor : un doublon gratuit est masqué si la pratique premium est accessible', async () => {
  const {recommendationsFor} = await import(LOGIC);
  const mini = {practices: [
    {id: 'free-x', source: 'free', duplicateOf: 'prem-x', needs: ['calme'], priority: 20},
    {id: 'prem-x', source: 'protected', contentId: 'prem-x', needs: ['calme'], priority: 10},
  ]};
  assert.deepEqual(recommendationsFor(mini, 'calme', new Map()).map((p) => p.id), ['free-x']);
  assert.deepEqual(recommendationsFor(mini, 'calme', new Map([['prem-x', 'X']])).map((p) => p.id), ['prem-x']);
});

test('catalogue réel : chaque besoin a au moins une pratique gratuite (visiteur sans abonnement)', async () => {
  const {recommendationsFor} = await import(LOGIC);
  for (const need of catalog.needs) {
    const recs = recommendationsFor(catalog, need.id, new Map());
    assert.ok(recs.length > 0, `besoin « ${need.id} » sans pratique gratuite`);
    assert.ok(need.label.fr && need.label.en, `libellés manquants pour ${need.id}`);
  }
});

test('catalogue réel : entrées cohérentes (ids uniques, vidéo ou contenu protégé, durée)', () => {
  const ids = new Set();
  for (const p of catalog.practices) {
    assert.ok(!ids.has(p.id), `id en double : ${p.id}`);
    ids.add(p.id);
    assert.ok(['free', 'protected'].includes(p.source), `source inconnue : ${p.id}`);
    if (p.source === 'free') assert.match(p.embedUrl || '', /^https:\/\//, `embedUrl manquant : ${p.id}`);
    if (p.source === 'protected') assert.ok(p.contentId, `contentId manquant : ${p.id}`);
    assert.ok(p.durationMin > 0, `durée manquante : ${p.id}`);
    for (const n of p.needs || []) assert.ok(catalog.needs.some((x) => x.id === n), `besoin inconnu ${n} (${p.id})`);
    if (p.duplicateOf) {
      assert.ok(catalog.practices.some((x) => x.id === p.duplicateOf || x.contentId === p.duplicateOf),
          `duplicateOf introuvable : ${p.id}`);
    }
  }
});

test('textes français de l\'app : vouvoiement uniquement', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/assets/js/practice-companion.mjs'), 'utf8');
  const fr = src.slice(src.indexOf('    fr: {'), src.indexOf('    en: {'));
  const page = fs.readFileSync(path.join(ROOT, 'src/fr/ma-pratique.njk'), 'utf8');
  // Mots entiers, accents compris (sinon « prête » contiendrait « te »).
  const tu = /(?<![\p{L}-])(tu|toi|ton|ta|tes|te)(?![\p{L}])|-tu(?![\p{L}])/iu;
  for (const [label, text] of [['practice-companion.mjs', fr], ['ma-pratique.njk', page]]) {
    const hits = text.split('\n').filter((line) => tu.test(line.replace(/https?:\/\/\S+/g, '')));
    assert.deepEqual(hits, [], `tutoiement dans ${label}`);
  }
});
