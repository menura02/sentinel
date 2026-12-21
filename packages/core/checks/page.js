/**
 * Fetches a site's page once per check. The uptime, keyword and security header
 * checks all read from this single response, so a check costs one subrequest
 * (plus one for each redirect).
 */

import { RequestError, requestsOf, safeFetch } from '../net/safe-fetch.js';

/** How long a request may take before it counts as a failure. */
export const TIMEOUT_MS = 10_000;

/**
 * Most bytes of the body read for the keyword and script checks; the rest is
 * ignored. Kept small because parsing counts against the 10 ms CPU limit.
 */
export const MAX_BODY_BYTES = 1024 * 1024;

export const USER_AGENT = 'Mozilla/5.0 (compatible; Sentinel/0.1; +https://github.com/menura02/sentinel)';

/**
 * @typedef {object} Page
 * @property {number | null} status      HTTP status of the final response, or null if no response arrived
 * @property {number} responseMs         time until the response headers arrived (or until the failure)
 * @property {string | null} fetchError  short error code (see errorCode) when no response arrived, otherwise null
 * @property {Headers | null} headers    response headers, or null if no response arrived
 * @property {string | null} body        page text (at most MAX_BODY_BYTES), or null when not read
 * @property {string | null} [finalUrl]  URL of the final response after redirects, when known
 * @property {number} [requests]         requests sent, redirects included
 */

/**
 * @param {string} url
 * @param {{ readBody?: boolean, now?: () => number, timeoutMs?: number, method?: string, headers?: Record<string, string>, body?: string, take?: (redirect: boolean) => boolean }} [options]
 *   method, headers, body: for API checks; the default is a plain GET
 *   take: see safeFetch
 * @returns {Promise<Page>}
 */
export async function fetchPage(url, options = {}) {
  const now = options.now ?? (() => Date.now());
  const started = now();
  /** @type {Response | null} */
  let response = null;
  let fetchError = null;
  let finalUrl = null;
  let requests;
  try {
    const result = await safeFetch(
      url,
      {
        method: options.method ?? 'GET',
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,*/*;q=0.8', ...options.headers },
        body: options.body,
        signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
      },
      { take: options.take },
    );
    response = result.response;
    finalUrl = result.url;
    requests = result.requests;
  } catch (err) {
    fetchError = errorCode(err);
    requests = requestsOf(err);
  }
  const responseMs = Math.max(0, Math.round(now() - started));

  let body = null;
  if (response && options.readBody) {
    body = await readText(response, MAX_BODY_BYTES).catch(() => null);
  } else {
    await response?.body?.cancel().catch(() => {});
  }

  return {
    status: response ? response.status : null,
    responseMs,
    fetchError,
    headers: response ? response.headers : null,
    body,
    finalUrl,
    requests,
  };
}

/**
 * Reads at most maxBytes of a response body as UTF-8 text, then releases the connection.
 * @param {Response} response
 * @param {number} maxBytes
 */
export async function readText(response, maxBytes) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  while (bytes < maxBytes) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    const chunk = value.byteLength + bytes > maxBytes ? value.subarray(0, maxBytes - bytes) : value;
    bytes += chunk.byteLength;
    text += decoder.decode(chunk, { stream: true });
  }
  await reader.cancel().catch(() => {});
  return text + decoder.decode();
}

/**
 * Maps a fetch error to a short, stable code that is safe to store and show.
 * @param {unknown} err
 */
export function errorCode(err) {
  if (err instanceof RequestError) return err.code;
  const name = err && typeof err === 'object' && 'name' in err ? String(err.name) : '';
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout';
  return 'network';
}
