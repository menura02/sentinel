/**
 * Broken-link scanning (daily): reads the homepage, collects its same-origin
 * <a href> links in document order and tests up to MAX_LINKS of them. A link
 * is broken when it answers 404, 410 or 5xx, or cannot be reached at all.
 * Redirects are not followed, so each link costs exactly one request; a
 * redirect counts as working.
 */
import { fetchPublic, MAX_REDIRECTS } from '../net/safe-fetch.js';
import { errorCode, fetchPage, USER_AGENT } from './page.js';

export const MAX_LINKS = 20;
/** Most requests the homepage may use. */
export const PAGE_REQUESTS = 1 + MAX_REDIRECTS;
const LINK_TIMEOUT_MS = 8_000;

/**
 * Same-origin links in the HTML, absolute, without fragments, de-duplicated,
 * in document order. The page itself is left out. Returns null when
 * HTMLRewriter is not available (outside the Workers runtime).
 * @param {string} html
 * @param {string} pageUrl
 * @returns {Promise<string[] | null>}
 */
export async function extractLinks(html, pageUrl) {
  if (typeof HTMLRewriter === 'undefined') return null;
  let page;
  try {
    page = new URL(pageUrl);
  } catch {
    return [];
  }
  page.hash = '';
  /** @type {Set<string>} */
  const links = new Set();
  await new HTMLRewriter()
    .on('a[href]', {
      /** @param {{ getAttribute: (name: string) => string | null }} element */
      element(element) {
        const url = sameOriginUrl(element.getAttribute('href'), page);
        if (url && url !== page.href) links.add(url);
      },
    })
    .transform(new Response(html))
    .arrayBuffer();
  return [...links];
}

/**
 * @param {string | null} href
 * @param {URL} page
 */
function sameOriginUrl(href, page) {
  if (!href) return null;
  try {
    const url = new URL(href.trim(), page);
    if (url.origin !== page.origin) return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

/**
 * @typedef {{ url: string, status?: number, error?: string }} BrokenLink
 */

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @param {{ budget?: number }} [options]  budget: requests this scan may use, homepage included
 * @returns {Promise<{ ok: boolean, metrics: { checked: number | null, broken: BrokenLink[], requests: number, error: string | null }, findings: ({ type: 'broken_link' } & BrokenLink)[] }>}
 */
export async function check(site, _env, options = {}) {
  const budget = options.budget ?? PAGE_REQUESTS + MAX_LINKS;
  const page = await fetchPage(site.url, { readBody: true });
  let requests = page.requests ?? PAGE_REQUESTS;
  const pageUrl = page.finalUrl || site.url;
  if (page.fetchError || page.status === null || page.status >= 400 || page.body === null) {
    const error = page.fetchError ?? `page_${page.status}`;
    return { ok: true, metrics: { checked: null, broken: [], requests, error }, findings: [] };
  }
  const links = await extractLinks(page.body, pageUrl);
  if (links === null) return { ok: true, metrics: { checked: null, broken: [], requests, error: 'no_parser' }, findings: [] };

  const toCheck = links.slice(0, Math.max(0, Math.min(MAX_LINKS, budget - requests)));
  /** @type {BrokenLink[]} */
  const broken = [];
  for (const url of toCheck) {
    requests++;
    const result = await testLink(url);
    if (result) broken.push(result);
  }
  return {
    ok: broken.length === 0,
    metrics: { checked: toCheck.length, broken, requests, error: null },
    findings: broken.map((b) => ({ type: /** @type {const} */ ('broken_link'), ...b })),
  };
}

/**
 * @param {string} url
 * @returns {Promise<BrokenLink | null>}  null when the link works
 */
async function testLink(url) {
  try {
    const response = await fetchPublic(url, {
      method: 'GET',
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(LINK_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => {});
    const { status } = response;
    return status === 404 || status === 410 || status >= 500 ? { url, status } : null;
  } catch (err) {
    return { url, error: errorCode(err) };
  }
}
