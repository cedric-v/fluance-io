#!/usr/bin/env node
/**
 * Génère, après le build Eleventy :
 *  - un miroir Markdown `<page>/index.md` pour chaque page du sitemap
 *    (servi par cloudflare/pages-worker/_worker.js via `Accept: text/markdown`) ;
 *  - `llms-full.txt` : le contenu de toutes ces pages en un seul fichier ;
 *  - `_worker.js` (copie du Worker Pages de négociation de contenu).
 */
import {readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parse} from 'parse5';
import {adapter as treeAdapter} from 'parse5-htmlparser2-tree-adapter';
import {selectAll, selectOne} from 'css-select';
import {removeElement, textContent} from 'domutils';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const site = resolve(root, '_site');
const ORIGIN = 'https://fluance.io';
// Pages légales : miroir Markdown oui, mais pas dans llms-full.txt
const FULL_EXCLUDE = new Set(['/cgv/', '/mentions-legales/']);

const sitemap = readFileSync(resolve(site, 'sitemap.xml'), 'utf8');
const paths = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)]
  .map((m) => new URL(m[1]).pathname)
  .filter((p) => p.endsWith('/'));

const DROP = 'script,style,svg,noscript,iframe,form,button,nav,video,audio,canvas,template,[aria-hidden="true"],[hidden],.sr-only,[data-no-markdown]';

function clean(s) {
  return s.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').trim();
}

function toMd(node, ctx = {}) {
  const out = [];
  const walk = (el, c) => {
    if (el.type === 'text') { out.push(el.data.replace(/\s+/g, ' ')); return; }
    if (el.type !== 'tag') return;
    const tag = el.name;
    const kids = (cc = c) => el.children.forEach((k) => walk(k, cc));
    const inner = (cc = c) => { const save = out.length; kids(cc); return out.splice(save).join(''); };
    if (/^h[1-6]$/.test(tag)) {
      if (c.inLink) { out.push(` **${clean(inner())}** `); return; }
      out.push(`\n\n${'#'.repeat(Number(tag[1]))} ${clean(inner())}\n\n`); return;
    }
    switch (tag) {
      case 'p': case 'section': case 'article': case 'div': case 'header': case 'figure': case 'figcaption': case 'details': case 'summary':
        if (c.inLink) { out.push(' '); kids(); out.push(' '); return; }
        out.push('\n\n'); kids(); out.push('\n\n'); return;
      case 'br': out.push(c.inLink ? ' ' : '\n'); return;
      case 'hr': out.push('\n\n---\n\n'); return;
      case 'strong': case 'b': { const t = clean(inner()); if (t) out.push(`**${t}**`); return; }
      case 'em': case 'i': { const t = clean(inner()); if (t) out.push(`*${t}*`); return; }
      case 'a': {
        const t = clean(inner({inLink: true})).replace(/\s+/g, ' '); let href = el.attribs.href || '';
        if (!t) return;
        if (!href || href.startsWith('#') || href.startsWith('javascript:')) { out.push(t); return; }
        try { href = new URL(href, ORIGIN).href; } catch { /* keep */ }
        out.push(`[${t}](${href})`);
        if (selectOne('h1,h2,h3,h4,h5,h6,p,div', el.children)) out.push('\n\n');
        return;
      }
      case 'img': {
        const alt = clean(el.attribs.alt || ''); const src = el.attribs.src || '';
        if (alt && src && !src.startsWith('data:')) out.push(`![${alt}](${new URL(src, ORIGIN).href})`);
        return;
      }
      case 'ul': case 'ol': {
        out.push('\n\n'); let i = 0;
        el.children.filter((k) => k.name === 'li').forEach((li) => {
          i += 1;
          const t = clean((() => { const save = out.length; li.children.forEach((k) => walk(k, {})); return out.splice(save).join(''); })());
          const txt = t.replace(/^[•·▪‣◦-]\s*/, '').replace(/\n+/g, ' ');
          if (txt) out.push(`${tag === 'ol' ? `${i}.` : '-'} ${txt}\n`);
        });
        out.push('\n'); return;
      }
      case 'blockquote': { const t = clean(inner()); if (t) out.push(`\n\n${t.split('\n').map((l) => `> ${l}`).join('\n')}\n\n`); return; }
      case 'table': {
        out.push('\n\n');
        selectAll('tr', el.children).forEach((tr) => {
          const cells = tr.children.filter((k) => k.name === 'th' || k.name === 'td').map((td) => clean(textContent(td)).replace(/\|/g, '/'));
          if (cells.length) out.push(`| ${cells.join(' | ')} |\n`);
        });
        out.push('\n'); return;
      }
      default: kids();
    }
  };
  walk(node, ctx);
  return out.join('');
}

function pageToMarkdown(html, path) {
  const doc = parse(html, {treeAdapter});
  const title = clean(textContent(selectOne('title', doc) ?? [])) || path;
  const desc = clean(selectOne('meta[name="description"]', doc)?.attribs.content || '');
  const main = selectOne('main', doc);
  if (!main) throw new Error(`<main> introuvable dans ${path}`);
  selectAll(DROP, main.children).forEach((el) => removeElement(el));
  let body = toMd(main)
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!/^# /.test(body)) body = `# ${title}\n\n${body}`;
  const head = `${body.split('\n')[0]}\n\n> ${desc || title}\n> Source : ${ORIGIN}${path}\n`;
  return `${head}\n${body.split('\n').slice(1).join('\n').trim()}\n`;
}

const full = [];
let n = 0;
for (const p of paths) {
  const file = resolve(site, `.${p}index.html`);
  if (!existsSync(file)) { console.warn(`⚠️  pas de HTML pour ${p}`); continue; }
  const md = pageToMarkdown(readFileSync(file, 'utf8'), p);
  const out = resolve(site, `.${p}index.md`);
  mkdirSync(dirname(out), {recursive: true});
  writeFileSync(out, md, 'utf8');
  n += 1;
  if (!FULL_EXCLUDE.has(p)) full.push(md);
}

writeFileSync(
  resolve(site, 'llms-full.txt'),
  `# Fluance — contenu complet\n\n> Contenu des pages publiques de ${ORIGIN} (FR et EN) en Markdown, pour les LLM. Index court : ${ORIGIN}/llms.txt\n\n---\n\n${full.join('\n\n---\n\n')}`,
  'utf8',
);
copyFileSync(resolve(root, 'cloudflare/pages-worker/_worker.js'), resolve(site, '_worker.js'));
console.log(`✅ ${n} miroirs Markdown, llms-full.txt (${full.length} pages), _worker.js`);
