/**
 * PUT    /api/sites/:id  edit, pause or resume a site (partial update)
 * DELETE /api/sites/:id  remove a site with its history
 */
import { json, parseId, readJson, withAccess } from '../../../../../../packages/core/http.js';
import { resolvesPrivately } from '../../../../../../packages/core/net/dns-guard.js';
import { deleteSite, updateSite, validateSiteInput } from '../../../../../../packages/core/sites.js';

export const onRequestPut = withAccess(async ({ request, env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_request' }, 400);
  const input = validateSiteInput(body, { partial: true });
  if (!input.ok) return json({ error: 'validation', fields: input.errors }, 422);
  if (input.value.url && (await resolvesPrivately(input.value.url))) return json({ error: 'validation', fields: { url: 'private_address' } }, 422);
  if (Object.keys(input.value).length === 0) return json({ error: 'bad_request' }, 400);
  const site = await updateSite(env.DB, id, input.value, Date.now());
  return site ? json({ site }) : json({ error: 'not_found' }, 404);
});

export const onRequestDelete = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  return (await deleteSite(env.DB, id)) ? json({ ok: true }) : json({ error: 'not_found' }, 404);
});
