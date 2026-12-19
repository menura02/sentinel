/**
 * GET  /api/maintenance-windows  list scheduled maintenance windows
 * POST /api/maintenance-windows  body: { site_id: number | null, starts_at, ends_at, repeat?: 'none' | 'daily' | 'weekly', note? }
 *      Times are epoch milliseconds. site_id null means every site.
 */
import { json, readJson, withAccess } from '../../../../../packages/core/http.js';
import { createWindow, listWindows, validateWindowInput } from '../../../../../packages/core/maintenance.js';

export const onRequestGet = withAccess(async ({ env }) => json({ windows: await listWindows(env.DB, Date.now()) }));

export const onRequestPost = withAccess(async ({ request, env }) => {
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_request' }, 400);
  const now = Date.now();
  const input = validateWindowInput(body, now);
  if (!input.ok) return json({ error: 'validation', fields: input.errors }, 422);
  const window = await createWindow(env.DB, input.value, now);
  if (!window) return json({ error: 'validation', fields: { site_id: 'not_found' } }, 422);
  return json({ window }, 201);
});
