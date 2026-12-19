/**
 * Uptime and response time check.
 *
 * Sends one GET request to the site and measures the time until the response
 * headers arrive. A site counts as up when the final response (after redirects)
 * has a status below 400.
 */

/** How long a request may take before it counts as a failure. */
export const TIMEOUT_MS = 10_000;

export const USER_AGENT = 'Mozilla/5.0 (compatible; Sentinel/0.1; +https://github.com/menura02/sentinel)';

/**
 * @typedef {object} UptimeMetrics
 * @property {number | null} status_code  HTTP status of the final response, or null if no response arrived
 * @property {number} response_ms         time until the response headers arrived (or until the failure)
 * @property {string | null} error        short error code when the check failed, otherwise null
 */

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @param {{ now?: () => number, timeoutMs?: number }} [options]  injectable clock and timeout, for tests
 * @returns {Promise<{ ok: boolean, metrics: UptimeMetrics, findings: never[] }>}
 */
export async function check(site, _env, options = {}) {
  const now = options.now ?? (() => Date.now());
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const started = now();
  let response = null;
  let error = null;
  try {
    response = await fetch(site.url, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,*/*;q=0.8' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    error = errorCode(err);
  }
  const response_ms = Math.max(0, Math.round(now() - started));
  const status_code = response ? response.status : null;
  if (response && response.status >= 400) error = `http_${response.status}`;
  // The body is not needed for this check; release the connection.
  await response?.body?.cancel().catch(() => {});
  return {
    ok: error === null,
    metrics: { status_code, response_ms, error },
    findings: [],
  };
}

/**
 * Maps a fetch error to a short, stable code that is safe to store and show.
 * @param {unknown} err
 */
export function errorCode(err) {
  const name = err && typeof err === 'object' && 'name' in err ? String(err.name) : '';
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout';
  return 'network';
}
