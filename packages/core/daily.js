/**
 * Daily jobs, spread across ticks: each tick runs the job for at most one site
 * whose last run is more than a day old, and only when enough of the
 * subrequest budget is left.
 */
import { check as redirectCheck, MAX_HOPS } from './checks/redirect.js';
import { check as tlsCheck, REQUESTS as TLS_REQUESTS } from './checks/tls.js';
import { check as linksCheck, PAGE_REQUESTS } from './checks/links.js';
import { check as exposedCheck, REQUESTS as EXPOSED_REQUESTS } from './security/exposed-files.js';
import { recordFindings } from './findings.js';
import { check as spamCheck, parseKeywords, REASONS as SPAM_REASONS, REQUESTS as SPAM_REQUESTS } from './security/seo-spam.js';

const DAY = 24 * 60 * 60 * 1000;

/**
 * Runs the HTTPS redirect check for the site that waited longest.
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget  outbound requests this job may use
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runHttpsRedirectJob(env, now, budget) {
  if (budget < MAX_HOPS) return { requests: 0, alerts: [] };
  const site = await env.DB.prepare(
    `SELECT s.id, s.url, st.https_redirect_ok AS previous
       FROM sites s JOIN site_state st ON st.site_id = s.id
      WHERE s.active = 1 AND (st.https_checked_at IS NULL OR st.https_checked_at <= ?1)
      ORDER BY COALESCE(st.https_checked_at, 0), s.id
      LIMIT 1`,
  )
    .bind(now - DAY)
    .first();
  if (!site) return { requests: 0, alerts: [] };

  const result = await redirectCheck(site, env);
  const ok = result.metrics.https_redirect_ok;
  await env.DB.prepare(
    `UPDATE site_state SET https_checked_at = ?2, https_redirect_ok = COALESCE(?3, https_redirect_ok) WHERE site_id = ?1`,
  )
    .bind(site.id, now, ok === null ? null : ok ? 1 : 0)
    .run();

  // Alert when the redirect is found missing, not again every day while it stays missing.
  const alerts = [];
  if (ok === false && site.previous !== 0) {
    alerts.push({ dedupKey: `no_https_redirect:${site.id}:${now}`, type: /** @type {const} */ ('no_https_redirect'), siteId: site.id, payload: { error: result.metrics.error } });
  }
  return { requests: result.metrics.requests, alerts };
}

/** After a failed lookup, try again sooner than a full day (crt.sh is often busy). */
const SSL_RETRY_MS = 6 * 60 * 60 * 1000;

/**
 * Looks up the SSL expiry for the site that waited longest, and alerts at most
 * once a day while the certificate expires within 14 days.
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runSslJob(env, now, budget) {
  if (budget < TLS_REQUESTS) return { requests: 0, alerts: [] };
  const site = await env.DB.prepare(
    `SELECT s.id, s.url
       FROM sites s JOIN site_state st ON st.site_id = s.id
      WHERE s.active = 1
        AND (st.ssl_checked_at IS NULL
             OR (st.ssl_error IS NULL AND st.ssl_checked_at <= ?1)
             OR (st.ssl_error IS NOT NULL AND st.ssl_checked_at <= ?2))
      ORDER BY COALESCE(st.ssl_checked_at, 0), s.id
      LIMIT 1`,
  )
    .bind(now - DAY, now - SSL_RETRY_MS)
    .first();
  if (!site) return { requests: 0, alerts: [] };

  const result = await tlsCheck(site, env, { now });
  const m = result.metrics;
  await env.DB.prepare(
    `UPDATE site_state
        SET ssl_checked_at = ?2,
            ssl_error      = ?3,
            ssl_not_after  = CASE WHEN ?3 IS NULL THEN ?4 ELSE ssl_not_after END,
            ssl_issuer     = CASE WHEN ?3 IS NULL THEN ?5 ELSE ssl_issuer END
      WHERE site_id = ?1`,
  )
    .bind(site.id, now, m.skipped ? null : m.error, m.not_after, m.issuer)
    .run();

  const alerts = result.findings.map((f) => ({
    dedupKey: `ssl_expiring:${site.id}:${new Date(now).toISOString().slice(0, 10)}`,
    type: /** @type {const} */ ('ssl_expiring'),
    siteId: site.id,
    payload: { days_left: f.days_left, not_after: m.not_after },
  }));
  return { requests: m.requests, alerts };
}

