/**
 * PUT    /api/customers/:id  body: { "site_ids": [1, 2] }
 * DELETE /api/customers/:id
 */
import { deleteCustomer, setCustomerSites, validateSiteIds } from '../../../../../../packages/core/customers.js';
import { json, parseId, readJson, withAccess } from '../../../../../../packages/core/http.js';

export const onRequestPut = withAccess(async ({ request, env, params }) => {
  const id = parseId(params.id);
  const body = await readJson(request);
  const siteIds = validateSiteIds(body?.site_ids);
  if (!id || !siteIds) return json({ error: 'bad_request' }, 400);
  const result = await setCustomerSites(env.DB, id, siteIds);
  if (result === 'not_found') return json({ error: 'not_found' }, 404);
  if (result === 'unknown_site') return json({ error: 'validation', fields: { site_ids: 'invalid' } }, 422);
  return json({ ok: true });
});

export const onRequestDelete = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  return (await deleteCustomer(env.DB, id)) ? json({ ok: true }) : json({ error: 'not_found' }, 404);
});
