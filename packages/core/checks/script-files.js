/**
 * Script content: downloads the script files a page loads and hashes them, so
 * a file changed in place at an approved address is noticed, and reads which
 * libraries the files name in their comments. Only the hash and those names
 * are returned; the content is never kept.
 */
import { fetchPublic, MAX_REDIRECTS } from '../net/safe-fetch.js';
import { bannerLibraries } from '../security/libraries.js';
import { fetchPage, USER_AGENT } from './page.js';

/** Most script files downloaded in one scan. */
export const MAX_FILES = 8;
/** Most requests one scan can make: the page with its redirects, and the files. */
export const REQUESTS = 1 + MAX_REDIRECTS + MAX_FILES;
/** Most bytes hashed per file; a change after this point is not noticed. */
export const MAX_FILE_BYTES = 512 * 1024;
/** No further file is started past this total, because hashing uses CPU time. */
export const MAX_TOTAL_BYTES = 1536 * 1024;
const MAX_URL = 2048;
const TIMEOUT_MS = 8_000;

/**
 * Absolute http(s) URLs of every <script src>, without fragments, in document
 * order. Returns null when HTMLRewriter is not available (outside the Workers
 * runtime).
 * @param {string} html
 * @param {string} baseUrl
 * @returns {Promise<string[] | null>}
 */
export async function extractScriptUrls(html, baseUrl) {
  if (typeof HTMLRewriter === 'undefined') return null;
  /** @type {Set<string>} */
  const urls = new Set();
  await new HTMLRewriter()
    .on('script[src]', {
      /** @param {{ getAttribute: (name: string) => string | null }} element */
      element(element) {
        const src = element.getAttribute('src');
        if (!src) return;
        try {
          const url = new URL(src.trim(), baseUrl);
          url.hash = '';
          if ((url.protocol === 'https:' || url.protocol === 'http:') && url.href.length <= MAX_URL) urls.add(url.href);
        } catch {}
      },
    })
    .transform(new Response(html))
    .arrayBuffer();
  return [...urls];
}

/**
 * Downloads one script and hashes it. Anything that is not a plain 200 answer
 * with a non-HTML body is skipped: an error page is not a changed script.
 * @param {string} url
 * @returns {Promise<{ hash: string, bytes: number, libraries: import('../security/libraries.js').Library[] } | null>}
 */
export async function hashScript(url) {
  try {
    const response = await fetchPublic(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: '*/*' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status !== 200 || !response.body || /html/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const data = await readBytes(response.body, MAX_FILE_BYTES);
    if (data.byteLength === 0) return null;
    const digest = await crypto.subtle.digest('SHA-256', data);
    return { hash: [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join(''), bytes: data.byteLength, libraries: bannerLibraries(new TextDecoder('latin1').decode(data)) };
  } catch {
    return null;
  }
}

/**
 * @param {ReadableStream<Uint8Array>} stream
 * @param {number} limit
 */
async function readBytes(stream, limit) {
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  while (size < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = value.subarray(0, limit - size);
    chunks.push(chunk);
    size += chunk.byteLength;
  }
  await reader.cancel().catch(() => {});
  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return data;
}

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @param {{ known?: Map<string, { hash: string, last_seen: number }> }} [options]
 *   known: the files on record. Files never scanned come first, then those
 *   scanned longest ago, so a page with many scripts is covered over a few days.
 * @returns {Promise<{ ok: boolean, metrics: { files: { url: string, hash: string, libraries: import('../security/libraries.js').Library[] }[] | null, urls: string[], requests: number }, findings: { type: 'script_changed', url: string }[] }>}
 */
export async function check(site, _env, options = {}) {
  const known = options.known ?? new Map();
  const page = await fetchPage(site.url, { readBody: true });
  let requests = page.requests ?? 1;
  const type = page.headers?.get('content-type') ?? '';
  const readable = page.status !== null && page.status < 400 && page.body !== null && (!type || /html/i.test(type));
  const urls = readable ? await extractScriptUrls(/** @type {string} */ (page.body), page.finalUrl || site.url) : null;
  if (urls === null) return { ok: true, metrics: { files: null, urls: [], requests }, findings: [] };

  const lastSeen = (url) => known.get(url)?.last_seen ?? 0;
  const queue = [...urls].sort((a, b) => lastSeen(a) - lastSeen(b)).slice(0, MAX_FILES);
  const files = [];
  let total = 0;
  for (const url of queue) {
    if (total >= MAX_TOTAL_BYTES) break;
    requests++;
    const result = await hashScript(url);
    if (!result) continue;
    total += result.bytes;
    files.push({ url, hash: result.hash, libraries: result.libraries });
  }
  const findings = files
    .filter((f) => known.has(f.url) && known.get(f.url)?.hash !== f.hash)
    .map((f) => ({ type: /** @type {const} */ ('script_changed'), url: f.url }));
  return { ok: findings.length === 0, metrics: { files, urls, requests }, findings };
}
