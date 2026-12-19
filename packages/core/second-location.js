/**
 * Second-location confirmation through Globalping (https://globalping.io), a
 * free, open network of measurement probes. Before a down incident opens,
 * probes elsewhere in the world request the same URL. If any of them gets an
 * answer the site counts as up with, the failure is treated as a problem
 * between Cloudflare and the site, and the incident does not open yet.
 *
 * Optional and off by default: the site's URL is sent to Globalping. Without a
 * token the API allows 250 tests an hour per IP; GLOBALPING_TOKEN (a free
 * account) raises that to 500.
 */
import { statusMatches } from './checks/api.js';

export const API = 'https://api.globalping.io/v1/measurements';
/** Probes asked per confirmation. */
export const PROBES = 2;
/** Requests one confirmation may use: one to start it and up to three polls. */
export const REQUESTS_PER_CONFIRMATION = 4;
/** Most confirmations per tick. */
export const MAX_PER_TICK = 2;
const POLLS = 3;
const FIRST_WAIT_MS = 2_500;
const POLL_WAIT_MS = 1_500;
const TIMEOUT_MS = 8_000;

const SETTING = 'second_location';

/**
 * @param {D1Database} db
 */
export async function isEnabled(db) {
  return (await db.prepare('SELECT value FROM settings WHERE key = ?1').bind(SETTING).first('value')) === '1';
}

/**
 * @param {D1Database} db
 * @param {boolean} enabled
 */
export async function setEnabled(db, enabled) {
  await db
    .prepare('INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
    .bind(SETTING, enabled ? '1' : '0')
    .run();
}

/**
 * Whether a site's check can be repeated by Globalping: only GET and HEAD
 * requests without a body, extra headers or credentials, because those would
 * have to be sent to a third party.
 * @param {{ url: string, http_method?: string | null, request_headers?: string | null, request_body?: string | null, auth_secret?: string | null }} site
 */
export function isEligible(site) {
  const method = site.http_method ?? 'GET';
  return (method === 'GET' || method === 'HEAD') && !site.request_headers && !site.request_body && !site.auth_secret;
}

/**
 * The measurement request for a site's URL.
 * @param {string} url
 * @param {string} method
 */
export function measurementBody(url, method) {
  const u = new URL(url);
  const https = u.protocol === 'https:';
  return {
    type: 'http',
    target: u.hostname.replace(/^\[|\]$/g, ''),
    limit: PROBES,
    measurementOptions: {
      request: { path: u.pathname || '/', query: u.search.replace(/^\?/, '') || undefined, method: method === 'HEAD' ? 'HEAD' : 'GET' },
      protocol: https ? 'HTTPS' : 'HTTP',
      port: Number(u.port || (https ? 443 : 80)),
    },
  };
}

/**
 * @typedef {object} SecondOpinion
 * @property {'up' | 'down' | 'unavailable'} verdict  up: a probe got an answer that counts as up
 * @property {{ country: string, city: string, status: number | null }[]} probes
 * @property {number} requests  subrequests used
 */

/**
 * Asks Globalping probes to request the site. Never throws: any problem with
 * the service gives the verdict 'unavailable', and the outage is confirmed as usual.
 * @param {{ url: string, http_method?: string | null, expected_status?: string | null }} site
 * @param {Record<string, any>} env
 * @param {{ sleep?: (ms: number) => Promise<void> }} [options]
 * @returns {Promise<SecondOpinion>}
 */
export async function secondOpinion(site, env, options = {}) {
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  /** @type {Record<string, string>} */
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  const token = typeof env.GLOBALPING_TOKEN === 'string' ? env.GLOBALPING_TOKEN.trim() : '';
  if (token) headers.Authorization = `Bearer ${token}`;
  let requests = 0;
  const unavailable = () => ({ verdict: /** @type {const} */ ('unavailable'), probes: [], requests });

  let id;
  try {
    requests++;
    const response = await fetch(API, {
      method: 'POST',
      headers,
      body: JSON.stringify(measurementBody(site.url, site.http_method ?? 'GET')),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status !== 202) {
      await response.body?.cancel().catch(() => {});
      return unavailable();
    }
    id = (await response.json())?.id;
  } catch {
    return unavailable();
  }
  if (typeof id !== 'string' || !/^[A-Za-z0-9]{1,64}$/.test(id)) return unavailable();

  let measurement = null;
  for (let i = 0; i < POLLS; i++) {
    await sleep(i === 0 ? FIRST_WAIT_MS : POLL_WAIT_MS);
    try {
      requests++;
      const response = await fetch(`${API}/${id}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        continue;
      }
      measurement = await response.json();
    } catch {
      continue;
    }
    if (measurement?.status !== 'in-progress') break;
  }
  const results = Array.isArray(measurement?.results) ? measurement.results : [];
  const probes = results
    .filter((r) => r?.result?.status === 'finished' || r?.result?.status === 'failed')
    .map((r) => ({
      country: String(r.probe?.country ?? ''),
      city: String(r.probe?.city ?? ''),
      status: r.result.status === 'finished' && Number.isInteger(r.result.statusCode) ? r.result.statusCode : null,
    }));
  if (probes.length === 0) return unavailable();
  const up = probes.some((p) => p.status !== null && statusMatches(p.status, site.expected_status));
  return { verdict: up ? 'up' : 'down', probes, requests };
}
