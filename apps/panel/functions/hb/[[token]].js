/**
 * Heartbeat endpoint: GET, POST or HEAD /hb/<token> (success) or /hb/<token>/fail.
 * Outside Cloudflare Access, like the public page in /durum. It accepts no request body, reveals
 * nothing about whether a token exists beyond the status code, and ignores
 * success pings that come faster than every 10 seconds.
 */
import { recordPing } from '../../../../packages/core/heartbeats.js';

/** @type {PagesFunction<{ DB: D1Database }>} */
export async function onRequest({ request, env, params }) {
  if (!['GET', 'POST', 'HEAD'].includes(request.method)) return text('method not allowed', 405, { Allow: 'GET, POST, HEAD' });
  if (await hasBody(request)) return text('no body accepted', 413);

  const parts = Array.isArray(params.token) ? params.token : [params.token].filter(Boolean);
  const [token, action] = parts;
  if (!token || parts.length > 2 || (action !== undefined && action !== 'fail')) return text('not found', 404);

  const result = await recordPing(env.DB, String(token), action === 'fail' ? 'fail' : 'ok', Date.now());
  if (result === 'not_found') return text('not found', 404);
  if (result === 'too_soon') return text('too many requests', 429, { 'Retry-After': '10' });
  return text('OK', 200);
}

/**
 * True when the request carries a body, judged by its headers or by reading at
 * most one chunk (never the whole body).
 * @param {Request} request
 */
async function hasBody(request) {
  const length = request.headers.get('content-length');
  if (length !== null && length !== '0') return true;
  if (request.headers.has('transfer-encoding')) return true;
  if (!request.body) return false;
  const reader = request.body.getReader();
  const { value } = await reader.read();
  await reader.cancel().catch(() => {});
  return Boolean(value && value.byteLength > 0);
}

/**
 * @param {string} body
 * @param {number} status
 * @param {Record<string, string>} [extra]
 */
function text(body, status, extra = {}) {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...extra },
  });
}
