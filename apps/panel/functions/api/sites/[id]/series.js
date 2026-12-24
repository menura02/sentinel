/**
 * GET /api/sites/:id/series?type=response&days=7|30|90
 * GET /api/sites/:id/series?type=uptime&days=90|365
 * One chart of the site detail page over a longer period.
 */
import { getResponseSeries, getUptimeSeries, RESPONSE_PERIODS, UPTIME_PERIODS } from '../../../../../../packages/core/chart-periods.js';
import { json, parseId, withAccess } from '../../../../../../packages/core/http.js';
import { getSite } from '../../../../../../packages/core/sites.js';

export const onRequestGet = withAccess(async ({ request, env, params }) => {
  const id = parseId(params.id);
  const query = new URL(request.url).searchParams;
  const type = query.get('type');
  const days = query.get('days') ?? '';
  const periods = type === 'response' ? RESPONSE_PERIODS : type === 'uptime' ? UPTIME_PERIODS : null;
  if (!id || !periods || !Object.hasOwn(periods, days)) return json({ error: 'bad_request' }, 400);
  if (!(await getSite(env.DB, id))) return json({ error: 'not_found' }, 404);
  const load = type === 'response' ? getResponseSeries : getUptimeSeries;
  return json(await load(env.DB, id, Date.now(), /** @type {any} */ (Number(days))));
});
