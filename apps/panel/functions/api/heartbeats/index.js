/**
 * GET  /api/heartbeats  list heartbeats (never tokens or hashes)
 * POST /api/heartbeats  create one; the response carries the token once
 */
import { createHeartbeat, listHeartbeats, validateHeartbeatInput } from '../../../../../packages/core/heartbeats.js';
import { json, readJson, withAccess } from '../../../../../packages/core/http.js';

export const onRequestGet = withAccess(async ({ env }) => json({ heartbeats: await listHeartbeats(env.DB, Date.now()) }));

export const onRequestPost = withAccess(async ({ request, env }) => {
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_request' }, 400);
  const input = validateHeartbeatInput(body);
  if (!input.ok) return json({ error: 'validation', fields: input.errors }, 422);
  return json(await createHeartbeat(env.DB, input.value, Date.now()), 201);
});
