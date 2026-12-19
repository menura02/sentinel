/**
 * GET  /api/sites/:id/scripts  the site's script and iframe domains (approved and pending)
 * POST /api/sites/:id/scripts  body: { "domain": "cdn.example.com", "action": "approve" | "remove" }
 */
import { json, parseId, readJson, withAccess } from '../../../../../../packages/core/http.js';
import { listScriptDomains, reviewScriptDomain } from '../../../../../../packages/core/scripts.js';

export const onRequestGet = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  return json({ domains: await listScriptDomains(env.DB, id) });
});

export const onRequestPost = withAccess(async ({ request, env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  const body = await readJson(request);
  const domain = typeof body?.domain === 'string' ? body.domain.trim().toLowerCase() : '';
  const action = body?.action;
  if (!domain || domain.length > 253 || (action !== 'approve' && action !== 'remove')) return json({ error: 'bad_request' }, 400);
  const found = await reviewScriptDomain(env.DB, id, domain, action, Date.now());
  return found ? json({ ok: true }) : json({ error: 'not_found' }, 404);
});
