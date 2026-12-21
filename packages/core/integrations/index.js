/**
 * Integration registry, dashboard CRUD and the daily runner.
 *
 * Every module exports check(config, env) → { status, metrics, alerts } plus
 * REQUESTS, the most outbound requests one run can make. An integration alert
 * is sent when it first appears and again only after it has cleared, so a
 * standing problem does not repeat every day. Its end is reported once too.
 */
import * as brevo from './brevo.js';
import * as domainExpiry from './domain-expiry.js';
import * as emailDns from './email-dns.js';
import * as gsc from './gsc.js';
import * as hibp from './hibp.js';
import * as safeBrowsing from './safe-browsing.js';
import { normalizeDomain } from './doh.js';
import { closeIncident, openIncident, resolvedAlert } from '../alerts/security-incidents.js';

const DAY = 24 * 60 * 60 * 1000;

/** @type {Record<string, { check: (config: any, env: any) => Promise<any>, REQUESTS: number }>} */
export const MODULES = {
  email_dns: emailDns,
  domain_expiry: domainExpiry,
  brevo,
  gsc,
  hibp,
  safe_browsing: safeBrowsing,
};

const SELECTOR = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** Credential secrets must carry the integration's prefix, so a config can never point at another secret. */
const SECRET_PREFIX = { brevo: 'BREVO_', gsc: 'GSC_', hibp: 'HIBP_', safe_browsing: 'GOOGLE_' };

/**
 * @param {Record<string, unknown>} body
 * @returns {{ ok: true, value: { type: string, site_id: number | null, config: Record<string, any> } } | { ok: false, errors: Record<string, string> }}
 */
export function validateIntegrationInput(body) {
  /** @type {Record<string, string>} */
  const errors = {};
  const type = typeof body.type === 'string' && Object.hasOwn(MODULES, body.type) ? body.type : null;
  if (!type) errors.type = 'invalid';
  let siteId = null;
  if (body.site_id !== undefined && body.site_id !== null && body.site_id !== '') {
    if (Number.isSafeInteger(body.site_id) && /** @type {number} */ (body.site_id) > 0) siteId = /** @type {number} */ (body.site_id);
    else errors.site_id = 'invalid';
  }
  /** @type {Record<string, any>} */
  const config = {};
  const raw = body.config && typeof body.config === 'object' && !Array.isArray(body.config) ? /** @type {Record<string, unknown>} */ (body.config) : {};
  if (type === 'email_dns' || type === 'domain_expiry' || type === 'hibp') {
    const domain = normalizeDomain(raw.domain);
    if (!domain) errors.domain = 'invalid_domain';
    else config.domain = domain;
  }
  if (type && Object.hasOwn(SECRET_PREFIX, type)) {
    const prefix = SECRET_PREFIX[type];
    const name = typeof raw.secret_name === 'string' ? raw.secret_name.trim().toUpperCase() : '';
    if (!new RegExp(`^${prefix}[A-Z0-9_]{1,58}$`).test(name)) errors.secret_name = 'invalid_integration_secret';
    else config.secret_name = name;
  }
  if (type === 'brevo') {
    if (raw.domain !== undefined && raw.domain !== null && raw.domain !== '') {
      const domain = normalizeDomain(raw.domain);
      if (!domain) errors.domain = 'invalid_domain';
      else config.domain = domain;
    }
    if (raw.min_credits !== undefined && raw.min_credits !== null && raw.min_credits !== '') {
      const n = Number(raw.min_credits);
      if (!Number.isInteger(n) || n < 0 || n > 10_000_000) errors.min_credits = 'invalid';
      else config.min_credits = n;
    }
  }
  if (type === 'safe_browsing') {
    const api = raw.api === undefined || raw.api === '' ? 'safebrowsing' : raw.api;
    if (api !== 'safebrowsing' && api !== 'webrisk') errors.api = 'invalid';
    else config.api = api;
  }
  if (type === 'gsc') {
    const property = typeof raw.property === 'string' ? raw.property.trim() : '';
    const domainProperty = property.startsWith('sc-domain:') ? normalizeDomain(property.slice(10)) : null;
    const urlProperty = /^https?:\/\//.test(property) ? safeUrl(property) : null;
    if (domainProperty) config.property = `sc-domain:${domainProperty}`;
    else if (urlProperty && urlProperty.endsWith('/')) config.property = urlProperty;
    else errors.property = 'invalid_property';
    if (raw.pages !== undefined && raw.pages !== '') {
      const list = Array.isArray(raw.pages) ? raw.pages : typeof raw.pages === 'string' ? raw.pages.split(/\s+/) : null;
      const given = list ? list.map((p) => String(p).trim()).filter(Boolean) : [];
      const pages = given.map(safeUrl);
      if (!list || given.length === 0 || given.length > gsc.MAX_PAGES || pages.some((p) => p === null)) errors.pages = 'invalid_pages';
      else config.pages = [...new Set(/** @type {string[]} */ (pages))];
    }
    if (raw.drop_percent !== undefined && raw.drop_percent !== null && raw.drop_percent !== '') {
      const n = Number(raw.drop_percent);
      if (!Number.isInteger(n) || n < 5 || n > 95) errors.drop_percent = 'invalid';
      else config.drop_percent = n;
    }
  }
  if (type === 'email_dns' && raw.dkim_selectors !== undefined) {
    const list = Array.isArray(raw.dkim_selectors) ? raw.dkim_selectors : typeof raw.dkim_selectors === 'string' ? raw.dkim_selectors.split(/[\s,]+/) : null;
    const selectors = list ? [...new Set(list.map((s) => String(s).trim().toLowerCase()).filter(Boolean))] : null;
    if (!selectors || selectors.length > emailDns.MAX_SELECTORS || !selectors.every((s) => SELECTOR.test(s))) errors.dkim_selectors = 'invalid';
    else config.dkim_selectors = selectors;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { type: /** @type {string} */ (type), site_id: siteId, config } };
}

