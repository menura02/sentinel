/**
 * GET /api/sites/:id/public  whether the site is on the public status page
 * PUT /api/sites/:id/public  body: { "enabled": true | false, "label"?: text, "position"?: 0–999 }
 */
import { json, parseId, readJson, withAccess } from '../../../../../../packages/core/http.js';
import { getPublicSite, setPublicSite, validatePublicInput } from '../../../../../../packages/core/public-status.js';

export const onRequestGet = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  const site = await getPublicSite(env.DB, id);
  return site ? json({ public: site }) : json({ error: 'not_found' }, 404);
});

export const onRequestPut = withAccess(async ({ request, env, params }) => {
  const id = parseId(params.id);
  const body = await readJson(request);
  if (!id || !body) return json({ error: 'bad_request' }, 400);
  const input = validatePublicInput(body);
  if (!input.ok) return json({ error: 'validation', fields: input.errors }, 422);
  const result = await setPublicSite(env.DB, id, input.value, Date.now());
  if (result === 'not_found') return json({ error: 'not_found' }, 404);
  if (result === 'too_many') return json({ error: 'validation', fields: { enabled: 'too_many' } }, 422);
  return json({ public: input.value });
});
