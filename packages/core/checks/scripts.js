/**
 * Script change detection.
 *
 * Collects the domains of every <script src> and <iframe src> on the page with
 * Cloudflare's HTMLRewriter. The first scan of a site becomes its approved list;
 * a later scan that finds a domain not on the list reports a `new_script`
 * finding, a common first sign of a hacked site. The dashboard can approve the
 * domain or keep it flagged.
 */
import { fetchPage } from './page.js';
import { resolveBase } from './resources.js';

/**
 * Domains (lower-case host names) of external scripts and iframes in the HTML.
 * Relative sources resolve against the page URL (or its <base>), so the site's own host counts too.
 * Returns null when HTMLRewriter is not available (outside the Workers runtime).
 * @param {string} html
 * @param {string} baseUrl
 * @returns {Promise<string[] | null>}
 */
export async function extractScriptDomains(html, baseUrl) {
  if (typeof HTMLRewriter === 'undefined') return null;
  /** @type {Set<string>} */
  const domains = new Set();
  /** @type {string[]} */
  const sources = [];
  let base = null;
  const handler = {
    /** @param {{ getAttribute: (name: string) => string | null }} element */
    element(element) {
      const src = element.getAttribute('src');
      if (src) sources.push(src);
    },
  };
  // HTMLRewriter streams the document natively, which keeps CPU time low.
  await new HTMLRewriter().on('base[href]', { element: (e) => { base ??= e.getAttribute('href'); } }).on('script[src]', handler).on('iframe[src]', handler).transform(new Response(html)).arrayBuffer();
  const from = resolveBase(base, baseUrl);
  for (const src of sources) {
    const host = hostOf(src, from);
    if (host) domains.add(host);
  }
  return [...domains].sort();
}

/**
 * @param {string | null} src
 * @param {string} baseUrl
 */
export function hostOf(src, baseUrl) {
  if (!src) return null;
  try {
    const url = new URL(src.trim(), baseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.hostname.toLowerCase().replace(/\.$/, '') || null;
  } catch {
    return null;
  }
}

/**
 * @typedef {object} ScriptMetrics
 * @property {string[] | null} domains  domains found on the page, or null when not evaluated
 * @property {boolean} first_scan       true when this scan creates the approved list
 */

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @param {{ page?: import('./page.js').Page, baseline?: string[] | null }} [options]
 *   baseline: domains already known for the site (approved or pending), or null
 *   when the site has never been scanned
 * @returns {Promise<{ ok: boolean, metrics: ScriptMetrics, findings: { type: 'new_script', domain: string }[] }>}
 */
export async function check(site, _env, options = {}) {
  const notEvaluated = { ok: true, metrics: { domains: null, first_scan: false }, findings: [] };
  const page = options.page ?? (await fetchPage(site.url, { readBody: true }));
  if (page.body === null || page.status === null || page.status >= 400) return notEvaluated;
  const type = page.headers?.get('content-type') ?? '';
  if (type && !/html/i.test(type)) return notEvaluated;

  const domains = await extractScriptDomains(page.body, page.finalUrl || site.url);
  if (domains === null) return notEvaluated;

  if (options.baseline == null) return { ok: true, metrics: { domains, first_scan: true }, findings: [] };
  const known = new Set(options.baseline);
  const findings = domains.filter((d) => !known.has(d)).map((domain) => ({ type: /** @type {const} */ ('new_script'), domain }));
  return { ok: findings.length === 0, metrics: { domains, first_scan: false }, findings };
}
