/**
 * Uptime and response time check.
 *
 * A site counts as up when the final response (after redirects) has a status
 * below 400. The response time is the time until the response headers arrived.
 */
import { fetchPage } from './page.js';

export { errorCode, TIMEOUT_MS, USER_AGENT } from './page.js';

/**
 * @typedef {object} UptimeMetrics
 * @property {number | null} status_code  HTTP status of the final response, or null if no response arrived
 * @property {number} response_ms         time until the response headers arrived (or until the failure)
 * @property {string | null} error        `http_<status>`, `timeout` or `network` when the check failed, otherwise null
 */

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @param {{ page?: import('./page.js').Page, now?: () => number, timeoutMs?: number }} [options]
 *   page: an already fetched response to evaluate; otherwise the page is fetched here
 * @returns {Promise<{ ok: boolean, metrics: UptimeMetrics, findings: never[] }>}
 */
export async function check(site, _env, options = {}) {
  const page = options.page ?? (await fetchPage(site.url, options));
  let error = page.fetchError;
  if (page.status !== null && page.status >= 400) error = `http_${page.status}`;
  return {
    ok: error === null,
    metrics: { status_code: page.status, response_ms: page.responseMs, error },
    findings: [],
  };
}
