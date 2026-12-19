/**
 * POST /api/channels/:id/test: sends a test notification to one channel.
 * The cron worker does the sending, so the bot token and channel secrets live
 * only in the worker. The response carries only ok and a short error code.
 */
import { json, parseId, withAccess } from '../../../../../../packages/core/http.js';

export const onRequestPost = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);

  let response;
  try {
    response = await env.WORKER.fetch(`https://sentinel-worker/channels/${id}/test`, { method: 'POST' });
  } catch {
    return json({ ok: false, error: 'worker_unavailable' }, 502);
  }
  /** @type {{ ok?: boolean, error?: string }} */
  const result = await response.json().catch(() => ({}));
  const body = result.ok === true ? { ok: true } : { ok: false, error: safeCode(result.error) };
  return json(body, response.status === 404 ? 404 : 200);
});

/** @param {unknown} code */
function safeCode(code) {
  return typeof code === 'string' && /^[a-z0-9_]{1,40}$/.test(code) ? code : 'unknown_error';
}
