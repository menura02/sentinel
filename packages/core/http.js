/**
 * Helpers for the dashboard's JSON API (Pages Functions).
 */
import { verifyAccess } from './access.js';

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
 * Wraps an API handler so it verifies the Cloudflare Access JWT itself (CLAUDE.md
 * rule 5), even though the /api middleware and Access already do, and turns
 * unexpected errors into a plain 500 without details.
 * @template {{ request: Request, env: any }} C
 * @param {(context: C) => Promise<Response>} handler
 * @returns {(context: C) => Promise<Response>}
 */
export function withAccess(handler) {
  return async (context) => {
    const auth = await verifyAccess(context.request, context.env);
    if (!auth.ok) return json({ error: 'unauthorized' }, 401);
    try {
      return await handler(context);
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
