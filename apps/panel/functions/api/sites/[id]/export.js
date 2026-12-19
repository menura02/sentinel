/**
 * GET /api/sites/:id/export?type=uptime|incidents&days=1..30  CSV download
 */
import { incidentsCsv, MAX_DAYS, uptimeCsv } from '../../../../../../packages/core/export.js';
import { json, parseId, withAccess } from '../../../../../../packages/core/http.js';

export const onRequestGet = withAccess(async ({ request, env, params }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  const query = new URL(request.url).searchParams;
  const type = query.get('type');
  const days = Number(query.get('days') ?? MAX_DAYS);
  if ((type !== 'uptime' && type !== 'incidents') || !Number.isInteger(days) || days < 1 || days > MAX_DAYS) return json({ error: 'bad_request' }, 400);
  const site = await env.DB.prepare('SELECT id FROM sites WHERE id = ?1').bind(id).first();
  if (!site) return json({ error: 'not_found' }, 404);
  const now = Date.now();
  const body = type === 'uptime' ? await uptimeCsv(env.DB, id, days, now) : await incidentsCsv(env.DB, id, days, now);
  return new Response(body, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="sentinel-site-${id}-${type}-${new Date(now).toISOString().slice(0, 10)}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
});
