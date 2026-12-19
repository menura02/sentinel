/**
 * Cookie flag check: every cookie the page sets should carry Secure, HttpOnly
 * and SameSite. Only cookie names and flags are kept, never values.
 */
import { fetchPage } from './page.js';

/** @typedef {{ name: string, secure: boolean, httponly: boolean, samesite: string | null }} CookieFlags */

/**
 * Parses Set-Cookie header values.
 * @param {string[]} setCookies
 * @returns {CookieFlags[]}
 */
export function parseSetCookies(setCookies) {
  /** @type {Map<string, CookieFlags>} */
  const byName = new Map();
  for (const line of setCookies) {
    const [pair, ...attrs] = line.split(';');
    const eq = pair.indexOf('=');
    const name = (eq >= 0 ? pair.slice(0, eq) : pair).trim();
    if (!name || name.length > 256) continue;
    const flags = { name, secure: false, httponly: false, samesite: /** @type {string | null} */ (null) };
    for (const attr of attrs) {
      const [key, ...rest] = attr.split('=');
      const k = key.trim().toLowerCase();
      if (k === 'secure') flags.secure = true;
      else if (k === 'httponly') flags.httponly = true;
      else if (k === 'samesite') flags.samesite = normalizeSameSite(rest.join('='));
    }
    byName.set(name, flags);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** @param {string} value */
function normalizeSameSite(value) {
  const v = value.trim().toLowerCase();
  return v === 'strict' ? 'Strict' : v === 'lax' ? 'Lax' : v === 'none' ? 'None' : null;
}

/**
 * Flags a cookie is missing.
 * @param {CookieFlags} c
 * @returns {string[]}
 */
export function missingFlags(c) {
  const missing = [];
  if (!c.secure) missing.push('Secure');
  if (!c.httponly) missing.push('HttpOnly');
  if (!c.samesite) missing.push('SameSite');
  return missing;
}

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @param {{ page?: import('./page.js').Page, previous?: CookieFlags[] | null }} [options]
 *   previous: cookies recorded in the last check; a cookie that was already weak is not reported again
 * @returns {Promise<{ ok: boolean, metrics: { cookies: CookieFlags[] | null }, findings: { type: 'weak_cookie', cookie: string, missing: string[] }[] }>}
 */
export async function check(site, _env, options = {}) {
  const page = options.page ?? (await fetchPage(site.url));
  if (!page.headers || page.status === null || page.status >= 400) return { ok: true, metrics: { cookies: null }, findings: [] };

  const headers = /** @type {Headers & { getSetCookie?: () => string[] }} */ (page.headers);
  const cookies = parseSetCookies(typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : []);
  const before = new Map((options.previous ?? []).map((c) => [c.name, missingFlags(c).join(',')]));

  const findings = [];
  for (const c of cookies) {
    const missing = missingFlags(c);
    if (missing.length === 0) continue;
    // Report a cookie when it is new and weak, or weaker than before.
    const was = before.get(c.name);
    if (was !== undefined && missing.every((m) => was.split(',').includes(m))) continue;
    findings.push({ type: /** @type {const} */ ('weak_cookie'), cookie: c.name, missing });
  }
  return { ok: cookies.every((c) => missingFlags(c).length === 0), metrics: { cookies }, findings };
}
