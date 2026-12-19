/**
 * Certificate and subdomain watch: one Certificate Transparency query
 * (crt.sh, `%.<registered domain>`) per site, listing the unexpired
 * certificates issued for any name under the site's registered domain.
 * From those rows only two things are kept: the issuing organization of each
 * certificate and the host names it covers.
 */
import { readText, USER_AGENT } from '../checks/page.js';

export const REQUESTS = 1;
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 1024 * 1024;
/** Upper bound on subdomains kept per run, so a busy domain cannot flood the baseline. */
export const MAX_SUBDOMAINS = 300;

/** Second-level suffixes under which a name is registered one label deeper. */
const SECOND_LEVEL = new Set([
  'com.tr', 'net.tr', 'org.tr', 'gen.tr', 'biz.tr', 'info.tr', 'web.tr', 'av.tr', 'dr.tr', 'bel.tr', 'edu.tr', 'gov.tr', 'k12.tr', 'tv.tr', 'name.tr',
  'co.uk', 'org.uk', 'me.uk', 'ac.uk', 'gov.uk', 'ltd.uk', 'plc.uk',
  'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp', 'co.za', 'com.br', 'com.mx', 'com.ar', 'co.in', 'com.cn', 'com.de', 'co.kr',
]);

/**
 * The registered domain of a site (www.shop.example.com.tr → example.com.tr).
 * Returns null for sites the watch skips: IP addresses, single labels and
 * shared hosting domains such as *.pages.dev, whose CT entries belong to
 * everyone on the platform.
 * @param {string} siteUrl
 * @returns {string | null}
 */
export function registeredDomain(siteUrl) {
  let host;
  try {
    host = new URL(siteUrl).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
  if (!host.includes('.') || host.includes(':') || host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host)) return null;
  if (/(^|\.)(pages\.dev|workers\.dev|github\.io|netlify\.app|vercel\.app|herokuapp\.com|blogspot\.com)$/.test(host)) return null;
  const labels = host.split('.');
  const take = SECOND_LEVEL.has(labels.slice(-2).join('.')) ? 3 : 2;
  return labels.length >= take ? labels.slice(-take).join('.') : null;
}

/**
 * Issuing organization from a crt.sh issuer name ("C=US, O=Let's Encrypt, CN=R11"
 * → "Let's Encrypt"). Intermediate names (CN) rotate often, so they are left out.
 * @param {unknown} issuerName
 */
export function issuerOrg(issuerName) {
  const text = String(issuerName ?? '');
  const org = text.match(/(?:^|,\s*)O="?([^,"]+)"?/);
  const name = (org ? org[1] : text.match(/CN="?([^,"]+)"?/)?.[1] ?? text).trim();
  return name.slice(0, 120) || null;
}

/**
 * Host names under the domain, without wildcards, the apex or invalid names.
 * @param {unknown} nameValue  crt.sh name_value: names separated by newlines
 * @param {string} domain
 */
export function subdomainsOf(nameValue, domain) {
  const out = [];
  for (const raw of String(nameValue ?? '').split('\n')) {
    const name = raw.trim().toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
    if (name === domain || !name.endsWith(`.${domain}`) || name.length > 253) continue;
    if (!/^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*$/.test(name)) continue;
    out.push(name);
  }
  return out;
}

/**
 * crt.sh rows are flat objects, so an answer cut off at the size limit can be
 * closed after its last complete row.
 * @param {string} text
 * @returns {any[] | null}
 */
export function parseRows(text) {
  const body = text.trim();
  if (!body) return [];
  try {
    const data = JSON.parse(body);
    return Array.isArray(data) ? data : null;
  } catch {
    const end = body.lastIndexOf('}');
    if (!body.startsWith('[') || end < 0) return null;
    try {
      const data = JSON.parse(`${body.slice(0, end + 1)}]`);
      return Array.isArray(data) ? data : null;
    } catch {
      return null;
    }
  }
}

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @returns {Promise<{ ok: boolean, metrics: { domain: string | null, issuers: string[] | null, subdomains: string[] | null, requests: number, error: string | null }, findings: [] }>}
 */
export async function check(site, _env) {
  const domain = registeredDomain(site.url);
  const empty = { domain, issuers: null, subdomains: null, requests: 0, error: null };
  if (!domain || !site.url.startsWith('https:')) return { ok: true, metrics: { ...empty, domain: null }, findings: [] };
  const url = `https://crt.sh/?q=${encodeURIComponent(`%.${domain}`)}&exclude=expired&deduplicate=Y&output=json`;
  let response;
  try {
    response = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return { ok: true, metrics: { ...empty, requests: 1, error: 'ct_unavailable' }, findings: [] };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return { ok: true, metrics: { ...empty, requests: 1, error: 'ct_unavailable' }, findings: [] };
  }
  let rows;
  try {
    rows = parseRows(await readText(response, MAX_BYTES));
  } catch {
    rows = null;
  }
  if (!rows) return { ok: true, metrics: { ...empty, requests: 1, error: 'ct_unreadable' }, findings: [] };

  const issuers = new Set();
  const subdomains = new Set();
  for (const row of rows) {
    const org = issuerOrg(row?.issuer_name);
    if (org) issuers.add(org);
    for (const name of subdomainsOf(row?.name_value, domain)) {
      if (subdomains.size < MAX_SUBDOMAINS) subdomains.add(name);
    }
  }
  return { ok: true, metrics: { domain, issuers: [...issuers].sort(), subdomains: [...subdomains].sort(), requests: 1, error: null }, findings: [] };
}
