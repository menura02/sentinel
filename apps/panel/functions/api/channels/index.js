/**
 * GET  /api/channels  list alert channels (secret names only, never their values)
 * POST /api/channels  add a channel
 */
import { createChannel, listChannels, validateChannelInput } from '../../../../../packages/core/channels.js';
import { json, readJson, withAccess } from '../../../../../packages/core/http.js';

export const onRequestGet = withAccess(async ({ env }) => json({ channels: await listChannels(env.DB) }));

export const onRequestPost = withAccess(async ({ request, env }) => {
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_request' }, 400);
  const input = validateChannelInput(body);
  if (!input.ok) return json({ error: 'validation', fields: input.errors }, 422);
  const result = await createChannel(env.DB, input.value, Date.now());
  if (!result.ok) return json({ error: 'validation', fields: { secret_name: 'duplicate' } }, 422);
  return json({ channel: result.channel }, 201);
});
