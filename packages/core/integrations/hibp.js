/**
 * Have I Been Pwned integration: breaches that include addresses on a
 * verified domain.
 *
 * Each run asks the free latest-breach endpoint which breach was added last.
 * Only when that changes (or on the first run) does it query the domain
 * search API with the subscription key. The result is kept as breach names
 * with the number of affected addresses; the addresses themselves are never
 * stored or shown.
 *
 * config: { secret_name: "HIBP_API_KEY", domain: "example.com" }
 */
import { USER_AGENT } from '../checks/page.js';

const API = 'https://haveibeenpwned.com/api/v3';
export const REQUESTS = 2;
const TIMEOUT_MS = 10_000;
const MAX_BREACHES = 200;

/**
 * @param {string} path
 * @param {Record<string, string>} headers
 */
async function get(path, headers) {
  let response;
  try {
    response = await fetch(`${API}${path}`, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return { status: 0, data: null };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return { status: response.status, data: null };
  }
  try {
    return { status: response.status, data: await response.json() };
  } catch {
    return { status: -1, data: null };
  }
}

/**
 * Breach name → number of addresses, from the domain search answer
 * ({ "alias": ["Adobe", ...] }).
 * @param {unknown} data
 */
export function countBreaches(data) {
  /** @type {Record<string, number>} */
  const counts = {};
  if (!data || typeof data !== 'object' || Array.isArray(data)) return counts;
  for (const names of Object.values(data)) {
    if (!Array.isArray(names)) continue;
    for (const name of names) {
      if (typeof name !== 'string' || !/^[\w.\- ]{1,100}$/.test(name)) continue;
      if (!(name in counts) && Object.keys(counts).length >= MAX_BREACHES) continue;
      counts[name] = (counts[name] ?? 0) + 1;
    }
  }
  return counts;
}

/**
 * @param {{ secret_name: string, domain: string }} config
 * @param {Record<string, any>} env
 * @param {{ previous?: { latest_breach?: string, breaches?: Record<string, number> } | null }} [options]
 */
export async function check(config, env, options = {}) {
  const key = env[config.secret_name];
  if (typeof key !== 'string' || !key) return { status: 'error', metrics: { error: 'missing_secret' }, alerts: [], requests: 0 };
  const previous = options.previous && !('error' in options.previous) ? options.previous : null;

  const latest = await get('/latestBreach', {});
  if (latest.status !== 200 || typeof latest.data?.Name !== 'string') return { status: 'error', metrics: { error: 'hibp_unavailable' }, alerts: [], requests: 1 };
  const latestName = latest.data.Name.slice(0, 100);

  /** @type {Record<string, number>} */
  let breaches;
  let requests = 1;
  if (previous && previous.latest_breach === latestName && previous.breaches) {
    breaches = previous.breaches;
  } else {
    requests = 2;
    const search = await get(`/breachedDomain/${encodeURIComponent(config.domain)}`, { 'hibp-api-key': key });
    if (search.status === 404) breaches = {};
    else if (search.status === 200) breaches = countBreaches(search.data);
    else {
      const error = search.status === 401 ? 'hibp_unauthorized' : search.status === 403 ? 'hibp_unverified' : 'hibp_unavailable';
      return { status: 'error', metrics: { error }, alerts: [], requests };
    }
  }

  // Every known breach stays an open alert, so each one is reported once.
  const alerts = Object.entries(breaches).map(([breach, count]) => ({ key: `breach:${breach}`, code: 'hibp_breach', params: { breach, count: String(count) } }));
  return {
    status: alerts.length ? 'warn' : 'ok',
    metrics: { latest_breach: latestName, breaches, addresses: Object.values(breaches).reduce((a, n) => a + n, 0) },
    alerts,
    requests,
  };
}
