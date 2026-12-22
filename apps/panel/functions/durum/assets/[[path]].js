/**
 * GET /durum/assets/<file>  the stylesheet, chart code, texts and fonts the
 * public status page shares with the dashboard. The originals sit behind
 * Cloudflare Access; serving a fixed list of them from here means only /durum
 * has to be open. None of these files holds data.
 */
const FILES = /^(?:styles\.css|charts\.js|i18n\/(?:tr|en)\.json|fonts\/[a-z-]+\.woff2)$/;

/** @type {PagesFunction<{ ASSETS: { fetch: typeof fetch } }>} */
export async function onRequestGet({ request, env, params }) {
  const path = (Array.isArray(params.path) ? params.path : [params.path]).join('/');
  if (!FILES.test(path)) return notFound();
  const file = await env.ASSETS.fetch(new URL(`/${path}`, request.url));
  if (!file.ok) return notFound();
  return new Response(file.body, {
    headers: { 'Content-Type': file.headers.get('Content-Type') ?? 'application/octet-stream', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' },
  });
}

const notFound = () => new Response('not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
