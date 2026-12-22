/**
 * The stylesheet, chart code, texts and fonts that the customer page and the
 * public page share with the dashboard. The originals sit behind the
 * dashboard's own Access application, which visitors of those pages cannot
 * pass, so each page serves them from under its own path. The list is fixed
 * and none of these files holds data.
 */
const FILES = /^(?:styles\.css|charts\.js|i18n\/(?:tr|en)\.json|fonts\/[a-z-]+\.woff2)$/;

/**
 * @param {{ request: Request, env: { ASSETS: { fetch: (url: URL) => Promise<Response> } }, params: { path?: string | string[] } }} context
 * @returns {Promise<Response>}
 */
export async function serveSharedAsset({ request, env, params }) {
  const path = (Array.isArray(params.path) ? params.path : [params.path]).join('/');
  if (!FILES.test(path)) return notFound();
  const file = await env.ASSETS.fetch(new URL(`/${path}`, request.url));
  if (!file.ok) return notFound();
  return new Response(file.body, {
    headers: { 'Content-Type': file.headers.get('Content-Type') ?? 'application/octet-stream', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' },
  });
}

const notFound = () => new Response('not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
