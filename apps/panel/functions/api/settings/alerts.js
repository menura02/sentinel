/**
 * GET /api/settings/alerts  language, confirmation counts, reminder intervals and the slow response rule
 * PUT /api/settings/alerts  body: any of those keys, see ALERT_SETTINGS in packages/core/settings.js
 */
import { json, readJson, withAccess } from '../../../../../packages/core/http.js';
import { getAlertSettings, setAlertSettings, validateAlertSettings } from '../../../../../packages/core/settings.js';

export const onRequestGet = withAccess(async ({ env }) => json({ settings: await getAlertSettings(env.DB) }));

export const onRequestPut = withAccess(async ({ request, env }) => {
  const input = validateAlertSettings(await readJson(request));
  if (!input) return json({ error: 'bad_request' }, 400);
  if (!input.ok) return json({ error: 'validation', fields: input.errors }, 422);
  await setAlertSettings(env.DB, input.value);
  return json({ settings: await getAlertSettings(env.DB) });
});
