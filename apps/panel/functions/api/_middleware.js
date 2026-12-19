/**
 * Runs before every /api/* handler: verifies the Cloudflare Access JWT and
 * rejects the request if it is missing or invalid. Responses are never cached.
 */
import { verifyAccess } from '../../../../packages/core/access.js';

/** @type {PagesFunction<{ ACCESS_TEAM_DOMAIN?: string, ACCESS_AUD?: string }>} */
export async function onRequest(context) {
  const auth = await verifyAccess(context.request, context.env);
  if (!auth.ok) {
    return new Response(JSON.stringify({ error: 'unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
  context.data.user = { email: auth.email };
  const response = await context.next();
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
