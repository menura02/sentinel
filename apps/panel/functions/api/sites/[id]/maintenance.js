/**
 * PUT /api/sites/:id/maintenance  body: { "enabled": true | false }
 * Turns maintenance mode on or off. The site keeps being checked, but no
 * alerts are sent for it while maintenance is on.
 */
import { verifyAccess } from '../../../../../../packages/core/access.js';
import { setMaintenance } from '../../../../../../packages/core/db.js';

/** @type {PagesFunction<{ DB: D1Database, ACCESS_TEAM_DOMAIN?: string, ACCESS_AUD?: string }>} */
export async function onRequestPut(context) {
  const auth = await verifyAccess(context.request, context.env);
  if (!auth.ok) return json({ error: 'unauthorized' }, 401);

  const id = String(context.params.id ?? '');
  if (!/^\d{1,10}$/.test(id)) return json({ error: 'bad_request' }, 400);

  /** @type {unknown} */
  let body;
  try {
    body = await context.request.json();
  } catch {
    return json({ error: 'bad_request' }, 400);
  }
  if (!body || typeof body !== 'object' || typeof (/** @type {any} */ (body).enabled) !== 'boolean') {
    return json({ error: 'bad_request' }, 400);
  }
  const enabled = /** @type {{ enabled: boolean }} */ (body).enabled;

  const found = await setMaintenance(context.env.DB, Number(id), enabled, Date.now());
  if (!found) return json({ error: 'not_found' }, 404);
  return json({ ok: true, maintenance: enabled }, 200);
}

/**
 * @param {unknown} body
 * @param {number} status
 */
function json(body, status) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}
