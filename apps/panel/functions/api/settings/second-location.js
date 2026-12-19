/**
 * GET /api/settings/second-location  { enabled }
 * PUT /api/settings/second-location  body: { "enabled": true | false }
 */
import { json, readJson, withAccess } from '../../../../../packages/core/http.js';
import { isEnabled, setEnabled } from '../../../../../packages/core/second-location.js';

export const onRequestGet = withAccess(async ({ env }) => json({ enabled: await isEnabled(env.DB) }));

export const onRequestPut = withAccess(async ({ request, env }) => {
  const body = await readJson(request);
  if (!body || typeof body.enabled !== 'boolean') return json({ error: 'bad_request' }, 400);
  await setEnabled(env.DB, body.enabled);
  return json({ enabled: body.enabled });
});
