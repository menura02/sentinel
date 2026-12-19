/**
 * GET  /api/sites/:id/certs  certificate issuers and subdomains seen in CT logs
 * POST /api/sites/:id/certs  body: { "kind": "issuer" | "subdomain", "value": "...", "action": "approve" | "remove" }
 */
import { listCertBaseline, reviewCertEntry } from '../../../../../../packages/core/certs.js';
import { json, parseId, readJson, withAccess } from '../../../../../../packages/core/http.js';

export const onRequestGet = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  return json({ entries: await listCertBaseline(env.DB, id) });
});

export const onRequestPost = withAccess(async ({ request, env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  const body = await readJson(request);
  const kind = body?.kind;
  const value = typeof body?.value === 'string' ? body.value : '';
  const action = body?.action;
  if ((kind !== 'issuer' && kind !== 'subdomain') || !value || value.length > 253) return json({ error: 'bad_request' }, 400);
  if (action !== 'remove' && !(action === 'approve' && kind === 'issuer')) return json({ error: 'bad_request' }, 400);
  const found = await reviewCertEntry(env.DB, id, kind, value, action, Date.now());
  return found ? json({ ok: true }) : json({ error: 'not_found' }, 404);
});
