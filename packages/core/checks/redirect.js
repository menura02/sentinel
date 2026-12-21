/**
 * HTTPS redirect check (daily): the http:// version of the site must redirect
 * to https://. Redirects are followed by hand, up to MAX_HOPS requests, so a
 * chain such as http://example.com → http://www.example.com → https://www.example.com
 * still passes.
 */
import { fetchPublic, RequestError } from '../net/safe-fetch.js';
import { errorCode, USER_AGENT } from './page.js';

export const MAX_HOPS = 3;
const TIMEOUT_MS = 10_000;

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @returns {Promise<{ ok: boolean, metrics: { https_redirect_ok: boolean | null, requests: number, error: string | null }, findings: { type: 'no_https_redirect' }[] }>}
 */
export async function check(site, _env) {
  let url = toHttp(site.url);
  if (!url) return { ok: true, metrics: { https_redirect_ok: null, requests: 0, error: null }, findings: [] };

  let requests = 0;
  let error = null;
  let refused = false;
  while (requests < MAX_HOPS) {
    requests++;
    let response;
    try {
      response = await fetchPublic(url, {
        method: 'GET',
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      error = errorCode(err);
      refused = err instanceof RequestError;
      if (refused) requests--;
      break;
    }
    await response.body?.cancel().catch(() => {});
    const location = response.headers.get('location');
    if (response.status < 300 || response.status >= 400 || !location) {
      error = `no_redirect_${response.status}`;
      break;
    }
    let next;
    try {
      next = new URL(location, url);
    } catch {
      error = 'bad_location';
      break;
    }
    if (next.protocol === 'https:') {
      return { ok: true, metrics: { https_redirect_ok: true, requests, error: null }, findings: [] };
    }
    url = next.href;
  }
  // A network failure says nothing about the redirect; leave the result unknown.
  if (refused || error === 'timeout' || error === 'network') {
    return { ok: true, metrics: { https_redirect_ok: null, requests, error }, findings: [] };
  }
  return { ok: false, metrics: { https_redirect_ok: false, requests, error: error ?? 'too_many_redirects' }, findings: [{ type: 'no_https_redirect' }] };
}

/**
 * The http:// version of the site URL (unchanged for http:// sites), or null if invalid.
 * @param {string} siteUrl
 */
export function toHttp(siteUrl) {
  try {
    const url = new URL(siteUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.protocol === 'http:') return url.href;
    url.protocol = 'http:';
    url.port = '';
    return url.href;
  } catch {
    return null;
  }
}
