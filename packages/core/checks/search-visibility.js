/**
 * Search visibility (daily): whether the homepage tells search engines to stay
 * away, through a robots meta tag, an X-Robots-Tag header or robots.txt. These
 * often slip in with a staging configuration and go unnoticed until the site
 * drops out of search results. Rules for all crawlers and for Googlebot count.
 */
import { MAX_REDIRECTS, requestsOf, safeFetch } from '../net/safe-fetch.js';
import { fetchPage, readText, USER_AGENT } from './page.js';

export const REASONS = /** @type {const} */ (['noindex_meta', 'noindex_header', 'robots_txt']);
const ROBOTS_REDIRECTS = 2;
/** The page and robots.txt, with their redirects. */
export const REQUESTS = 1 + MAX_REDIRECTS + 1 + ROBOTS_REDIRECTS;
const TIMEOUT_MS = 8_000;
/** Google reads the first 500 KiB of robots.txt; real files are far smaller. */
const MAX_ROBOTS_BYTES = 64 * 1024;
const BOT = 'googlebot';
/** Directives that take a value after a colon, so the name is not a crawler's. */
const VALUED = new Set(['max-snippet', 'max-image-preview', 'max-video-preview', 'unavailable_after']);

/** @param {string} directive */
const blocks = (directive) => directive === 'noindex' || directive === 'none';

/**
 * Whether an X-Robots-Tag value blocks indexing. A crawler name ("otherbot:
 * noindex") applies to the directives after it.
 * @param {string | null | undefined} value
 */
export function headerBlocks(value) {
  let applies = true;
  for (const part of String(value ?? '').toLowerCase().split(',')) {
    let directive = part.trim();
    const colon = directive.indexOf(':');
    if (colon > 0 && !VALUED.has(directive.slice(0, colon).trim())) {
      applies = directive.slice(0, colon).trim() === BOT;
      directive = directive.slice(colon + 1).trim();
    }
    if (applies && blocks(directive)) return true;
  }
  return false;
}

/**
 * Whether a robots or googlebot meta tag blocks indexing. Returns null when
 * HTMLRewriter is not available (outside the Workers runtime).
 * @param {string} html
 * @returns {Promise<boolean | null>}
 */
export async function metaBlocks(html) {
  if (typeof HTMLRewriter === 'undefined') return null;
  let blocked = false;
  await new HTMLRewriter()
    .on('meta[name]', {
      /** @param {{ getAttribute: (name: string) => string | null }} element */
      element(element) {
        const name = element.getAttribute('name')?.trim().toLowerCase();
        if (name !== 'robots' && name !== BOT) return;
        if ((element.getAttribute('content') ?? '').toLowerCase().split(',').some((d) => blocks(d.trim()))) blocked = true;
      },
    })
    .transform(new Response(html))
    .arrayBuffer();
  return blocked;
}

/**
 * Whether robots.txt keeps Googlebot from a path: its own groups if there are
 * any, otherwise the groups for "*". The longest matching rule wins, and
 * "Allow" wins a tie (RFC 9309).
 * @param {string} text
 * @param {string} path  path and query, e.g. "/"
 */
export function robotsBlocks(text, path) {
  /** @type {Record<string, { allow: boolean, pattern: string }[]>} */
  const groups = {};
  /** @type {string[]} */
  let agents = [];
  let inRules = false;
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*/, '');
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === 'user-agent') {
      if (inRules) agents = [];
      inRules = false;
      const agent = value.toLowerCase();
      agents.push(agent);
      groups[agent] ??= [];
    } else if (key === 'allow' || key === 'disallow') {
      inRules = true;
      if (value) for (const agent of agents) groups[agent].push({ allow: key === 'allow', pattern: value });
    }
  }
  const rules = groups[BOT] ?? groups['*'] ?? [];
  let best = { length: -1, allow: true };
  for (const { allow, pattern } of rules) {
    if (!matches(pattern, path)) continue;
    if (pattern.length > best.length || (pattern.length === best.length && allow)) best = { length: pattern.length, allow };
  }
  return !best.allow;
}

/**
 * Matches a robots.txt pattern from the start of the path: "*" stands for any
 * characters and a final "$" for the end. Written without a regular
 * expression, so a hostile file cannot make it slow.
 * @param {string} pattern
 * @param {string} path
 */
function matches(pattern, path) {
  const anchored = pattern.endsWith('$');
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split('*');
  if (!path.startsWith(parts[0])) return false;
  let at = parts[0].length;
  if (parts.length === 1) return !anchored || at === path.length;
  const last = parts.length - 1;
  for (let i = 1; i < last; i++) {
    const found = path.indexOf(parts[i], at);
    if (found < 0) return false;
    at = found + parts[i].length;
  }
  if (anchored) return path.length - parts[last].length >= at && path.endsWith(parts[last]);
  return path.indexOf(parts[last], at) >= 0;
}

/**
 * @param {string} pageUrl
 * @returns {Promise<{ blocked: boolean | null, requests: number }>}  blocked: null when robots.txt could not be read
 */
async function checkRobots(pageUrl) {
  const url = new URL(pageUrl);
  let requests = 0;
  try {
    const result = await safeFetch(`${url.origin}/robots.txt`, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) }, { maxRedirects: ROBOTS_REDIRECTS });
    const { response } = result;
    requests = result.requests;
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      // No robots.txt means nothing is blocked; a server error says nothing.
      return { blocked: response.status >= 400 && response.status < 500 && response.status !== 429 ? false : null, requests };
    }
    return { blocked: robotsBlocks(await readText(response, MAX_ROBOTS_BYTES), `${url.pathname}${url.search}`), requests };
  } catch (err) {
    return { blocked: null, requests: requests || requestsOf(err) };
  }
}

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @returns {Promise<{ ok: boolean, metrics: { reasons: Record<typeof REASONS[number], boolean | null>, requests: number }, findings: { type: 'search_blocked', reason: string }[] }>}
 *   reasons: true when it blocks, false when it does not, null when unknown
 */
export async function check(site, _env) {
  const page = await fetchPage(site.url, { readBody: true });
  /** @type {Record<typeof REASONS[number], boolean | null>} */
  const reasons = { noindex_meta: null, noindex_header: null, robots_txt: null };
  let requests = page.requests ?? 1;
  if (page.status !== null && page.status < 400) {
    reasons.noindex_header = headerBlocks(page.headers?.get('x-robots-tag'));
    reasons.noindex_meta = page.body === null ? null : await metaBlocks(page.body);
    const robots = await checkRobots(page.finalUrl || site.url);
    reasons.robots_txt = robots.blocked;
    requests += robots.requests;
  }
  const findings = REASONS.filter((r) => reasons[r]).map((reason) => ({ type: /** @type {const} */ ('search_blocked'), reason }));
  return { ok: findings.length === 0, metrics: { reasons, requests }, findings };
}
