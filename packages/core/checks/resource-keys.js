/**
 * Stable names for what a page loads. A page often writes a new nonce, version
 * or build hash into its addresses and inline scripts on every load; those
 * parts are replaced with `*`, so only a real change gives a new key.
 */

/** Query parameters that carry a version or a cache buster. */
const VOLATILE = new Set([
  'v', 'ver', 'version', 'rev', 'revision', 'build', 'release', 'hash', 'h', 't', 'ts', 'time', 'timestamp', '_', '_t', '_v', '_ts',
  'cb', 'cache', 'cachebuster', 'cache_buster', 'bust', 'nocache', 'rand', 'random', 'rnd', 'nonce', '_wpnonce', 'token', 'csrf', 'sid', 'session',
]);
const MAX_KEY = 500;

/**
 * Whether a piece of an address is a generated value rather than a name.
 * @param {string} text  letters and digits only
 */
function isGenerated(text) {
  if (/^\d{8,}$/.test(text)) return true;
  if (/^[0-9a-f]{8,}$/i.test(text) && /\d/.test(text)) return true;
  if (text.length < 8) return false;
  const upper = text.replace(/[^A-Z]/g, '').length;
  const lower = text.replace(/[^a-z]/g, '').length;
  // Build hashes such as BxY3kz9A mix cases and digits; names such as jQuery3 are shorter or hardly do.
  return upper >= 2 && lower >= 2 && (/\d/.test(text) || (text.length <= 12 && upper >= 3 && !/^[A-Z]?[a-z]{3,}/.test(text)));
}

/** @param {string} segment  one part of a path */
function stableSegment(segment) {
  // A whole segment such as a build id, which may hold dashes: /_next/static/x8Kd-2_fQz…/
  if (/^[\w-]{16,}$/.test(segment) && /\d/.test(segment) && /[a-z]/.test(segment) && /[A-Z].*[A-Z]/.test(segment)) return '*';
  return segment
    .replace(/\d+(?:\.\d+)+/g, '*')
    .replace(/[A-Za-z0-9]+/g, (part) => (isGenerated(part) ? '*' : part));
}

/**
 * The key of an address: host, path and the query parameters that matter,
 * without generated parts. The scheme is left out.
 * @param {URL} url
 */
export function resourceKey(url) {
  const path = url.pathname.split('/').map(stableSegment).join('/');
  const params = [...url.searchParams]
    .filter(([name]) => !VOLATILE.has(name.toLowerCase()))
    .map(([name, value]) => `${name}=${value.split('/').map(stableSegment).join('/')}`)
    .sort();
  const key = url.host.toLowerCase() + path + (params.length ? `?${params.join('&')}` : '');
  return key.length > MAX_KEY ? `${key.slice(0, MAX_KEY - 1)}…` : key;
}

/**
 * The code of an inline script without its data: strings are emptied, numbers
 * become 0. Nonces, timestamps, prices and carts do not change it; new code does.
 * @param {string} code
 */
export function skeleton(code) {
  return code
    // An escape outside a string is stepped over, which keeps this linear on hostile input.
    .replace(/\\.|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, (m) => (m[0] === '\\' ? m : '""'))
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{16,}\b/gi, '0')
    .replace(/\b\d[\d.]*\b/g, '0')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Hosts named in a script, for the person reviewing it.
 * @param {string} code
 */
export function hostsIn(code) {
  const hosts = new Set();
  for (const [, host] of code.replace(/\\\//g, '/').matchAll(/\/\/([a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){1,8})/gi)) {
    if (/\.[a-z][a-z0-9-]+$/i.test(host)) hosts.add(host.toLowerCase());
    if (hosts.size >= 10) break;
  }
  return [...hosts].sort();
}
