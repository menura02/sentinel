/**
 * GET  /api/customers  list status page customers (masked email only)
 * POST /api/customers  body: { label, email, site_ids }
 */
import { createCustomer, listCustomers, validateCustomerInput } from '../../../../../packages/core/customers.js';
import { json, readJson, withAccess } from '../../../../../packages/core/http.js';

export const onRequestGet = withAccess(async ({ env }) => json({ customers: await listCustomers(env.DB) }));

export const onRequestPost = withAccess(async ({ request, env }) => {
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_request' }, 400);
  const input = validateCustomerInput(body);
  if (!input.ok) return json({ error: 'validation', fields: input.errors }, 422);
  const result = await createCustomer(env.DB, input.value, Date.now());
  if (!result.ok) {
    const fields = result.error === 'duplicate' ? { email: 'duplicate' } : { site_ids: 'invalid' };
    return json({ error: 'validation', fields }, 422);
  }
  return json({ customer: result.customer }, 201);
});