/**
 * Scans the homepage of the site that waited longest for broken same-origin
 * links. Results are shown on the dashboard; no alert is sent. When the budget
 * is tight the scan tests fewer links rather than waiting.
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runBrokenLinksJob(env, now, budget) {
  if (budget < PAGE_REQUESTS + 1) return { requests: 0, alerts: [] };
  const site = await env.DB.prepare(
    `SELECT s.id, s.url
       FROM sites s JOIN site_state st ON st.site_id = s.id
      WHERE s.active = 1 AND (st.links_checked_at IS NULL OR st.links_checked_at <= ?1)
      ORDER BY COALESCE(st.links_checked_at, 0), s.id
      LIMIT 1`,
  )
    .bind(now - DAY)
    .first();
  if (!site) return { requests: 0, alerts: [] };

  const { metrics } = await linksCheck(site, env, { budget });
  // A failed homepage fetch keeps the previous results; the uptime check reports the outage.
  await env.DB.prepare(
    `UPDATE site_state
        SET links_checked_at = ?2,
            links_checked    = COALESCE(?3, links_checked),
            broken_links     = CASE WHEN ?3 IS NULL THEN broken_links ELSE ?4 END
      WHERE site_id = ?1`,
  )
    .bind(site.id, now, metrics.checked, JSON.stringify(metrics.broken))
    .run();
  return { requests: metrics.requests, alerts: [] };
}

/**
 * Runs the exposed file scan for the site that waited longest. A newly
 * exposed (or re-exposed) path alerts once; a path that is blocked again is
 * resolved silently. Paths that could not be reached keep their state.
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runExposedFilesJob(env, now, budget) {
  if (budget < EXPOSED_REQUESTS) return { requests: 0, alerts: [] };
  const site = await env.DB.prepare(
    `SELECT s.id, s.url
       FROM sites s JOIN site_state st ON st.site_id = s.id
      WHERE s.active = 1 AND (st.exposed_checked_at IS NULL OR st.exposed_checked_at <= ?1)
      ORDER BY COALESCE(st.exposed_checked_at, 0), s.id
      LIMIT 1`,
  )
    .bind(now - DAY)
    .first();
  if (!site) return { requests: 0, alerts: [] };

  const { metrics, findings } = await exposedCheck(site, env);
  const opened = await recordFindings(env.DB, site.id, 'exposed_file', findings, metrics.clean, now);
  await env.DB.prepare('UPDATE site_state SET exposed_checked_at = ?2 WHERE site_id = ?1').bind(site.id, now).run();
  const alerts = opened.length
    ? [{ dedupKey: `exposed_file:${site.id}:${now}`, type: /** @type {const} */ ('exposed_file'), siteId: site.id, payload: { paths: opened } }]
    : [];
  return { requests: metrics.requests, alerts };
}

/**
 * Runs the SEO spam and cloaking check for the site that waited longest. Each
 * reason is a finding; a new one alerts once, and a reason that is gone is
 * resolved. When either fetch fails, the previous state is kept.
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runSeoSpamJob(env, now, budget) {
  if (budget < SPAM_REQUESTS) return { requests: 0, alerts: [] };
  const site = await env.DB.prepare(
    `SELECT s.id, s.url
       FROM sites s JOIN site_state st ON st.site_id = s.id
      WHERE s.active = 1 AND (st.spam_checked_at IS NULL OR st.spam_checked_at <= ?1)
      ORDER BY COALESCE(st.spam_checked_at, 0), s.id
      LIMIT 1`,
  )
    .bind(now - DAY)
    .first();
  if (!site) return { requests: 0, alerts: [] };

  const setting = await env.DB.prepare("SELECT value FROM settings WHERE key = 'spam_keywords'").first();
  const { metrics, findings } = await spamCheck(site, env, { keywords: parseKeywords(/** @type {any} */ (setting?.value)) });
  await env.DB.prepare('UPDATE site_state SET spam_checked_at = ?2 WHERE site_id = ?1').bind(site.id, now).run();
  if (!metrics.checked) return { requests: metrics.requests, alerts: [] };

  const found = new Set(findings.map((f) => f.subject));
  const opened = await recordFindings(env.DB, site.id, 'seo_spam', findings, SPAM_REASONS.filter((r) => !found.has(r)), now);
  const alerts = opened.length
    ? [{
        dedupKey: `seo_spam:${site.id}:${now}`,
        type: /** @type {const} */ ('seo_spam'),
        siteId: site.id,
        payload: { reasons: findings.filter((f) => opened.includes(f.subject)).map((f) => ({ code: f.subject, detail: f.detail })) },
      }]
    : [];
  return { requests: metrics.requests, alerts };
}
