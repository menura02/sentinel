/**
 * GET  /api/sites  list sites with their latest state
 * POST /api/sites  add a site
 */
import { json, readJson, withAccess } from '../../../../../packages/core/http.js';
import { createSite, listSites, validateSiteInput } from '../../../../../packages/core/sites.js';

export const onRequestGet = withAccess(async ({ env }) => json({ sites: await listSites(env.DB) }));

export const onRequestPost = withAccess(async ({ request, env }) => {
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_request' }, 400);
  const input = validateSiteInput(body);
  if (!input.ok) return json({ error: 'validation', fields: input.errors }, 422);
  return json({ site: await createSite(env.DB, input.value, Date.now()) }, 201);
});
