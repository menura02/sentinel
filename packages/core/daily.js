/**
 * Daily jobs, spread across ticks: each tick runs the job for at most one site
 * whose last run is more than a day old, and only when enough of the
 * subrequest budget is left.
 */
import { check as redirectCheck, MAX_HOPS } from './checks/redirect.js';
import { check as tlsCheck, REQUESTS as TLS_REQUESTS } from './checks/tls.js';
import { check as linksCheck, PAGE_REQUESTS } from './checks/links.js';
import { check as exposedCheck, REQUESTS as EXPOSED_REQUESTS } from './security/exposed-files.js';
import { closeIncident, openIncident, resolvedAlert } from './alerts/security-incidents.js';
import { recordFindings } from './findings.js';
import { check as spamCheck, parseKeywords, REASONS as SPAM_REASONS, REQUESTS as SPAM_REQUESTS } from './security/seo-spam.js';
import { measuredSql } from './db.js';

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
      WHERE s.active = 1 AND s.private_dns = 0 AND (st.https_checked_at IS NULL OR st.https_checked_at <= ?1)
      ORDER BY COALESCE(st.https_checked_at, 0), s.id
      LIMIT 1`,
  )
    .bind(now - DAY)
    .first();
  if (!site) return { requests: 0, alerts: [] };

  const result = await redirectCheck(site, env);
  const ok = result.metrics.https_redirect_ok;
  const [, change] = await env.DB.batch([
    env.DB.prepare('UPDATE site_state SET https_checked_at = ?2, https_redirect_ok = COALESCE(?3, https_redirect_ok) WHERE site_id = ?1')
      .bind(site.id, now, ok === null ? null : ok ? 1 : 0),
    ...(ok === null ? [] : [ok ? closeIncident(env.DB, site.id, 'no_https_redirect', '', now) : openIncident(env.DB, site.id, 'no_https_redirect', '', now)]),
  ]);

  // Alert when the redirect is found missing, not again every day while it stays missing.
  const alerts = resolvedAlert(site.id, ok && change.results.length ? [{ kind: 'no_https_redirect', subject: '' }] : [], `no_https_redirect:${now}`);
  if (ok === false && site.previous !== 0) {
    alerts.push({ dedupKey: `no_https_redirect:${site.id}:${now}`, type: 'no_https_redirect', siteId: site.id, payload: /** @type {any} */ ({ error: result.metrics.error }) });
  }
  return { requests: result.metrics.requests, alerts };
}

/** After a failed lookup, try again sooner than a full day (crt.sh is often busy). */
const SSL_RETRY_MS = 6 * 60 * 60 * 1000;
/** Days left at which the second and last SSL alert is sent. */
const SSL_URGENT_DAYS = 3;

/**
 * Looks up the SSL expiry for the site that waited longest. Alerts once when
 * the certificate enters its last 14 days and once more in its last 3, and
 * reports it as resolved when a new certificate is found.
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
      WHERE s.active = 1 AND s.private_dns = 0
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
  const expiring = result.findings.length > 0;
  const [, change] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE site_state
          SET ssl_checked_at = ?2,
              ssl_error      = ?3,
              ssl_not_after  = CASE WHEN ?3 IS NULL THEN ?4 ELSE ssl_not_after END,
              ssl_issuer     = CASE WHEN ?3 IS NULL THEN ?5 ELSE ssl_issuer END
        WHERE site_id = ?1`,
    ).bind(site.id, now, m.skipped ? null : m.error, m.not_after, m.issuer),
    // Without a date (crt.sh is down, or the site is skipped) nothing is known, so nothing changes.
    ...(m.not_after === null ? [] : [expiring ? openIncident(env.DB, site.id, 'ssl_expiring', '', now) : closeIncident(env.DB, site.id, 'ssl_expiring', '', now)]),
  ]);

  // The key names the certificate and the stage, so each is sent once however often the check runs.
  const alerts = result.findings.map((f) => ({
    dedupKey: `ssl_expiring:${site.id}:${m.not_after}:${f.days_left <= SSL_URGENT_DAYS ? 'urgent' : 'soon'}`,
    type: /** @type {const} */ ('ssl_expiring'),
    siteId: site.id,
    payload: /** @type {any} */ ({ days_left: f.days_left, not_after: m.not_after }),
  }));
  const renewed = m.not_after !== null && !expiring && change.results.length > 0;
  return { requests: m.requests, alerts: [...alerts, ...resolvedAlert(site.id, renewed ? [{ kind: 'ssl_expiring', subject: '' }] : [], `ssl_expiring:${now}`)] };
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
      WHERE s.active = 1 AND s.private_dns = 0 AND (st.links_checked_at IS NULL OR st.links_checked_at <= ?1)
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
 * exposed (or re-exposed) path alerts once, and so does a path that is
 * blocked again. Paths that could not be reached keep their state.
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
      WHERE s.active = 1 AND s.private_dns = 0 AND s.check_exposed = 1 AND (st.exposed_checked_at IS NULL OR st.exposed_checked_at <= ?1)
      ORDER BY COALESCE(st.exposed_checked_at, 0), s.id
      LIMIT 1`,
  )
    .bind(now - DAY)
    .first();
  if (!site) return { requests: 0, alerts: [] };

  const { metrics, findings } = await exposedCheck(site, env);
  const { opened, resolved } = await recordFindings(env.DB, site.id, 'exposed_file', findings, metrics.clean, now);
  const conclusive = metrics.exposed.length + metrics.clean.length === metrics.requests;
  await env.DB.prepare(`UPDATE site_state SET exposed_checked_at = ?2, ${measuredSql('exposed', '?3')} WHERE site_id = ?1`).bind(site.id, now, conclusive ? now : null).run();
  const alerts = opened.length
    ? [{ dedupKey: `exposed_file:${site.id}:${now}`, type: /** @type {const} */ ('exposed_file'), siteId: site.id, payload: { paths: opened } }]
    : [];
  return { requests: metrics.requests, alerts: [...alerts, ...resolvedAlert(site.id, resolved.map((subject) => ({ kind: 'exposed_file', subject })), `exposed_file:${now}`)] };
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
      WHERE s.active = 1 AND s.private_dns = 0 AND s.check_spam = 1 AND (st.spam_checked_at IS NULL OR st.spam_checked_at <= ?1)
      ORDER BY COALESCE(st.spam_checked_at, 0), s.id
      LIMIT 1`,
  )
    .bind(now - DAY)
    .first();
  if (!site) return { requests: 0, alerts: [] };

  const setting = await env.DB.prepare("SELECT value FROM settings WHERE key = 'spam_keywords'").first();
  const { metrics, findings } = await spamCheck(site, env, { keywords: parseKeywords(/** @type {any} */ (setting?.value)) });
  await env.DB.prepare(`UPDATE site_state SET spam_checked_at = ?2, ${measuredSql('spam', '?3')} WHERE site_id = ?1`).bind(site.id, now, metrics.checked ? now : null).run();
  if (!metrics.checked) return { requests: metrics.requests, alerts: [] };

  const found = new Set(findings.map((f) => f.subject));
  const { opened, resolved } = await recordFindings(env.DB, site.id, 'seo_spam', findings, SPAM_REASONS.filter((r) => !found.has(r)), now);
  const alerts = opened.length
    ? [{
        dedupKey: `seo_spam:${site.id}:${now}`,
        type: /** @type {const} */ ('seo_spam'),
        siteId: site.id,
        payload: { reasons: findings.filter((f) => opened.includes(f.subject)).map((f) => ({ code: f.subject, detail: f.detail })) },
      }]
    : [];
  return { requests: metrics.requests, alerts: [...alerts, ...resolvedAlert(site.id, resolved.map((subject) => ({ kind: 'seo_spam', subject })), `seo_spam:${now}`)] };
}
