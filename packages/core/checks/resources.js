/**
 * Collects what a page loads or sends data to: scripts, inline scripts,
 * iframes, stylesheets, form targets on other hosts and embedded objects.
 * It only reads the HTML; nothing is run and nothing else is downloaded, so
 * what a script adds later is not seen.
 */
import { MAX_REDIRECTS } from '../net/safe-fetch.js';
import { fetchPage } from './page.js';
import { hostsIn, resourceKey, skeleton } from './resource-keys.js';

export const REQUESTS = 1 + MAX_REDIRECTS;
/** Most resources read from one page. */
export const MAX_RESOURCES = 300;
/** Most characters of inline script compared per page. */
export const MAX_INLINE_CHARS = 256 * 1024;
/** Inline scripts whose code starts alike count as versions of one script. */
const FAMILY_CHARS = 60;
const MAX_SAMPLE = 500;
/** Script types a browser runs; anything else (JSON, templates) is data. */
const RUNS = /^$|^module$|^importmap$|(^|-)(text|application)\/(x-)?(java|ecma)script$/;

/** @typedef {'script' | 'inline_script' | 'iframe' | 'style' | 'form' | 'embed'} ResourceKind */

/**
 * @typedef {object} Resource
 * @property {ResourceKind} kind
 * @property {string} key             stable name, see resource-keys.js; a hash for inline scripts
 * @property {string | null} host     null for inline scripts
 * @property {string} sample          the address as seen, or the hosts an inline script names
 * @property {number | null} position which script on the page it is, counted from 1
 * @property {string | null} hash     SHA-256 of an inline script's code without its data
 */

/** @param {string} text */
async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Returns null when HTMLRewriter is not available (outside the Workers runtime).
 * @param {string} html
 * @param {string} pageUrl
 * @returns {Promise<Resource[] | null>}
 */
export async function extractResources(html, pageUrl) {
  if (typeof HTMLRewriter === 'undefined') return null;
  /** @type {{ kind: ResourceKind, address: string, position: number | null }[]} */
  const found = [];
  /** @type {{ code: string, position: number }[]} */
  const inline = [];
  /** @type {{ code: string, position: number } | null} */
  let current = null;
  let base = null;
  let scripts = 0;
  let inlineChars = 0;

  const collect = (kind, attribute) => ({
    element(element) {
      const address = element.getAttribute(attribute);
      if (address) found.push({ kind, address, position: null });
    },
  });
  await new HTMLRewriter()
    .on('base[href]', { element: (e) => { base ??= e.getAttribute('href'); } })
    .on('script', {
      element(e) {
        current = null;
        const position = ++scripts;
        const src = e.getAttribute('src');
        if (src) found.push({ kind: 'script', address: src, position });
        else if (RUNS.test((e.getAttribute('type') ?? '').trim().toLowerCase())) inline.push((current = { code: '', position }));
      },
      text(chunk) {
        if (!current || inlineChars >= MAX_INLINE_CHARS) return;
        const text = chunk.text.slice(0, MAX_INLINE_CHARS - inlineChars);
        current.code += text;
        inlineChars += text.length;
      },
    })
    .on('iframe[src]', collect('iframe', 'src'))
    .on('link[href]', {
      element(e) {
        const rel = (e.getAttribute('rel') ?? '').toLowerCase().split(/\s+/);
        if (rel.includes('stylesheet')) found.push({ kind: 'style', address: e.getAttribute('href') ?? '', position: null });
      },
    })
    .on('form[action]', collect('form', 'action'))
    .on('embed[src]', collect('embed', 'src'))
    .on('object[data]', collect('embed', 'data'))
    .transform(new Response(html))
    .arrayBuffer();

  const baseUrl = resolveBase(base, pageUrl);
  const pageHost = new URL(pageUrl).host.toLowerCase();
  /** @type {Map<string, Resource>} */
  const resources = new Map();
  for (const { kind, address, position } of found) {
    let url;
    try {
      url = new URL(address.trim(), baseUrl);
    } catch {
      continue;
    }
    if (kind === 'script' && url.protocol === 'data:') {
      inline.push({ code: url.href, position: position ?? 0 });
      continue;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    const host = url.host.toLowerCase();
    if (kind === 'form' && host === pageHost) continue;
    // For a form only the receiver matters, not the page on it.
    const key = kind === 'form' ? host : resourceKey(url);
    if (!resources.has(`${kind} ${key}`)) resources.set(`${kind} ${key}`, { kind, key, host, sample: url.href.slice(0, MAX_SAMPLE), position, hash: null });
  }
  return [...resources.values(), ...(await inlineResources(inline))].slice(0, MAX_RESOURCES);
}

/**
 * @param {string | null} base
 * @param {string} pageUrl
 */
export function resolveBase(base, pageUrl) {
  try {
    return base ? new URL(base.trim(), pageUrl).href : pageUrl;
  } catch {
    return pageUrl;
  }
}

/**
 * Groups inline scripts that start alike and hashes the code of each group.
 * @param {{ code: string, position: number }[]} scripts
 * @returns {Promise<Resource[]>}
 */
async function inlineResources(scripts) {
  /** @type {Map<string, { codes: Set<string>, hosts: Set<string>, position: number }>} */
  const families = new Map();
  for (const { code, position } of scripts) {
    // The data: address is code itself, so it is compared whole.
    const text = code.startsWith('data:') ? code : skeleton(code);
    if (!text) continue;
    const start = text.slice(0, FAMILY_CHARS);
    const family = families.get(start) ?? { codes: new Set(), hosts: new Set(), position };
    family.codes.add(text);
    for (const host of hostsIn(code)) family.hosts.add(host);
    families.set(start, family);
  }
  return Promise.all(
    [...families].map(async ([start, { codes, hosts, position }]) => ({
      kind: /** @type {const} */ ('inline_script'),
      key: await sha256(start),
      host: null,
      sample: [...hosts].sort().join(', ').slice(0, MAX_SAMPLE),
      position,
      hash: await sha256([...codes].sort().join('\n')),
    })),
  );
}

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @returns {Promise<{ ok: boolean, metrics: { resources: Resource[] | null, requests: number }, findings: [] }>}
 *   resources: null when the page could not be read
 */
export async function check(site, _env) {
  const page = await fetchPage(site.url, { readBody: true });
  const type = page.headers?.get('content-type') ?? '';
  const readable = page.status !== null && page.status < 400 && page.body !== null && (!type || /html/i.test(type));
  const resources = readable ? await extractResources(/** @type {string} */ (page.body), page.finalUrl || site.url) : null;
  return { ok: true, metrics: { resources, requests: page.requests ?? 1 }, findings: [] };
}
