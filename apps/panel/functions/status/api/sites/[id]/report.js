/**
 * GET /status/api/sites/:id/report  last month's report, when shared.
 */
import { getCustomerReport } from '../../../../../../../packages/core/customer-view.js';
import { json, parseId, withCustomer } from '../../../../../../../packages/core/http.js';

export const onRequestGet = withCustomer(async ({ env, params, customer }) => {
  const id = parseId(params.id);
  if (!id) return json({ error: 'bad_request' }, 400);
  const report = await getCustomerReport(env.DB, customer.id, id, Date.now());
  if (report === 'not_found' || report === 'not_shared') return json({ error: 'not_found' }, 404);
  return json({ report });
});
