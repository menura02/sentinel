/**
 * Helpers for the dashboard's JSON API (Pages Functions).
 */
import { verifyAccess } from './access.js';
import { findCustomer } from './customers.js';
import { allowed, roleFor } from './roles.js';

/**
 * @param {unknown} body
 * @param {number} [status]
 */
export function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/**
 * Wraps an API handler so it verifies the Cloudflare Access JWT itself, even
 * though the /api middleware and Access already do, refuses changes from
 * read-only team members (403 read_only), and turns unexpected errors into a
 * plain 500 without details. The handler gets the caller's role as context.access.
 * @template {{ request: Request, env: any }} C
 * @param {(context: C & { access: { role: import('./roles.js').Role, kind: 'user' | 'service' } }) => Promise<Response>} handler
 * @returns {(context: C) => Promise<Response>}
 */
export function withAccess(handler) {
  return async (context) => {
    const auth = await verifyAccess(context.request, context.env);
    if (!auth.ok) return json({ error: 'unauthorized' }, 401);
    const access = roleFor(auth, context.env);
    if (!allowed(access.role, context.request.method)) return json({ error: 'read_only' }, 403);
    try {
      return await handler({ ...context, access });
    } catch {
      return json({ error: 'internal_error' }, 500);
    }
  };
}

/**
 * Wraps a status page API handler. The status page is a separate Cloudflare
 * Access application with its own audience tag (STATUS_ACCESS_AUD), so a
 * customer's token is never accepted by the dashboard API and the other way
 * round. The verified email must belong to a customer; the handler gets it as
 * context.customer.
 * @template {{ request: Request, env: any }} C
 * @param {(context: C & { customer: { id: number, label: string } }) => Promise<Response>} handler
 * @returns {(context: C) => Promise<Response>}
 */
export function withCustomer(handler) {
  return async (context) => {
    const auth = await verifyAccess(context.request, context.env, Date.now(), context.env.STATUS_ACCESS_AUD);
    if (!auth.ok) return json({ error: 'unauthorized' }, 401);
    try {
      const customer = await findCustomer(context.env.DB, auth.email);
      if (!customer) return json({ error: 'no_access' }, 403);
      return await handler({ ...context, customer });
    } catch {
      return json({ error: 'internal_error' }, 500);
    }
  };
}

/**
 * Parses a numeric route id.
 * @param {unknown} value
 * @returns {number | null}
 */
export function parseId(value) {
  const s = String(value ?? '');
  return /^[1-9]\d{0,9}$/.test(s) ? Number(s) : null;
}

/**
 * Reads a JSON object body, or null when the body is not a JSON object.
 * @param {Request} request
 * @returns {Promise<Record<string, unknown> | null>}
 */
export async function readJson(request) {
  try {
    const body = await request.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}
