/**
 * GET /api/sites/:id/share  what customers may see for this site
 * PUT /api/sites/:id/share  body: any of { response, incidents, ssl, domain, grade, findings, report } as booleans
 */
import { getShare, setShare, validateShareInput } from '../../../../../../packages/core/customers.js';
import { json, parseId, readJson, withAccess } from '../../../../../../packages/core/http.js';

export const onRequestGet = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  if (!(await env.DB.prepare('SELECT id FROM sites WHERE id = ?1').bind(id).first())) return json({ error: 'not_found' }, 404);
  return json({ share: await getShare(env.DB, id) });
});

export const onRequestPut = withAccess(async ({ request, env, params }) => {
  const id = parseId(params.id);
  const body = await readJson(request);
  const input = body ? validateShareInput(body) : { ok: false };
  if (!id || !input.ok) return json({ error: 'bad_request' }, 400);
  const share = await setShare(env.DB, id, input.value);
  return share ? json({ share }) : json({ error: 'not_found' }, 404);
});
