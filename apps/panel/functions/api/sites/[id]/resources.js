/**
 * GET  /api/sites/:id/resources  what the site's homepage loads, and what waits for review
 * POST /api/sites/:id/resources  body: { "action": "approve" | "ignore" | "watch", "items": [{ "kind": "script", "key": "…" }] }
 */
import { json, parseId, readJson, withAccess } from '../../../../../../packages/core/http.js';
import { listResources, MAX_REVIEW, RESOURCE_ACTIONS, reviewResources } from '../../../../../../packages/core/resources.js';

export const onRequestGet = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  return json({ resources: await listResources(env.DB, id) });
});

export const onRequestPost = withAccess(async ({ request, env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  const body = await readJson(request);
  const action = /** @type {any} */ (body?.action);
  const items = body?.items;
  const valid = Array.isArray(items) && items.length > 0 && items.length <= MAX_REVIEW
    && items.every((i) => typeof i?.kind === 'string' && typeof i?.key === 'string' && i.kind.length <= 20 && i.key.length <= 600);
  if (!valid || !RESOURCE_ACTIONS.includes(action)) return json({ error: 'bad_request' }, 400);
  const reviewed = await reviewResources(env.DB, id, items.map(({ kind, key }) => ({ kind, key })), action, Date.now());
  return reviewed ? json({ ok: true, reviewed }) : json({ error: 'not_found' }, 404);
});
