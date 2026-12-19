/**
 * API checks: request options (method, headers, body, an Authorization header
 * from a secret), the expected status and JSON assertions on the response.
 *
 * The dashboard edits headers and assertions as text, one per line; they are
 * stored as JSON. Nothing here is secret: credentials go in the auth secret,
 * whose value is read from env only when the request is sent.
 */

export const HTTP_METHODS = /** @type {const} */ (['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
/** Methods that may carry a request body. */
export const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
export const MAX_HEADERS = 10;
export const MAX_ASSERTIONS = 10;
export const MAX_BODY = 10_000;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
/** Headers that are set by Sentinel, by the runtime, or that carry credentials (use the auth secret). */
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'authorization', 'proxy-authorization', 'cookie', 'user-agent']);
export const AUTH_SECRET = /^CHECK_[A-Z0-9_]{1,58}$/;
const OPERATORS = ['==', '!=', 'contains', 'exists', '!exists', '<', '>'];
const PATH = /^[A-Za-z0-9_$-]+(\[\d{1,4}\])*(\.[A-Za-z0-9_$-]+(\[\d{1,4}\])*)*$/;

/**
 * "Name: value" lines to a header object.
 * @param {unknown} text
 * @returns {{ ok: true, value: Record<string, string> | null } | { ok: false, error: string }}
 */
export function parseHeaderLines(text) {
  if (text == null || text === '') return { ok: true, value: null };
  if (typeof text !== 'string' || text.length > 5000) return { ok: false, error: 'invalid_headers' };
  /** @type {Record<string, string>} */
  const headers = {};
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length > MAX_HEADERS) return { ok: false, error: 'invalid_headers' };
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon < 1) return { ok: false, error: 'invalid_headers' };
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (!HEADER_NAME.test(name) || value.length > 1000 || /[\r\n\0]/.test(value)) return { ok: false, error: 'invalid_headers' };
    if (FORBIDDEN_HEADERS.has(name.toLowerCase()) || name.toLowerCase().startsWith('cf-')) return { ok: false, error: 'forbidden_header' };
    headers[name] = value;
  }
  return { ok: true, value: lines.length > 0 ? headers : null };
}

/** @param {Record<string, string> | null} headers */
export function formatHeaderLines(headers) {
  return headers ? Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\n') : '';
}

/**
 * "200", "200-299", "2xx" or a comma-separated list of those, normalized; null for the default (below 400).
 * @param {unknown} spec
 * @returns {{ ok: true, value: string | null } | { ok: false, error: string }}
 */
export function parseStatusSpec(spec) {
  if (spec == null || (typeof spec === 'string' && spec.trim() === '')) return { ok: true, value: null };
  if (typeof spec !== 'string' || spec.length > 100) return { ok: false, error: 'invalid_status' };
  const parts = spec.split(',').map((p) => p.trim().toLowerCase()).filter(Boolean);
  if (parts.length === 0 || parts.length > 10) return { ok: false, error: 'invalid_status' };
  for (const part of parts) {
    const range = statusRange(part);
    if (!range) return { ok: false, error: 'invalid_status' };
  }
  return { ok: true, value: parts.join(',') };
}

/** @param {string} part @returns {[number, number] | null} */
function statusRange(part) {
  let m = part.match(/^([1-5])xx$/);
  if (m) return [Number(m[1]) * 100, Number(m[1]) * 100 + 99];
  m = part.match(/^(\d{3})(?:-(\d{3}))?$/);
  if (!m) return null;
  const from = Number(m[1]);
  const to = m[2] ? Number(m[2]) : from;
  if (from < 100 || to > 599 || from > to) return null;
  return [from, to];
}

/**
 * @param {number} status
 * @param {string | null | undefined} spec  normalized spec, or null for "below 400"
 */
export function statusMatches(status, spec) {
  if (!spec) return status < 400;
  return spec.split(',').some((part) => {
    const range = statusRange(part);
    return range !== null && status >= range[0] && status <= range[1];
  });
}

/**
 * @typedef {{ path: string, op: '==' | '!=' | 'contains' | 'exists' | '!exists' | '<' | '>', value?: string }} Assertion
 */

/**
 * "path operator [value]" lines, for example `status == ok`, `data.items[0].id exists`, `count > 0`.
 * A leading `$.` on the path is allowed and dropped.
 * @param {unknown} text
 * @returns {{ ok: true, value: Assertion[] | null } | { ok: false, error: string }}
 */
