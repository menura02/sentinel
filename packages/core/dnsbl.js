/**
 * Daily DNS blocklist job: one site per tick, the one checked longest ago.
 * A new listing opens a finding and sends one alert; a later clean lookup in
 * the same list resolves it.
 */
import { check as dnsblCheck, LIST_NAMES, REQUESTS } from './security/dnsbl.js';
import { resolvedAlert } from './alerts/security-incidents.js';
import { recordFindings } from './findings.js';
import { measuredSql } from './db.js';

const DAY = 24 * 60 * 60 * 1000;

/**
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runDnsblJob(env, now, budget) {
  if (budget < REQUESTS) return { requests: 0, alerts: [] };
  const db = env.DB;
  const site = await db
    .prepare(
      `SELECT s.id, s.url FROM sites s JOIN site_state st ON st.site_id = s.id
        WHERE s.active = 1 AND s.private_dns = 0 AND (st.dnsbl_checked_at IS NULL OR st.dnsbl_checked_at <= ?1)
        ORDER BY COALESCE(st.dnsbl_checked_at, 0), s.id
        LIMIT 1`,
    )
    .bind(now - DAY)
    .first();
  if (!site) return { requests: 0, alerts: [] };

  const { metrics, findings } = await dnsblCheck(/** @type {{ url: string }} */ (site), env);
  // Lists that did not answer are neither clean nor listed.
  const conclusive = metrics.clean.length + findings.length > 0;
  await db.prepare(`UPDATE site_state SET dnsbl_checked_at = ?2, ${measuredSql('dnsbl', '?3')} WHERE site_id = ?1`).bind(site.id, now, conclusive ? now : null).run();
  if (!metrics.checked) return { requests: metrics.requests, alerts: [] };

  const siteId = Number(site.id);
  const result = await recordFindings(db, siteId, 'dnsbl', findings, metrics.clean, now);
  const opened = new Set(result.opened);
  const alerts = resolvedAlert(siteId, result.resolved.map((subject) => ({ kind: 'dnsbl', subject })), `dnsbl:${now}`);
  const listings = findings.filter((f) => opened.has(f.subject)).map((f) => ({ target: f.target, list: LIST_NAMES[f.list] ?? f.list }));
  if (listings.length > 0) alerts.push({ dedupKey: `dnsbl:${siteId}:${now}`, type: 'dnsbl', siteId, payload: /** @type {any} */ ({ listings }) });
  return { requests: metrics.requests, alerts };
}

/**
 * The open listings of a site for the API, from finding subjects.
 * @param {string[]} subjects  "<ip or domain> <list id>"
 */
export function listingsFromSubjects(subjects) {
  return subjects
    .map((s) => {
      const [target, list] = String(s).split(' ');
      return { target, list: LIST_NAMES[list] ?? list };
    })
    .sort((a, b) => a.target.localeCompare(b.target) || a.list.localeCompare(b.list));
}
