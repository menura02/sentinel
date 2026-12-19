/**
 * GET /api/settings/spam-keywords  the SEO spam keyword list
 * PUT /api/settings/spam-keywords  body: { "keywords": "one phrase per line" }
 */
import { json, readJson, withAccess } from '../../../../../packages/core/http.js';
import { getSpamKeywords, setSpamKeywords, validateSpamKeywords } from '../../../../../packages/core/settings.js';

export const onRequestGet = withAccess(async ({ env }) => json({ keywords: await getSpamKeywords(env.DB) }));

export const onRequestPut = withAccess(async ({ request, env }) => {
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_request' }, 400);
  const input = validateSpamKeywords(body.keywords);
  if (!input.ok) return json({ error: 'validation', fields: { keywords: input.error } }, 422);
  await setSpamKeywords(env.DB, input.value);
  return json({ keywords: input.value });
});
