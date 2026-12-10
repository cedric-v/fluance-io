import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {prefersMarkdown, markdownPathFor} from './_worker.js';

test('prefersMarkdown', () => {
  assert.equal(prefersMarkdown('text/markdown'), true);
  assert.equal(prefersMarkdown('text/markdown, text/html;q=0.5'), true);
  assert.equal(prefersMarkdown('text/markdown;q=0.9, text/html'), false);
  assert.equal(prefersMarkdown('text/html,application/xhtml+xml,*/*;q=0.8'), false);
  assert.equal(prefersMarkdown('*/*'), false);
  assert.equal(prefersMarkdown(null), false);
  assert.equal(prefersMarkdown('text/markdown;q=0'), false);
});

test('markdownPathFor', () => {
  assert.equal(markdownPathFor('/fr/'), '/fr/index.md');
  assert.equal(markdownPathFor('/fr'), '/fr/index.md');
  assert.equal(markdownPathFor('/assets/app.js'), null);
  assert.equal(markdownPathFor('/api/courses'), null);
});

function env(files) {
  return {ASSETS: {fetch: async (req) => {
    const p = new URL(req.url).pathname;
    const f = files[p];
    if (!f) return new Response('nf', {status: 404, headers: {'Content-Type': 'text/html'}});
    return new Response(f.body, {headers: {'Content-Type': f.type}});
  }}};
}

test('serves markdown when requested', async () => {
  const e = env({'/fr/index.md': {body: '# Hi', type: 'text/markdown'}, '/fr/': {body: '<h1>Hi</h1>', type: 'text/html'}});
  const md = await worker.fetch(new Request('https://fluance.io/fr/', {headers: {Accept: 'text/markdown'}}), e);
  assert.equal(md.headers.get('Content-Type'), 'text/markdown; charset=utf-8');
  assert.equal(md.headers.get('Vary'), 'Accept');
  assert.equal(await md.text(), '# Hi');
  const html = await worker.fetch(new Request('https://fluance.io/fr/', {headers: {Accept: 'text/html'}}), e);
  assert.match(html.headers.get('Content-Type'), /text\/html/);
  assert.match(html.headers.get('Vary'), /Accept/);
});

test('falls back to HTML when no markdown mirror', async () => {
  const e = env({'/x/': {body: '<p>x</p>', type: 'text/html'}});
  const r = await worker.fetch(new Request('https://fluance.io/x/', {headers: {Accept: 'text/markdown'}}), e);
  assert.match(r.headers.get('Content-Type'), /text\/html/);
});
