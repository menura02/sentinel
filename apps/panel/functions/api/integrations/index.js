/**
 * GET  /api/integrations  list integrations with their last result
 * POST /api/integrations  add one: { "type": "email_dns", "site_id": 1, "config": { "domain": "example.com" } }
 */
import { json, readJson, withAccess } from '../../../../../packages/core/http.js';
import { createIntegration, listIntegrations, validateIntegrationInput } from '../../../../../packages/core/integrations/index.js';

export const onRequestGet = withAccess(async ({ env }) => json({ integrations: await listIntegrations(env.DB) }));

export const onRequestPost = withAccess(async ({ request, env }) => {
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_request' }, 400);
  const input = validateIntegrationInput(body);
  if (!input.ok) return json({ error: 'validation', fields: input.errors }, 422);
  const result = await createIntegration(env.DB, input.value, Date.now());
  if (!result.ok) return json({ error: 'validation', fields: { site_id: 'invalid' } }, 422);
  return json({ integration: result.integration }, 201);
});
