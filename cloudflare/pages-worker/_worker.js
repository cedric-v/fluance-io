// Cloudflare Pages "advanced mode" worker : négociation de contenu Markdown.
//
// Si un client (agent IA) demande `Accept: text/markdown` sur une page HTML,
// on sert le miroir Markdown généré au build (`<page>/index.md`, voir
// scripts/generate-markdown-mirror.mjs). Dans tous les autres cas, la requête
// est transmise telle quelle aux assets statiques.
//
// Les routes /api/* et /.well-known/* sont interceptées par le Worker
// `fluance-api-proxy` (zone routes), qui passe avant Pages : rien à faire ici.

export function prefersMarkdown(accept) {
  if (!accept) return false;
  let md = -1;
  let html = -1;
  for (const part of accept.split(',')) {
    const [type, ...params] = part.trim().toLowerCase().split(';');
    let q = 1;
    for (const p of params) {
      const m = p.trim().match(/^q=([0-9.]+)$/);
      if (m) q = Number(m[1]);
    }
    if (Number.isNaN(q)) q = 0;
    if (type === 'text/markdown') md = Math.max(md, q);
    else if (type === 'text/html' || type === 'application/xhtml+xml') html = Math.max(html, q);
  }
  // Markdown explicitement demandé, et au moins aussi bien classé que HTML.
  return md > 0 && md >= html;
}

export function markdownPathFor(pathname) {
  if (/\.[a-z0-9]+$/i.test(pathname)) return null; // fichier statique
  if (pathname.startsWith('/api/') || pathname.startsWith('/.well-known/')) return null;
  const base = pathname.endsWith('/') ? pathname : `${pathname}/`;
  return `${base}index.md`;
}

export default {
  async fetch(request, env) {
    if (request.method === 'GET' || request.method === 'HEAD') {
      const url = new URL(request.url);
      const mdPath = prefersMarkdown(request.headers.get('Accept'))
        ? markdownPathFor(url.pathname)
        : null;
      if (mdPath) {
        const asset = await env.ASSETS.fetch(new Request(new URL(mdPath, url), {method: request.method}));
        const type = asset.headers.get('Content-Type') || '';
        if (asset.status === 200 && !type.includes('text/html')) {
          const headers = new Headers();
          headers.set('Content-Type', 'text/markdown; charset=utf-8');
          headers.set('Vary', 'Accept');
          headers.set('Cache-Control', 'public, max-age=3600, must-revalidate');
          headers.set('Link', `<${url.origin}${url.pathname}>; rel="canonical"`);
          return new Response(asset.body, {status: 200, headers});
        }
      }
    }
    const response = await env.ASSETS.fetch(request);
    const type = response.headers.get('Content-Type') || '';
    if (type.includes('text/html')) {
      const headers = new Headers(response.headers);
      headers.append('Vary', 'Accept');
      return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
    }
    return response;
  },
};