export function parseAssertionLines(text) {
  if (text == null || text === '') return { ok: true, value: null };
  if (typeof text !== 'string' || text.length > 5000) return { ok: false, error: 'invalid_assertions' };
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length > MAX_ASSERTIONS) return { ok: false, error: 'invalid_assertions' };
  /** @type {Assertion[]} */
  const out = [];
  for (const line of lines) {
    const m = line.match(/^(\S+)\s+(==|!=|contains|exists|!exists|<|>)(?:\s+(.*))?$/);
    if (!m) return { ok: false, error: 'invalid_assertions' };
    const path = m[1].replace(/^\$\.?/, '');
    const op = /** @type {Assertion['op']} */ (m[2]);
    const value = m[3]?.trim();
    if (!PATH.test(path) || !OPERATORS.includes(op)) return { ok: false, error: 'invalid_assertions' };
    const needsValue = op !== 'exists' && op !== '!exists';
    if (needsValue && (value === undefined || value === '' || value.length > 200)) return { ok: false, error: 'invalid_assertions' };
    if (!needsValue && value) return { ok: false, error: 'invalid_assertions' };
    if ((op === '<' || op === '>') && !Number.isFinite(Number(value))) return { ok: false, error: 'invalid_assertions' };
    out.push(needsValue ? { path, op, value } : { path, op });
  }
  return { ok: true, value: out.length > 0 ? out : null };
}

/** @param {Assertion[] | null} assertions */
export function formatAssertionLines(assertions) {
  return assertions ? assertions.map((a) => [a.path, a.op, a.value].filter((x) => x !== undefined).join(' ')).join('\n') : '';
}

/**
 * Reads a dotted path such as `data.items[0].id` from parsed JSON.
 * @param {unknown} root
 * @param {string} path
 * @returns {{ found: boolean, value?: unknown }}
 */
export function readPath(root, path) {
  let current = root;
  for (const token of path.match(/[^.[\]]+|\[\d+\]/g) ?? []) {
    if (token.startsWith('[')) {
      const index = Number(token.slice(1, -1));
      if (!Array.isArray(current) || index >= current.length) return { found: false };
      current = current[index];
    } else {
      if (current === null || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, token)) return { found: false };
      current = /** @type {Record<string, unknown>} */ (current)[token];
    }
  }
  return { found: true, value: current };
}

/**
 * The value compared with an assertion's text: strings as they are, other values as JSON.
 * @param {unknown} v
 */
function asText(v) {
  return typeof v === 'string' ? v : JSON.stringify(v);
}

/**
 * @param {string | null} body  response text
 * @param {Assertion[]} assertions
 * @returns {string | null}  null when every assertion holds, otherwise an error code
 *   (`invalid_json`, or `assertion:<path>` for the first one that fails)
 */
export function evaluateAssertions(body, assertions) {
  if (!assertions || assertions.length === 0) return null;
  let json;
  try {
    json = JSON.parse(body ?? '');
  } catch {
    return 'invalid_json';
  }
  for (const a of assertions) {
    const { found, value } = readPath(json, a.path);
    let ok;
    switch (a.op) {
      case 'exists': ok = found; break;
      case '!exists': ok = !found; break;
      case '==': ok = found && asText(value) === a.value; break;
      case '!=': ok = !found || asText(value) !== a.value; break;
      case 'contains':
        ok = found && (Array.isArray(value) ? value.some((v) => asText(v) === a.value) : asText(value).includes(/** @type {string} */ (a.value)));
        break;
      case '<': ok = found && typeof value === 'number' && value < Number(a.value); break;
      case '>': ok = found && typeof value === 'number' && value > Number(a.value); break;
      default: ok = false;
    }
    if (!ok) return `assertion:${a.path}`;
  }
  return null;
}

/**
 * The fetch options for a site: method, headers and body, plus the
 * Authorization header from the auth secret when one is set.
 * @param {{ http_method?: string | null, request_headers?: string | null, request_body?: string | null, auth_secret?: string | null }} site
 * @param {Record<string, any>} env
 * @returns {{ method: string, headers: Record<string, string>, body: string | undefined, missingSecret: boolean }}
 */
export function requestOptions(site, env) {
  const method = HTTP_METHODS.includes(/** @type {any} */ (site.http_method)) ? String(site.http_method) : 'GET';
  /** @type {Record<string, string>} */
  let headers = {};
  try {
    const parsed = site.request_headers ? JSON.parse(site.request_headers) : null;
    if (parsed && typeof parsed === 'object') headers = parsed;
  } catch {
    headers = {};
  }
  let missingSecret = false;
  if (site.auth_secret) {
    const value = typeof env[site.auth_secret] === 'string' ? env[site.auth_secret].trim() : '';
    if (value) headers = { ...headers, Authorization: value };
    else missingSecret = true;
  }
  const body = BODY_METHODS.has(method) && site.request_body ? site.request_body : undefined;
  if (body !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
    headers = { ...headers, 'Content-Type': 'application/json' };
  }
  return { method, headers, body, missingSecret };
}
