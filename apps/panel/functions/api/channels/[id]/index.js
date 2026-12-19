/**
 * PUT    /api/channels/:id  body: { "is_default": true | false }
 * DELETE /api/channels/:id  remove an alert channel
 */
import { deleteChannel, setChannelDefault } from '../../../../../../packages/core/channels.js';
import { json, parseId, readJson, withAccess } from '../../../../../../packages/core/http.js';

export const onRequestPut = withAccess(async ({ request, env, params }) => {
  const id = parseId(params.id);
  const body = await readJson(request);
  if (!id || typeof body?.is_default !== 'boolean') return json({ error: 'bad_request' }, 400);
  return (await setChannelDefault(env.DB, id, body.is_default)) ? json({ ok: true }) : json({ error: 'not_found' }, 404);
});

export const onRequestDelete = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  return (await deleteChannel(env.DB, id)) ? json({ ok: true }) : json({ error: 'not_found' }, 404);
});
