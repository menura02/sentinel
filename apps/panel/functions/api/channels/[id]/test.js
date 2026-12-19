/**
 * POST /api/channels/:id/test: sends a test notification to one channel.
 * The cron worker does the sending, so the bot token and channel secrets live
 * only in the worker. The response carries only ok and a short error code.
 */
import { verifyAccess } from '../../../../../../packages/core/access.js';

/** @type {PagesFunction<{ WORKER: Fetcher, ACCESS_TEAM_DOMAIN?: string, ACCESS_AUD?: string }>} */
export async function onRequestPost(context) {
  // The middleware already checked the login; checking here too keeps this
  // handler safe if it is ever mounted without the middleware.
  const auth = await verifyAccess(context.request, context.env);
  if (!auth.ok) return json({ error: 'unauthorized' }, 401);

  const id = String(context.params.id ?? '');
  if (!/^\d{1,10}$/.test(id)) return json({ error: 'bad_request' }, 400);

  let response;
  try {
    response = await context.env.WORKER.fetch(`https://sentinel-worker/channels/${id}/test`, { method: 'POST' });
  } catch {
    return json({ ok: false, error: 'worker_unavailable' }, 502);
  }
  /** @type {{ ok?: boolean, error?: string }} */
  const result = await response.json().catch(() => ({}));
  const body = result.ok === true ? { ok: true } : { ok: false, error: safeCode(result.error) };
  return json(body, response.status === 404 ? 404 : 200);
}

/** @param {unknown} code */
function safeCode(code) {
  return typeof code === 'string' && /^[a-z0-9_]{1,40}$/.test(code) ? code : 'unknown_error';
}

/**
 * @param {unknown} body
 * @param {number} status
 */
function json(body, status) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}