/**
 * @param {string} value
 * @returns {string | null}  the normalized http(s) URL, or null
 */
function safeUrl(value) {
  try {
    const url = new URL(value);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || value.length > 2048) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** @param {Record<string, any>} row */
function toApi(row) {
  const parse = (json, fallback) => {
    try {
      return json ? JSON.parse(json) : fallback;
    } catch {
      return fallback;
    }
  };
  return {
    id: row.id,
    type: row.type,
    site_id: row.site_id ?? null,
    site_name: row.site_name ?? null,
    config: parse(row.config, {}),
    enabled: row.enabled === 1,
    last_run_at: row.last_run_at ?? null,
    status: row.status ?? null,
    metrics: parse(row.metrics, null),
    open_alerts: parse(row.alert_keys, []),
  };
}

/** @param {D1Database} db */
export async function listIntegrations(db) {
  const { results } = await db
    .prepare('SELECT i.*, s.name AS site_name FROM integrations i LEFT JOIN sites s ON s.id = i.site_id ORDER BY i.id')
    .all();
  return results.map(toApi);
}

/**
 * @param {D1Database} db
 * @param {{ type: string, site_id: number | null, config: Record<string, any> }} input
 * @param {number} now
 * @returns {Promise<{ ok: true, integration: object } | { ok: false, error: 'unknown_site' }>}
 */
export async function createIntegration(db, input, now) {
  if (input.site_id !== null && !(await db.prepare('SELECT 1 FROM sites WHERE id = ?1').bind(input.site_id).first())) {
    return { ok: false, error: 'unknown_site' };
  }
  const row = await db
    .prepare('INSERT INTO integrations (type, site_id, config, created_at) VALUES (?1, ?2, ?3, ?4) RETURNING *')
    .bind(input.type, input.site_id, JSON.stringify(input.config), now)
    .first();
  return { ok: true, integration: toApi(row) };
}

/**
 * @param {D1Database} db
 * @param {number} id
 */
export async function deleteIntegration(db, id) {
  const result = await db.prepare('DELETE FROM integrations WHERE id = ?1').bind(id).run();
  return result.meta.changes > 0;
}

/**
 * Runs the integration that waited longest, if it is due and fits the budget.
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<{ requests: number, alerts: import('../alerts/outbox.js').Alert[] }>}
 */
export async function runIntegrationsJob(env, now, budget) {
  const row = await env.DB.prepare(
    `SELECT i.*, s.name AS site_name FROM integrations i LEFT JOIN sites s ON s.id = i.site_id
      WHERE i.enabled = 1 AND (i.last_run_at IS NULL OR i.last_run_at <= ?1)
      ORDER BY COALESCE(i.last_run_at, 0), i.id
      LIMIT 1`,
  )
    .bind(now - DAY)
    .first();
  if (!row) return { requests: 0, alerts: [] };
  const module = MODULES[row.type];
  if (!module) return { requests: 0, alerts: [] };
  if (budget < module.REQUESTS) return { requests: 0, alerts: [] };

  const integration = toApi(row);
  let result;
  try {
    result = await module.check(integration.config, env, { now, previous: integration.metrics, site_id: row.site_id ?? null });
  } catch {
    result = { status: 'error', metrics: { error: 'integration_failed' }, alerts: [], requests: module.REQUESTS };
  }

  // A failed run keeps the open alerts as they were: an outage of the data source is not a fix.
  const previous = new Set(integration.open_alerts);
  const current = result.status === 'error' ? previous : new Set(result.alerts.map((a) => a.key));
  const fresh = result.status === 'error' ? [] : result.alerts.filter((a) => !previous.has(a.key));

  const problems = new Set([...current].map(problemOf));
  const before = new Set([...previous].map(problemOf));
  const gone = [...before].filter((p) => !problems.has(p));
  // Safe Browsing keeps its own incidents, one per site (kind `unsafe`).
  const recorded = row.site_id != null && row.type !== 'safe_browsing';
  await env.DB.batch([
    env.DB.prepare('UPDATE integrations SET last_run_at = ?2, status = ?3, metrics = ?4, alert_keys = ?5 WHERE id = ?1')
      .bind(row.id, now, result.status, JSON.stringify(result.metrics), JSON.stringify([...current])),
    ...(recorded ? [...problems].filter((p) => !before.has(p)).map((p) => openIncident(env.DB, row.site_id, 'integration', `${row.type}:${p}`, now)) : []),
    ...(recorded ? gone.map((p) => closeIncident(env.DB, row.site_id, 'integration', `${row.type}:${p}`, now)) : []),
  ]);
  const label = integration.config.domain ?? integration.config.property ?? ({ brevo: 'Brevo', safe_browsing: 'Google' }[row.type] ?? '');
  const resolved =
    row.type === 'safe_browsing'
      ? gone.flatMap((p) => resolvedAlert(Number(p.split(':')[1]), [{ kind: 'unsafe', subject: '' }], `unsafe:${now}`))
      : resolvedAlert(row.site_id ?? null, gone.map((p) => ({ kind: 'integration', subject: `${row.type}:${p}` })), `integration:${row.id}:${now}`, { label });

  return {
    requests: Math.min(result.requests ?? module.REQUESTS, module.REQUESTS),
    alerts: [...fresh.map((a) => ({
      dedupKey: `integration:${row.id}:${a.key}:${now}`,
      type: /** @type {const} */ ('integration'),
      siteId: row.site_id ?? null,
      payload: /** @type {any} */ ({ integration: row.type, label, code: a.code, params: a.params ?? {} }),
    })), ...resolved],
  };
}

/**
 * The problem behind an alert key. The domain expiry key changes as the date
 * gets closer (`domain_expiring:30`, then `:14`), but it is one problem.
 * @param {string} key
 */
function problemOf(key) {
  return key.startsWith('domain_expiring:') ? 'domain_expiring' : key;
}
