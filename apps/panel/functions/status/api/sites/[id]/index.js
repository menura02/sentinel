/**
 * GET /status/api/sites/:id?tz=<offset>  uptime bars, and the response chart and
 * incidents when shared, for one of the signed-in customer's sites.
 */
import { getCustomerSiteDetail } from '../../../../../../../packages/core/customer-view.js';
import { clampOffset } from '../../../../../../../packages/core/detail.js';
import { json, parseId, withCustomer } from '../../../../../../../packages/core/http.js';

export const onRequestGet = withCustomer(async ({ request, env, params, customer }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  const tz = clampOffset(new URL(request.url).searchParams.get('tz') ?? 0);
  const detail = await getCustomerSiteDetail(env.DB, customer.id, id, Date.now(), tz);
  return detail ? json(detail) : json({ error: 'not_found' }, 404);
});
