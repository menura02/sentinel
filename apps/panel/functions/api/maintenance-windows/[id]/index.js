/**
 * DELETE /api/maintenance-windows/:id
 */
import { json, parseId, withAccess } from '../../../../../../packages/core/http.js';
import { deleteWindow } from '../../../../../../packages/core/maintenance.js';

export const onRequestDelete = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  return (await deleteWindow(env.DB, id)) ? json({ ok: true }) : json({ error: 'not_found' }, 404);
});
