/**
 * GET /api/sites/:id/grades  the daily security grade of the last 90 days
 */
import { json, parseId, withAccess } from '../../../../../../packages/core/http.js';
import { listGrades } from '../../../../../../packages/core/incident-history.js';

export const onRequestGet = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  return json(await listGrades(env.DB, id, Date.now()));
});
