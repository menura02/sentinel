/**
 * GET /status/api/sites  the signed-in customer's sites, with only the fields
 * their share settings allow.
 */
import { listCustomerSites } from '../../../../../../packages/core/customer-view.js';
import { json, withCustomer } from '../../../../../../packages/core/http.js';

export const onRequestGet = withCustomer(async ({ env, customer }) =>
  json({ customer: { label: customer.label }, sites: await listCustomerSites(env.DB, customer.id, Date.now()) }),
);
