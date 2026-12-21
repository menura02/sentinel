/**
 * Exposed file scan: requests a short list of paths that should never be
 * public and checks whether the answer looks like the real file. Only the
 * first bytes are read, they are compared with the file's signature and then
 * dropped: the content itself is never returned or stored, because it may be
 * a secret.
 */
import { fetchPublic } from '../net/safe-fetch.js';
import { USER_AGENT } from '../checks/page.js';

const TIMEOUT_MS = 8_000;
const SNIFF_BYTES = 1024;

const notHtml = (/** @type {string} */ text) => !/^\s*<(!doctype|html|head|body)\b/i.test(text);

/** @type {{ path: string, matches: (text: string) => boolean }[]} */
export const PATHS = [
  { path: '/.git/HEAD', matches: (t) => /^(ref: refs\/|[0-9a-f]{40}\s*$)/.test(t) },
  { path: '/.git/config', matches: (t) => /^\s*\[(core|remote|branch)\b/m.test(t) && notHtml(t) },
  { path: '/.env', matches: (t) => notHtml(t) && /^\s*(export\s+)?[A-Z][A-Z0-9_]*\s*=/m.test(t) },
  { path: '/wp-content/debug.log', matches: (t) => /PHP (Fatal error|Warning|Notice|Parse error|Deprecated)/.test(t) },
  { path: '/.DS_Store', matches: (t) => t.startsWith('\0\0\0\u0001Bud1') },
  { path: '/phpinfo.php', matches: (t) => /<title>(phpinfo\(\)|PHP \d[^<]*phpinfo)/i.test(t) || /class="e">PHP Version/.test(t) },
  { path: '/info.php', matches: (t) => /<title>(phpinfo\(\)|PHP \d[^<]*phpinfo)/i.test(t) || /class="e">PHP Version/.test(t) },
  { path: '/backup.zip', matches: (t) => t.startsWith('PK\u0003\u0004') },
  { path: '/backup.sql', matches: sqlDump },
  { path: '/db.sql', matches: sqlDump },
  { path: '/dump.sql', matches: sqlDump },
];
export const REQUESTS = PATHS.length;

/** @param {string} t */
function sqlDump(t) {
  return notHtml(t) && /(^-- (MySQL|MariaDB) dump|^-- PostgreSQL database dump|^\s*(CREATE TABLE|INSERT INTO|DROP TABLE)\b)/im.test(t);
}

/**
 * First bytes of a body, decoded byte by byte so binary signatures survive.
 * @param {Response} response
 */
async function sniff(response) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const bytes = new Uint8Array(SNIFF_BYTES);
  let length = 0;
  while (length < SNIFF_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    const take = Math.min(value.byteLength, SNIFF_BYTES - length);
    bytes.set(value.subarray(0, take), length);
    length += take;
  }
  await reader.cancel().catch(() => {});
  let text = '';
  for (let i = 0; i < length; i++) text += String.fromCharCode(bytes[i]);
  return text;
}

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @returns {Promise<{ ok: boolean, metrics: { exposed: string[], clean: string[], requests: number }, findings: { kind: 'exposed_file', subject: string, severity: 'critical' }[] }>}
 */
export async function check(site, _env) {
  const origin = new URL(site.url).origin;
  /** @type {string[]} */
  const exposed = [];
  /** @type {string[]} */
  const clean = [];
  for (const { path, matches } of PATHS) {
    let response;
    try {
      response = await fetchPublic(origin + path, {
        headers: { 'User-Agent': USER_AGENT, Range: `bytes=0-${SNIFF_BYTES - 1}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      continue; // unknown this time: neither reported nor cleared
    }
    if (response.status !== 200 && response.status !== 206) {
      await response.body?.cancel().catch(() => {});
      clean.push(path);
      continue;
    }
    let head = '';
    try {
      head = await sniff(response);
    } catch {
      continue;
    }
    (matches(head) ? exposed : clean).push(path);
  }
  return {
    ok: exposed.length === 0,
    metrics: { exposed, clean, requests: PATHS.length },
    findings: exposed.map((subject) => ({ kind: /** @type {const} */ ('exposed_file'), subject, severity: /** @type {const} */ ('critical') })),
  };
}
