/**
 * Domain expiry integration: the registration expiry date from RDAP, through
 * the rdap.org bootstrap redirect. No credential. Some registries (including
 * several country-code ones) have no RDAP service; those report an error and
 * send no alert.
 *
 * config: { domain: "example.com" }
 */
import { USER_AGENT } from '../checks/page.js';

/** rdap.org redirects once to the registry's server. */
export const REQUESTS = 2;
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 256 * 1024;
const DAY = 24 * 60 * 60 * 1000;
/** Alert once as each of these thresholds is crossed. */
export const THRESHOLDS = [30, 7, 1];

/**
 * @param {{ domain: string }} config
 * @param {object} [_env]
 * @param {{ now?: number }} [options]
 */
export async function check(config, _env, options = {}) {
  const now = options.now ?? Date.now();
  let response;
  try {
    response = await fetch(`https://rdap.org/domain/${encodeURIComponent(config.domain)}`, {
      headers: { Accept: 'application/rdap+json, application/json', 'User-Agent': USER_AGENT },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return result('error', { error: 'rdap_unavailable' });
  }
  if (response.status === 404) {
    await response.body?.cancel().catch(() => {});
    return result('error', { error: 'rdap_not_found' });
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return result('error', { error: 'rdap_unavailable' });
  }
  const text = await response.text().catch(() => '');
  let data;
  try {
    data = JSON.parse(text.slice(0, MAX_BYTES));
  } catch {
    return result('error', { error: 'rdap_unreadable' });
  }
  const expires = expiryDate(data);
  if (expires === null) return result('error', { error: 'no_expiry_date' });

  const days = Math.floor((expires - now) / DAY);
  const threshold = THRESHOLDS.filter((t) => days <= t).at(-1);
  const alerts = threshold === undefined ? [] : [{ key: `domain_expiring:${threshold}`, code: 'domain_expiring', params: { days: String(days) } }];
  return { status: alerts.length ? 'warn' : 'ok', metrics: { expires_at: expires, days_left: days }, alerts, requests: REQUESTS };
}

/**
 * @param {any} data  RDAP domain object
 * @returns {number | null}
 */
export function expiryDate(data) {
  const events = Array.isArray(data?.events) ? data.events : [];
  const event = events.find((e) => e && /^expiration$/i.test(e.eventAction));
  const ms = event ? Date.parse(event.eventDate) : NaN;
  return Number.isNaN(ms) ? null : ms;
}

/**
 * @param {'error'} status
 * @param {Record<string, any>} metrics
 */
function result(status, metrics) {
  return { status, metrics, alerts: [], requests: REQUESTS };
}
