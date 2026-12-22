/**
 * Security header check.
 *
 * Records which of six common security headers the page sends and their values, and reports a
 * finding for each header that was present in the previous check but is missing
 * now. The check runs only on pages that loaded with a status below 400, so an
 * error page from a proxy does not look like a lost header.
 */
import { MAX_HEADER_VALUE } from '../security/score-rules.js';
import { fetchPage } from './page.js';

/** The six headers Sentinel looks for, in display order. */
export const SECURITY_HEADERS = /** @type {const} */ ([
  'Strict-Transport-Security',
  'Content-Security-Policy',
  'X-Frame-Options',
  'X-Content-Type-Options',
  'Referrer-Policy',
  'Permissions-Policy',
]);

/**
 * @typedef {object} HeaderMetrics
 * @property {string[] | null} present  security headers the page sent, or null when not evaluated
 * @property {Record<string, string> | null} values  their values, for the security grade
 * @property {string[] | null} missing  security headers the page did not send, or null when not evaluated
 */

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @param {{ page?: import('./page.js').Page, previous?: string[] | null }} [options]
 *   previous: header names present in the last check (site_state.headers)
 * @returns {Promise<{ ok: boolean, metrics: HeaderMetrics, findings: { type: 'header_lost', header: string }[] }>}
 */
export async function check(site, _env, options = {}) {
  const page = options.page ?? (await fetchPage(site.url));
  if (!page.headers || page.status === null || page.status >= 400) {
    return { ok: true, metrics: { present: null, missing: null, values: null }, findings: [] };
  }

  const present = SECURITY_HEADERS.filter((name) => hasValue(page.headers, name));
  const missing = SECURITY_HEADERS.filter((name) => !present.includes(name));
  const values = Object.fromEntries(present.map((name) => [name, String(page.headers?.get(name)).trim().slice(0, MAX_HEADER_VALUE)]));
  const previous = new Set(options.previous ?? []);
  const findings = missing.filter((name) => previous.has(name)).map((header) => ({ type: /** @type {const} */ ('header_lost'), header }));

  return { ok: findings.length === 0, metrics: { present, missing, values }, findings };
}

/**
 * Parses the JSON list stored in site_state.headers, ignoring anything unexpected.
 * @param {string | null | undefined} json
 * @returns {string[] | null}
 */
export function parseStoredHeaders(json) {
  if (!json) return null;
  try {
    const list = JSON.parse(json);
    return Array.isArray(list) ? list.filter((h) => SECURITY_HEADERS.includes(h)) : null;
  } catch {
    return null;
  }
}

/**
 * @param {Headers} headers
 * @param {string} name
 */
function hasValue(headers, name) {
  const value = headers.get(name);
  return value !== null && value.trim() !== '';
}
