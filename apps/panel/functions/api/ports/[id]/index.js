/**
 * PATCH  /api/ports/:id  body: { active: boolean }  pause or resume
 * DELETE /api/ports/:id
 */
import { json, parseId, readJson, withAccess } from '../../../../../../packages/core/http.js';
import { deletePortMonitor, setPortMonitorActive } from '../../../../../../packages/core/ports.js';

export const onRequestPatch = withAccess(async ({ request, env, params }) => {
  const id = parseId(params.id);
  const body = await readJson(request);
  if (!id || !body || typeof body.active !== 'boolean') return json({ error: 'bad_request' }, 400);
  return (await setPortMonitorActive(env.DB, id, body.active, Date.now())) ? json({ ok: true }) : json({ error: 'not_found' }, 404);
});

export const onRequestDelete = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  return (await deletePortMonitor(env.DB, id)) ? json({ ok: true }) : json({ error: 'not_found' }, 404);
});
