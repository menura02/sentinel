/**
 * SEO spam and cloaking detection.
 *
 * Fetches the homepage twice, as a regular browser and as a search engine
 * crawler, and reports:
 * - cloaking: the two versions differ markedly in text, or the crawler sees
 *   links to other sites that visitors do not
 * - redirect: either version ends up on an unrelated domain
 * - hidden_links: links to other sites inside elements hidden with CSS
 * - spam_keywords: phrases from the configurable list in the page text
 *
 * Only the reason, a few domain names and the matched phrases are returned;
 * the page itself is not kept.
 */
import { MAX_REDIRECTS, requestsOf, safeFetch } from '../net/safe-fetch.js';
import { readText } from '../checks/page.js';
import { registeredDomain } from './ct.js';

export const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const CRAWLER_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
/** Two fetches with their redirects. */
export const REQUESTS = 2 * (1 + MAX_REDIRECTS);
const TIMEOUT_MS = 10_000;
/** Pages are read and analysed up to this size, to stay within the CPU limit. */
const MAX_BYTES = 256 * 1024;
const MIN_WORDS = 40;
const SIMILARITY = 0.5;
const NEW_LINK_DOMAINS = 3;
/** Distinct link hosts examined per page. */
const MAX_HOSTS = 300;

export const REASONS = /** @type {const} */ (['cloaking', 'redirect', 'hidden_links', 'spam_keywords']);

/**
 * @param {string} url
 * @param {string} userAgent
 * @returns {Promise<{ page: { finalUrl: string, html: string } | null, requests: number }>}
 */
