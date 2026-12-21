/**
 * Requests to monitored sites. Every address, redirects included, must be
 * public, and every hop is counted, because each one costs a subrequest.
 */
import { isPublicUrl } from './address.js';

/** Most redirects followed for a page. */
export const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** Request headers that must not reach another origin. */
const CREDENTIALS = new Set(['authorization', 'cookie', 'proxy-authorization']);

/** A request Sentinel refused or gave up on. The code is safe to store and show. */
export class RequestError extends Error {
  /**
   * @param {'blocked_address' | 'too_many_redirects' | 'bad_redirect' | 'no_budget'} code
   * @param {number} [requests]  requests already sent
   */
  constructor(code, requests = 0) {
    super(code);
    this.name = 'RequestError';
    this.code = code;
    this.requests = requests;
  }
}

/**
 * One request to a public address, without following redirects.
 * @param {string} url
 * @param {RequestInit} [init]
 * @returns {Promise<Response>}
 */
export async function fetchPublic(url, init = {}) {
  if (!isPublicUrl(url)) throw new RequestError('blocked_address');
  return fetch(url, { ...init, redirect: 'manual' });
}

/**
 * A request that follows redirects by hand and checks each target. The signal
 * in init limits the whole chain.
 * @param {string} url
 * @param {RequestInit & { headers?: Record<string, string> }} [init]
 * @param {{ maxRedirects?: number, take?: (redirect: boolean) => boolean }} [options]
 *   take: asked before every request; false means the request budget is used up
 * @returns {Promise<{ response: Response, url: string, requests: number }>}
 */
export async function safeFetch(url, init = {}, options = {}) {
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  let current = url;
  let { method = 'GET', headers = {}, body, ...rest } = init;
  let requests = 0;
  for (;;) {
    if (options.take && !options.take(requests > 0)) throw new RequestError('no_budget', requests);
    let response;
    try {
      response = await fetchPublic(current, { ...rest, method, headers, body });
    } catch (err) {
      if (err instanceof RequestError) err.requests = requests;
      else if (err && typeof err === 'object') Object.assign(err, { requests: requests + 1 });
      throw err;
    }
    requests++;
    const location = REDIRECTS.has(response.status) ? response.headers.get('location') : null;
    if (!location) return { response, url: response.url || current, requests };

    await response.body?.cancel().catch(() => {});
    if (requests > maxRedirects) throw new RequestError('too_many_redirects', requests);
    let next;
    try {
      next = new URL(location, current);
    } catch {
      throw new RequestError('bad_redirect', requests);
    }
    // As browsers do: a redirected POST becomes a GET, unless the status says to repeat it.
    if ((response.status === 303 && method !== 'HEAD') || (response.status < 303 && method === 'POST')) {
      method = 'GET';
      body = undefined;
      headers = without(headers, (name) => name.startsWith('content-'));
    }
    if (next.origin !== new URL(current).origin) headers = without(headers, (name) => CREDENTIALS.has(name));
    current = next.href;
  }
}

/**
 * @param {Record<string, string>} headers
 * @param {(name: string) => boolean} drop  gets the lower-case name
 */
function without(headers, drop) {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !drop(name.toLowerCase())));
}

/**
 * Requests sent before a failed safeFetch gave up.
 * @param {unknown} err
 */
export function requestsOf(err) {
  return err && typeof err === 'object' && 'requests' in err ? Number(err.requests) : 1;
}
