/**
 * security.txt check (RFC 9116): looks for /.well-known/security.txt, then
 * /security.txt. The file counts when it is plain text with at least one
 * Contact: line; an Expires: date in the past makes it 'expired'. Only that
 * result is kept, not the file.
 */
import { requestsOf, safeFetch } from '../net/safe-fetch.js';
import { readText, USER_AGENT } from '../checks/page.js';

const MAX_REDIRECTS = 2;
const TIMEOUT_MS = 8_000;
const MAX_BYTES = 32 * 1024;
const PATHS = ['/.well-known/security.txt', '/security.txt'];
export const REQUESTS = PATHS.length * (1 + MAX_REDIRECTS);

/**
 * @param {string} text
 * @param {number} now
 * @returns {'ok' | 'expired' | null}  null when it is not a security.txt
 */
export function evaluate(text, now) {
  if (/^\s*</.test(text) || !/^Contact:\s*\S+/im.test(text)) return null;
  const expires = text.match(/^Expires:\s*(\S+)/im)?.[1];
  if (expires) {
    const at = Date.parse(expires);
    if (!Number.isNaN(at) && at < now) return 'expired';
  }
  return 'ok';
}

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @param {{ now?: number }} [options]
 * @returns {Promise<{ ok: boolean, metrics: { security_txt: 'ok' | 'missing' | 'expired' | null, requests: number }, findings: [] }>}
 */
export async function check(site, _env, options = {}) {
  const now = options.now ?? Date.now();
  const origin = new URL(site.url).origin;
  let requests = 0;
  let unreachable = 0;
  for (const path of PATHS) {
    let response;
    try {
      const result = await safeFetch(origin + path, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/plain' }, signal: AbortSignal.timeout(TIMEOUT_MS) }, { maxRedirects: MAX_REDIRECTS });
      response = result.response;
      requests += result.requests;
    } catch (err) {
      requests += requestsOf(err);
      unreachable++;
      continue;
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      continue;
    }
    let result = null;
    try {
      result = evaluate(await readText(response, MAX_BYTES), now);
    } catch {
      unreachable++;
      continue;
    }
    if (result) return { ok: result === 'ok', metrics: { security_txt: result, requests }, findings: [] };
  }
  // when every request failed, the answer is unknown rather than missing
  const value = unreachable === PATHS.length ? null : 'missing';
  return { ok: value !== 'missing', metrics: { security_txt: value, requests }, findings: [] };
}
