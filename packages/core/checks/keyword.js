/**
 * Keyword check: catches error pages that still return HTTP 200.
 *
 * A site may set an expected word that must appear on the page (`keyword`) and an
 * error word that must not (`error_keyword`). Matching is a case-insensitive
 * substring search on the page source. The check runs only on pages that loaded;
 * when the site is down the uptime check already reports it.
 */
import { fetchPage } from './page.js';

/**
 * @typedef {object} KeywordMetrics
 * @property {boolean | null} keyword_ok   false when a rule failed, true when all passed, null when not evaluated
 * @property {boolean | null} keyword_found       whether the expected word appeared (null when none is set)
 * @property {boolean | null} error_keyword_found whether the error word appeared (null when none is set)
 */

/**
 * @param {{ url: string, keyword?: string | null, error_keyword?: string | null }} site
 * @param {object} [_env]
 * @param {{ page?: import('./page.js').Page }} [options]
 * @returns {Promise<{ ok: boolean, metrics: KeywordMetrics, findings: { type: 'keyword', reason: 'missing' | 'error_word' }[] }>}
 */
export async function check(site, _env, options = {}) {
  const keyword = clean(site.keyword);
  const errorKeyword = clean(site.error_keyword);
  const notEvaluated = { ok: true, metrics: { keyword_ok: null, keyword_found: null, error_keyword_found: null }, findings: [] };
  if (!keyword && !errorKeyword) return notEvaluated;

  const page = options.page ?? (await fetchPage(site.url, { readBody: true }));
  if (page.body === null || page.status === null || page.status >= 400) return notEvaluated;

  const text = page.body.toLowerCase();
  const keyword_found = keyword ? text.includes(keyword.toLowerCase()) : null;
  const error_keyword_found = errorKeyword ? text.includes(errorKeyword.toLowerCase()) : null;

  /** @type {{ type: 'keyword', reason: 'missing' | 'error_word' }[]} */
  const findings = [];
  if (keyword_found === false) findings.push({ type: 'keyword', reason: 'missing' });
  if (error_keyword_found === true) findings.push({ type: 'keyword', reason: 'error_word' });

  const ok = findings.length === 0;
  return { ok, metrics: { keyword_ok: ok, keyword_found, error_keyword_found }, findings };
}

/** True when the site has a keyword rule, so the page body must be read. */
export function needsBody(site) {
  return Boolean(clean(site.keyword) || clean(site.error_keyword));
}

/** @param {string | null | undefined} value */
function clean(value) {
  const v = (value ?? '').trim();
  return v.length > 0 ? v : null;
}
