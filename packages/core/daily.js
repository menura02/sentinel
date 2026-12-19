/**
 * Daily jobs, spread across ticks: each tick runs the job for at most one site
 * whose last run is more than a day old, and only when enough of the
 * subrequest budget is left.
 */
import { check as redirectCheck, MAX_HOPS } from './checks/redirect.js';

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
