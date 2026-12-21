/**
 * GET  /api/sites/:id/script-files  the script files on the site's homepage and whether their content changed
 * POST /api/sites/:id/script-files  body: { "url": "https://…/app.js", "action": "approve" | "ignore" | "watch" }
 */
import { json, parseId, readJson, withAccess } from '../../../../../../packages/core/http.js';
import { FILE_ACTIONS, listScriptFiles, reviewScriptFile } from '../../../../../../packages/core/script-files.js';

export const onRequestGet = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  return json({ files: await listScriptFiles(env.DB, id) });
});

export const onRequestPost = withAccess(async ({ request, env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  const body = await readJson(request);
  const url = typeof body?.url === 'string' ? body.url : '';
  const action = /** @type {any} */ (body?.action);
  if (!url || url.length > 2048 || !FILE_ACTIONS.includes(action)) return json({ error: 'bad_request' }, 400);
  const found = await reviewScriptFile(env.DB, id, url, action);
  return found ? json({ ok: true }) : json({ error: 'not_found' }, 404);
});
