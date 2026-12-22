/**
 * GET /api/incidents?days=30|90|365&site=<id>&severity=…&type=availability|security&tz=<minutes>
 * Outages and security problems with start, end and severity.
 */
import { json, withAccess } from '../../../../../packages/core/http.js';
import { listIncidentHistory, parseHistoryFilter } from '../../../../../packages/core/incident-history.js';

export const onRequestGet = withAccess(async ({ request, env }) => {
  const params = new URL(request.url).searchParams;
  const filter = parseHistoryFilter(params);
  if (!filter) return json({ error: 'bad_request' }, 400);
  return json(await listIncidentHistory(env.DB, filter, Date.now(), Number(params.get('tz') ?? 0)));
});
