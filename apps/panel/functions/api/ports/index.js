/**
 * GET  /api/ports  list TCP port monitors
 * POST /api/ports  body: { name, host, port, tls?, interval_min? }
 */
import { json, readJson, withAccess } from '../../../../../packages/core/http.js';
import { createPortMonitor, listPortMonitors, validatePortInput } from '../../../../../packages/core/ports.js';

export const onRequestGet = withAccess(async ({ env }) => json({ ports: await listPortMonitors(env.DB) }));

export const onRequestPost = withAccess(async ({ request, env }) => {
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_request' }, 400);
  const input = validatePortInput(body);
  if (!input.ok) return json({ error: 'validation', fields: input.errors }, 422);
  return json({ port: await createPortMonitor(env.DB, input.value, Date.now()) }, 201);
});
