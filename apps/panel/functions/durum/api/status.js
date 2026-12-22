/**
 * GET /durum/api/status  the public status page's data. No login: it answers
 * with the prepared summary (packages/core/public-status.js) and touches no
 * other table.
 */
import { readPublicStatus } from '../../../../../packages/core/public-status.js';

/** @type {PagesFunction<{ DB: D1Database }>} */
export async function onRequestGet({ env }) {
  try {
    return answer(await readPublicStatus(env.DB, Date.now()), 200, 'public, max-age=60');
  } catch {
    return answer({ error: 'internal_error' }, 500, 'no-store');
  }
}

/**
 * @param {unknown} body
 * @param {number} status
 * @param {string} cache
 */
function answer(body, status, cache) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' },
  });
}
