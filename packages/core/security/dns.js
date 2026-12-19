/**
 * DNS change monitoring: resolves the A, AAAA, NS and MX records of a site's
 * host through DNS-over-HTTPS. NS and MX usually live on the parent domain
 * (www.example.com has none of its own), so when the host has none, the
 * parent is asked once.
 */
import { resolve, RR } from '../integrations/doh.js';

export const TYPES = /** @type {const} */ (['A', 'AAAA', 'NS', 'MX']);
/** A, AAAA, NS and MX, plus one parent lookup each for NS and MX. */
export const REQUESTS = 6;

/**
 * @param {string} siteUrl
 * @returns {string | null}  host name, or null for IP addresses and bad URLs
 */
export function hostOf(siteUrl) {
  try {
    const host = new URL(siteUrl).hostname.toLowerCase().replace(/\.$/, '');
    if (!host.includes('.') || host.includes(':') || host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host)) return null;
    return host;
  } catch {
    return null;
  }
}

/**
 * Normalizes one answer: lower-case names without the trailing dot.
 * @param {string} type
 * @param {string} data
 */
export function normalizeRecord(type, data) {
  const value = data.trim().toLowerCase();
  if (type === 'NS') return value.replace(/\.$/, '');
  if (type === 'MX') {
    const [pref, ...rest] = value.split(/\s+/);
    return `${Number(pref)} ${rest.join(' ').replace(/\.$/, '')}`;
  }
  return value;
}

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @returns {Promise<{ ok: boolean, metrics: { host: string | null, records: Record<string, string[]> | null, requests: number, error: string | null }, findings: [] }>}
 */
export async function check(site, _env) {
  const host = hostOf(site.url);
  if (!host) return { ok: true, metrics: { host: null, records: null, requests: 0, error: null }, findings: [] };
  const parent = host.split('.').length > 2 ? host.split('.').slice(1).join('.') : null;
  /** @type {Record<string, string[]>} */
  const records = {};
  let requests = 0;
  for (const type of TYPES) {
    let names = [host];
    if ((type === 'NS' || type === 'MX') && parent) names = [host, parent];
    records[type] = [];
    for (const name of names) {
      requests++;
      const result = await resolve(name, type);
      if (!result.ok) return { ok: true, metrics: { host, records: null, requests, error: result.error }, findings: [] };
      const values = result.answers.filter((a) => a.type === RR[type]).map((a) => normalizeRecord(type, a.data));
      if (values.length > 0) {
        records[type] = [...new Set(values)].sort();
        break;
      }
    }
  }
  return { ok: true, metrics: { host, records, requests, error: null }, findings: [] };
}
