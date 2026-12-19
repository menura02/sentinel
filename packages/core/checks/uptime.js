/**
 * Uptime and response time check.
 *
 * A site counts as up when the final response (after redirects) has a status
 * below 400, or one of the site's expected statuses, and every JSON assertion
 * holds. The response time is the time until the response headers arrived.
 */
import { evaluateAssertions, statusMatches } from './api.js';
import { fetchPage } from './page.js';

export { errorCode, TIMEOUT_MS, USER_AGENT } from './page.js';

/**
 * @typedef {object} UptimeMetrics
 * @property {number | null} status_code  HTTP status of the final response, or null if no response arrived
 * @property {number} response_ms         time until the response headers arrived (or until the failure)
 * @property {string | null} error        `http_<status>`, `timeout`, `network`, `missing_secret`, `invalid_json`
 *   or `assertion:<path>` when the check failed, otherwise null
 */

/**
 * @param {{ url: string, expected_status?: string | null, json_assertions?: string | null }} site
 * @param {object} [_env]
 * @param {{ page?: import('./page.js').Page, now?: () => number, timeoutMs?: number }} [options]
 *   page: an already fetched response to evaluate; otherwise the page is fetched here
 * @returns {Promise<{ ok: boolean, metrics: UptimeMetrics, findings: never[] }>}
 */
export async function check(site, _env, options = {}) {
  const page = options.page ?? (await fetchPage(site.url, options));
  let error = page.fetchError;
  if (page.status !== null && !statusMatches(page.status, site.expected_status)) error = `http_${page.status}`;
  if (error === null && site.json_assertions) error = evaluateAssertions(page.body, parseAssertions(site.json_assertions));
  return {
    ok: error === null,
    metrics: { status_code: page.status, response_ms: page.responseMs, error },
    findings: [],
  };
}

/** @param {string} json */
function parseAssertions(json) {
  try {
    const value = JSON.parse(json);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}
