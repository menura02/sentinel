/**
 * DELETE /api/integrations/:id
 */
import { json, parseId, withAccess } from '../../../../../../packages/core/http.js';
import { deleteIntegration } from '../../../../../../packages/core/integrations/index.js';

export const onRequestDelete = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  return (await deleteIntegration(env.DB, id)) ? json({ ok: true }) : json({ error: 'not_found' }, 404);
});
