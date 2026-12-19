/**
 * GET /api/incidents/:id/screenshot  the screenshot taken when the incident opened
 */
import { json, parseId, withAccess } from '../../../../../../packages/core/http.js';
import { getScreenshot } from '../../../../../../packages/core/screenshots.js';

export const onRequestGet = withAccess(async ({ env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  const shot = await getScreenshot(env.DB, id);
  if (!shot) return json({ error: 'not_found' }, 404);
  return new Response(shot.image, {
    headers: { 'Content-Type': shot.contentType, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' },
  });
});
