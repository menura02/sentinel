/**
 * Version leak check: flags response headers that reveal software versions,
 * such as `Server: Apache/2.4.41` or `X-Powered-By: PHP/8.1.2`.
 */
import { fetchPage } from './page.js';

/** Headers whose mere presence names the server software. */
const ALWAYS = ['X-Powered-By', 'X-AspNet-Version', 'X-AspNetMvc-Version', 'X-Generator', 'X-Drupal-Cache', 'X-Runtime'];

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @param {{ page?: import('./page.js').Page }} [options]
 * @returns {Promise<{ ok: boolean, metrics: { leaks: { header: string, value: string }[] | null }, findings: never[] }>}
 */
export async function check(site, _env, options = {}) {
  const page = options.page ?? (await fetchPage(site.url));
  if (!page.headers || page.status === null) return { ok: true, metrics: { leaks: null }, findings: [] };
  const leaks = findVersionLeaks(page.headers);
  return { ok: leaks.length === 0, metrics: { leaks }, findings: [] };
}

/**
 * @param {Headers} headers
 * @returns {{ header: string, value: string }[]}
 */
export function findVersionLeaks(headers) {
  const leaks = [];
  const server = headers.get('server');
  // A bare product name (e.g. "cloudflare", "nginx") is fine; a version number is not.
  if (server && /\d+\.\d+/.test(server)) leaks.push({ header: 'Server', value: clip(server) });
  for (const name of ALWAYS) {
    const value = headers.get(name);
    if (value && value.trim()) leaks.push({ header: name, value: clip(value) });
  }
  return leaks;
}

/** @param {string} value */
function clip(value) {
  return value.trim().slice(0, 100);
}
