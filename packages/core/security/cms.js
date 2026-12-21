/**
 * CMS version check: reads the WordPress version a page announces in its
 * generator meta tag and compares it with the latest release from the
 * WordPress.org API. A page that announces no version is not judged.
 */
import { MAX_REDIRECTS } from '../net/safe-fetch.js';
import { fetchPage, readText, USER_AGENT } from '../checks/page.js';

export const LATEST_URL = 'https://api.wordpress.org/core/version-check/1.7/';
/** Homepage with its redirects, and the WordPress.org lookup. */
export const REQUESTS = 2 + MAX_REDIRECTS;
const TIMEOUT_MS = 10_000;

/**
 * WordPress version from a generator meta tag, e.g.
 * <meta name="generator" content="WordPress 6.4.2" />.
 * @param {string} html
 * @returns {string | null}
 */
export function wordpressVersion(html) {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/\bname\s*=\s*["']?generator\b/i.test(tag)) continue;
    const v = tag.match(/\bcontent\s*=\s*["']\s*WordPress\s+(\d+(?:\.\d+){1,2})\b/i);
    if (v) return v[1];
  }
  return null;
}

/**
 * Compares dotted versions numerically: negative when a is older than b.
 * @param {string} a
 * @param {string} b
 */
export function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Latest WordPress release, or null when the API cannot be read.
 * @returns {Promise<string | null>}
 */
export async function fetchLatestWordPress() {
  try {
    const response = await fetch(LATEST_URL, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const data = JSON.parse(await readText(response, 64 * 1024));
    const version = data?.offers?.[0]?.current ?? data?.offers?.[0]?.version;
    return typeof version === 'string' && /^\d+(\.\d+){1,2}$/.test(version) ? version : null;
  } catch {
    return null;
  }
}

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @param {{ latest?: () => Promise<string | null> }} [options]  source of the latest release (cached by the caller)
 * @returns {Promise<{ ok: boolean, metrics: { checked: boolean, cms: string | null, version: string | null, latest: string | null, requests: number }, findings: { kind: 'outdated_cms', subject: string, severity: 'high' }[] }>}
 */
export async function check(site, _env, options = {}) {
  const page = await fetchPage(site.url, { readBody: true });
  let requests = page.requests ?? 1;
  if (page.status === null || page.status >= 400 || page.body === null) {
    return { ok: true, metrics: { checked: false, cms: null, version: null, latest: null, requests }, findings: [] };
  }
  const version = wordpressVersion(page.body);
  if (!version) return { ok: true, metrics: { checked: true, cms: null, version: null, latest: null, requests }, findings: [] };
  const latestSource = options.latest ?? (async () => {
    requests++;
    return fetchLatestWordPress();
  });
  const latest = await latestSource();
  if (!latest) return { ok: true, metrics: { checked: false, cms: 'WordPress', version, latest: null, requests }, findings: [] };
  const behind = compareVersions(version, latest) < 0;
  return {
    ok: !behind,
    metrics: { checked: true, cms: 'WordPress', version, latest, requests },
    findings: behind ? [{ kind: /** @type {const} */ ('outdated_cms'), subject: 'WordPress', severity: /** @type {const} */ ('high') }] : [],
  };
}
