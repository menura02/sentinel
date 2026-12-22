/**
 * Google Safe Browsing / Web Risk integration: is any monitored site flagged
 * as malware, phishing or unwanted software? Off until added in the
 * dashboard. The Safe Browsing API is for non-commercial use only; for
 * commercial monitoring choose the Web Risk API.
 *
 * config: { secret_name: "GOOGLE_SAFE_BROWSING_KEY", api?: "safebrowsing" | "webrisk" }
 * With a site set, only that site is checked; otherwise every active site.
 *
 * - safebrowsing: one urls:search request (v5) for up to 50 URLs
 * - webrisk: one uris:search request per URL, at most MAX_WEBRISK per run
 *
 * A flagged site is a critical "unsafe" finding, which also caps its grade.
 */
import { recordScans } from '../findings.js';
import { measuredSql } from '../db.js';

export const REQUESTS = 10;
const MAX_WEBRISK = REQUESTS;
const MAX_URLS = 50;
const TIMEOUT_MS = 10_000;
const THREATS = ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE'];

/**
 * @param {string} url
 * @returns {Promise<{ ok: true, data: any } | { ok: false, error: string }>}
 */
async function get(url) {
  let response;
  try {
    response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return { ok: false, error: 'safebrowsing_unavailable' };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, error: response.status === 400 || response.status === 403 ? 'safebrowsing_unauthorized' : 'safebrowsing_unavailable' };
  }
  try {
    return { ok: true, data: await response.json() };
  } catch {
    return { ok: false, error: 'safebrowsing_unavailable' };
  }
}

/**
 * URL → threat types, from Safe Browsing v5.
 * @param {string[]} urls
 * @param {string} key
 */
async function searchSafeBrowsing(urls, key) {
  const query = new URLSearchParams([['key', key], ...urls.map((u) => ['urls', u])]);
  const result = await get(`https://safebrowsing.googleapis.com/v5/urls:search?${query}`);
  if (!result.ok) return { ...result, requests: 1 };
  /** @type {Map<string, string[]>} */
  const found = new Map();
  for (const t of Array.isArray(result.data?.threats) ? result.data.threats : []) {
    if (typeof t?.url !== 'string') continue;
    const types = (Array.isArray(t.threatTypes) ? t.threatTypes : []).filter((x) => typeof x === 'string');
    found.set(t.url, [...new Set([...(found.get(t.url) ?? []), ...types])]);
  }
  return { ok: true, found, requests: 1 };
}

/**
 * URL → threat types, from Web Risk (one request per URL).
 * @param {string[]} urls
 * @param {string} key
 */
async function searchWebRisk(urls, key) {
  /** @type {Map<string, string[]>} */
  const found = new Map();
  let requests = 0;
  for (const url of urls.slice(0, MAX_WEBRISK)) {
    requests++;
    const query = new URLSearchParams([['key', key], ['uri', url], ...THREATS.map((t) => ['threatTypes', t])]);
    const result = await get(`https://webrisk.googleapis.com/v1/uris:search?${query}`);
    if (!result.ok) return { ...result, requests };
    const types = result.data?.threat?.threatTypes;
    if (Array.isArray(types) && types.length) found.set(url, types.filter((x) => typeof x === 'string'));
  }
  return { ok: true, found, requests };
}

/**
 * Matches a reported URL to a site: the same URL, or any URL on the site's host
 * (Safe Browsing also reports host and path prefixes).
 * @param {string} reported
 * @param {string} siteUrl
 */
function sameSite(reported, siteUrl) {
  try {
    const a = new URL(reported.includes('://') ? reported : `http://${reported}`);
    return a.hostname === new URL(siteUrl).hostname;
  } catch {
    return false;
  }
}

/**
 * @param {{ secret_name: string, api?: 'safebrowsing' | 'webrisk' }} config
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {{ now?: number, site_id?: number | null }} [options]
 */
export async function check(config, env, options = {}) {
  const key = env[config.secret_name];
  if (typeof key !== 'string' || !key) return { status: 'error', metrics: { error: 'missing_secret' }, alerts: [], requests: 0 };
  const now = options.now ?? Date.now();
  const api = config.api === 'webrisk' ? 'webrisk' : 'safebrowsing';
  const { results } = options.site_id
    ? await env.DB.prepare('SELECT id, name, url FROM sites WHERE id = ?1').bind(options.site_id).all()
    : await env.DB.prepare('SELECT id, name, url FROM sites WHERE active = 1 ORDER BY id LIMIT ?1').bind(api === 'webrisk' ? MAX_WEBRISK : MAX_URLS).all();
  const sites = results.map((r) => ({ id: Number(r.id), name: String(r.name), url: String(r.url) }));
  if (sites.length === 0) return { status: 'ok', metrics: { api, checked: 0, flagged: [] }, alerts: [], requests: 0 };

  const urls = sites.map((s) => s.url);
  const search = api === 'webrisk' ? await searchWebRisk(urls, key) : await searchSafeBrowsing(urls, key);
  if (!search.ok) return { status: 'error', metrics: { error: search.error }, alerts: [], requests: search.requests };

  const measured = env.DB.prepare(`UPDATE site_state SET ${measuredSql('unsafe', '?2')} WHERE site_id = ?1`);
  const flagged = [];
  const scans = [];
  for (const site of sites) {
    const types = new Set();
    for (const [url, list] of search.found) if (sameSite(url, site.url)) list.forEach((t) => types.add(t));
    const threats = [...types].sort();
    scans.push({ siteId: site.id, found: threats.length ? [{ subject: 'google', severity: 'critical' }] : [], clean: threats.length ? [] : ['google'] });
    if (threats.length) flagged.push({ site_id: site.id, site: site.name, threats });
  }
  await recordScans(env.DB, 'unsafe', scans, now, sites.map((s) => measured.bind(s.id, now)));
  return {
    status: flagged.length ? 'warn' : 'ok',
    metrics: { api, checked: sites.length, flagged },
    alerts: flagged.map((f) => ({ key: `unsafe:${f.site_id}`, code: 'flagged_unsafe', params: { site: f.site, threats: f.threats.join(', ') } })),
    requests: search.requests,
  };
}
