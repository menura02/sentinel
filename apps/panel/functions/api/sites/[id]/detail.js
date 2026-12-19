/**
 * GET /api/sites/:id/detail?tz=<minutes>  data for the site detail page.
 * tz is the browser's Date#getTimezoneOffset(), so daily bars follow local days.
 */
import { getSiteDetail } from '../../../../../../packages/core/detail.js';
import { json, parseId, withAccess } from '../../../../../../packages/core/http.js';
import { getSite } from '../../../../../../packages/core/sites.js';

export const onRequestGet = withAccess(async ({ request, env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  const site = await getSite(env.DB, id);
  if (!site) return json({ error: 'not_found' }, 404);
  const tz = new URL(request.url).searchParams.get('tz');
  return json({ site, ...(await getSiteDetail(env.DB, id, Date.now(), Number(tz ?? 0))) });
});
