/**
 * DELETE /api/heartbeats/:id
 */
import { deleteHeartbeat } from '../../../../../../packages/core/heartbeats.js';
import { json, parseId, withAccess } from '../../../../../../packages/core/http.js';

export const onRequestDelete = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  return (await deleteHeartbeat(env.DB, id)) ? json({ ok: true }) : json({ error: 'not_found' }, 404);
});
