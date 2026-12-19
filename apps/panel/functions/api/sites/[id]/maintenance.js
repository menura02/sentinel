/**
 * PUT /api/sites/:id/maintenance  body: { "enabled": true | false }
 * Turns maintenance mode on or off. The site keeps being checked, but no
 * alerts are sent for it while maintenance is on.
 */
import { setMaintenance } from '../../../../../../packages/core/db.js';
import { json, parseId, readJson, withAccess } from '../../../../../../packages/core/http.js';

export const onRequestPut = withAccess(async ({ request, env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  const body = await readJson(request);
  if (!body || typeof body.enabled !== 'boolean') return json({ error: 'bad_request' }, 400);
  const found = await setMaintenance(env.DB, id, body.enabled, Date.now());
  return found ? json({ ok: true, maintenance: body.enabled }) : json({ error: 'not_found' }, 404);
});
