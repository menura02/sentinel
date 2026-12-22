/**
 * GET /api/sites/:id/libraries  JavaScript libraries on the site's homepage and their known vulnerabilities
 */
import { json, parseId, withAccess } from '../../../../../../packages/core/http.js';
import { listLibraries } from '../../../../../../packages/core/libraries.js';

export const onRequestGet = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  return json(await listLibraries(env.DB, id));
});