async function load(url, userAgent) {
  let requests = 0;
  try {
    const result = await safeFetch(url, {
      headers: { 'User-Agent': userAgent, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'tr,en;q=0.8' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const { response } = result;
    requests = result.requests;
    if (response.status >= 400) {
      await response.body?.cancel().catch(() => {});
      return { page: null, requests };
    }
    return { page: { finalUrl: result.url, html: await readText(response, MAX_BYTES) }, requests };
  } catch (err) {
    return { page: null, requests: requests || requestsOf(err) };
  }
}

/** @param {string} html */
export function visibleText(html) {
  return html
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase('tr');
}

/** @param {string} text */
export function words(text) {
  return new Set(text.match(/[\p{L}\p{N}]{3,}/gu) ?? []);
}

/**
 * Jaccard similarity of two word sets.
 * @param {Set<string>} a
 * @param {Set<string>} b
 */
export function similarity(a, b) {
  if (a.size === 0 && b.size === 0) return 1;
  let common = 0;
  for (const w of a) if (b.has(w)) common++;
  return common / (a.size + b.size - common);
}

/**
 * Registered domains of absolute links that point away from the site.
 * @param {string} html
 * @param {string} siteDomain
 */
export function externalLinkDomains(html, siteDomain) {
  /** @type {Map<string, string | null>} */
  const byHost = new Map();
  const out = new Set();
  for (const m of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*["']?https?:\/\/([^\/"'\s>:?#]+)/gi)) {
    const host = m[1].toLowerCase();
    if (!byHost.has(host)) {
      if (byHost.size >= MAX_HOSTS) break;
      byHost.set(host, domainOf(`https://${host}/`));
    }
    const domain = byHost.get(host);
    if (domain && domain !== siteDomain) out.add(domain);
  }
  return out;
}

const HIDDEN_STYLE = /style\s*=\s*["'][^"']*(display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(px|pt|em)?\s*(;|["'])|(left|top|text-indent)\s*:\s*-\d{3,}px|opacity\s*:\s*0(\.0+)?\s*(;|["'])|height\s*:\s*0(px)?\s*;[^"']*overflow\s*:\s*hidden)/i;

/**
 * Domains linked from inside elements hidden with inline CSS.
 * @param {string} html
 * @param {string} siteDomain
 */
export function hiddenLinkDomains(html, siteDomain) {
  const out = new Set();
  // Only opening tags with an inline style are tested, so the cost grows with
  // the number of styled tags rather than with every element on the page.
  for (const m of html.matchAll(/<(div|span|p|section|ul|li|font|a)\b([^>]*\bstyle\s*=[^>]*)>/gi)) {
    if (!HIDDEN_STYLE.test(m[2])) continue;
    const tag = m[1].toLowerCase();
    if (tag === 'a') {
      for (const d of externalLinkDomains(`<a ${m[2]}>`, siteDomain)) out.add(d);
      continue;
    }
    const start = (m.index ?? 0) + m[0].length;
    const chunk = html.slice(start, start + 4000);
    const end = chunk.search(new RegExp(`</${tag}\\s*>`, 'i'));
    for (const d of externalLinkDomains(end < 0 ? chunk : chunk.slice(0, end), siteDomain)) out.add(d);
  }
  return out;
}

/** @param {string} url */
function domainOf(url) {
  try {
    return registeredDomain(url) ?? new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Keyword list from the settings value: one phrase per line, blank lines and
 * #comments ignored.
 * @param {string | null | undefined} value
 */
export function parseKeywords(value) {
  return [...new Set(String(value ?? '').split('\n').map((l) => l.trim().toLocaleLowerCase('tr')).filter((l) => l && !l.startsWith('#') && l.length <= 100))].slice(0, 200);
}

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @param {{ keywords?: string[] }} [options]
 * @returns {Promise<{ ok: boolean, metrics: { checked: boolean, similarity: number | null, requests: number }, findings: { kind: 'seo_spam', subject: typeof REASONS[number], severity: 'critical', detail: string[] }[] }>}
 */
export async function check(site, _env, options = {}) {
  const keywords = options.keywords ?? [];
  const first = await load(site.url, BROWSER_UA);
  const second = await load(site.url, CRAWLER_UA);
  const requests = first.requests + second.requests;
  const browser = first.page;
  const crawler = second.page;
  if (!browser || !crawler) return { ok: true, metrics: { checked: false, similarity: null, requests }, findings: [] };

  const siteDomain = domainOf(site.url) ?? '';
  /** @type {Map<typeof REASONS[number], string[]>} */
  const reasons = new Map();

  const away = [browser.finalUrl, crawler.finalUrl].map(domainOf).filter((d) => d && d !== siteDomain);
  if (away.length) reasons.set('redirect', [...new Set(/** @type {string[]} */ (away))]);

  const browserText = visibleText(browser.html);
  const crawlerText = visibleText(crawler.html);
  const browserWords = words(browserText);
  const crawlerWords = words(crawlerText);
  const sim = similarity(browserWords, crawlerWords);
  const browserLinks = externalLinkDomains(browser.html, siteDomain);
  const crawlerOnly = [...externalLinkDomains(crawler.html, siteDomain)].filter((d) => !browserLinks.has(d));
  if ((sim < SIMILARITY && Math.max(browserWords.size, crawlerWords.size) >= MIN_WORDS) || crawlerOnly.length >= NEW_LINK_DOMAINS) {
    reasons.set('cloaking', crawlerOnly.slice(0, 5));
  }

  const hidden = new Set([...hiddenLinkDomains(browser.html, siteDomain), ...hiddenLinkDomains(crawler.html, siteDomain)]);
  if (hidden.size) reasons.set('hidden_links', [...hidden].slice(0, 5));

  const matched = keywords.filter((k) => browserText.includes(k) || crawlerText.includes(k));
  if (matched.length) reasons.set('spam_keywords', matched.slice(0, 5));

  const findings = [...reasons].map(([subject, detail]) => ({ kind: /** @type {const} */ ('seo_spam'), subject, severity: /** @type {const} */ ('critical'), detail }));
  return { ok: findings.length === 0, metrics: { checked: true, similarity: Math.round(sim * 100) / 100, requests }, findings };
}
