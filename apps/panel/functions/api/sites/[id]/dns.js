/**
 * GET  /api/sites/:id/dns  the site's DNS records (approved and pending)
 * POST /api/sites/:id/dns  body: { "type": "A", "value": "192.0.2.1", "action": "approve" | "remove" }
 */
import { listDnsRecords, reviewDnsRecord } from '../../../../../../packages/core/dns.js';
import { json, parseId, readJson, withAccess } from '../../../../../../packages/core/http.js';

const TYPES = new Set(['A', 'AAAA', 'NS', 'MX']);

export const onRequestGet = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  return json({ records: await listDnsRecords(env.DB, id) });
});

export const onRequestPost = withAccess(async ({ request, env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  const body = await readJson(request);
  const type = body?.type;
  const value = typeof body?.value === 'string' ? body.value : '';
  const action = body?.action;
  if (!TYPES.has(type) || !value || value.length > 300 || (action !== 'approve' && action !== 'remove')) return json({ error: 'bad_request' }, 400);
  const found = await reviewDnsRecord(env.DB, id, type, value, action, Date.now());
  return found ? json({ ok: true }) : json({ error: 'not_found' }, 404);
});
