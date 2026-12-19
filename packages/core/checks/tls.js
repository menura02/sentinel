/**
 * SSL expiry via Certificate Transparency logs.
 *
 * Workers cannot read a remote site's TLS certificate, so Sentinel looks up the
 * newest unexpired certificate for the host in crt.sh: one query for the exact
 * host name and one for the wildcard that would cover it. Sites on *.pages.dev
 * are skipped because Cloudflare renews those certificates itself.
 */
import { readText, USER_AGENT } from './page.js';

export const WARN_DAYS = 14;
/** Requests one lookup may make. */
export const REQUESTS = 2;
const TIMEOUT_MS = 15_000;
/** crt.sh answers can be large for busy names; anything past this is not parsed. */
const MAX_BYTES = 512 * 1024;
const DAY = 24 * 60 * 60 * 1000;

/**
 * Host names to look up: the host itself and its wildcard parent.
 * Returns null for sites that are not checked (http://, *.pages.dev, IP addresses).
 * @param {string} siteUrl
 * @returns {string[] | null}
 */
export function lookupNames(siteUrl) {
  let url;
  try {
    url = new URL(siteUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'pages.dev' || host.endsWith('.pages.dev')) return null;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':') || !host.includes('.')) return null;
  const parts = host.split('.');
  return parts.length > 2 ? [host, `*.${parts.slice(1).join('.')}`] : [host];
}

/**
 * @typedef {object} CertInfo
 * @property {number} notAfter   epoch ms
 * @property {number} notBefore  epoch ms
 * @property {string} issuer
 */

/**
 * Picks the most recently issued certificate that is still valid.
 * @param {any[]} entries  crt.sh JSON rows
 * @param {number} now
 * @returns {CertInfo | null}
 */
export function newestCertificate(entries, now) {
  let best = null;
  for (const e of entries) {
    const notBefore = parseCtTime(e?.not_before);
    const notAfter = parseCtTime(e?.not_after);
    if (notBefore === null || notAfter === null || notAfter < now) continue;
    if (!best || notBefore > best.notBefore) {
      best = { notBefore, notAfter, issuer: String(e.issuer_name ?? '').slice(0, 200) };
    }
  }
  return best;
}

/**
 * crt.sh times are UTC without a zone, e.g. "2026-03-01T12:00:00".
 * @param {unknown} value
 */
export function parseCtTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)) return null;
  const ms = Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value}Z`);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * @param {{ url: string }} site
 * @param {object} [_env]
 * @param {{ now?: number }} [options]
 * @returns {Promise<{ ok: boolean, metrics: { not_after: number | null, issuer: string | null, days_left: number | null, requests: number, error: string | null, skipped: boolean }, findings: { type: 'ssl_expiring', days_left: number }[] }>}
 */
export async function check(site, _env, options = {}) {
  const now = options.now ?? Date.now();
  const names = lookupNames(site.url);
  if (!names) {
    return { ok: true, metrics: { not_after: null, issuer: null, days_left: null, requests: 0, error: null, skipped: true }, findings: [] };
  }

  const entries = [];
  let requests = 0;
  let error = null;
  for (const name of names) {
    requests++;
    const result = await query(name);
    if (result.error) {
      error = result.error;
      break;
    }
    entries.push(...result.entries);
  }
  if (error) {
    return { ok: true, metrics: { not_after: null, issuer: null, days_left: null, requests, error, skipped: false }, findings: [] };
  }

  const cert = newestCertificate(entries, now);
  if (!cert) {
    return { ok: true, metrics: { not_after: null, issuer: null, days_left: null, requests, error: 'no_certificate', skipped: false }, findings: [] };
  }
  const daysLeft = Math.floor((cert.notAfter - now) / DAY);
  const findings = daysLeft <= WARN_DAYS ? [{ type: /** @type {const} */ ('ssl_expiring'), days_left: daysLeft }] : [];
  return {
    ok: findings.length === 0,
    metrics: { not_after: cert.notAfter, issuer: cert.issuer, days_left: daysLeft, requests, error: null, skipped: false },
    findings,
  };
}

/**
 * @param {string} name
 * @returns {Promise<{ entries: any[], error?: undefined } | { error: string }>}
 */
async function query(name) {
  const url = `https://crt.sh/?q=${encodeURIComponent(name)}&match==&exclude=expired&deduplicate=Y&output=json`;
  let response;
  try {
    response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { error: 'ct_unavailable' };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return { error: 'ct_unavailable' };
  }
  try {
    const text = await readText(response, MAX_BYTES);
    const data = JSON.parse(text || '[]');
    return { entries: Array.isArray(data) ? data : [] };
  } catch {
    return { error: 'ct_unreadable' };
  }
}
