/**
 * Certificate baseline: compares each daily CT lookup with the issuers and
 * subdomains already known for the site. The first scan records everything
 * silently. After that, a certificate from a new issuer is pending until it is
 * approved, and a subdomain seen for the first time is added to the list; both
 * send one unexpected_cert alert.
 */
import { closeIncident, openIncident } from './alerts/security-incidents.js';
import { check as ctCheck, REQUESTS } from './security/ct.js';
import { measuredSql } from './db.js';

const DAY = 24 * 60 * 60 * 1000;
const RETRY_MS = 6 * 60 * 60 * 1000;

/**
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runCertWatchJob(env, now, budget) {
  if (budget < REQUESTS) return { requests: 0, alerts: [] };
  const db = env.DB;
  const site = await db
    .prepare(
      `SELECT s.id, s.url FROM sites s JOIN site_state st ON st.site_id = s.id
        WHERE s.active = 1
          AND (st.certs_checked_at IS NULL
               OR (st.certs_error IS NULL AND st.certs_checked_at <= ?1)
               OR (st.certs_error IS NOT NULL AND st.certs_checked_at <= ?2))
        ORDER BY COALESCE(st.certs_checked_at, 0), s.id
        LIMIT 1`,
    )
    .bind(now - DAY, now - RETRY_MS)
    .first();
  if (!site) return { requests: 0, alerts: [] };

  const { metrics } = await ctCheck(site, env);
  const markChecked = db.prepare(`UPDATE site_state SET certs_checked_at = ?2, certs_error = ?3, ${measuredSql('certs', '?4')} WHERE site_id = ?1`).bind(site.id, now, metrics.error, metrics.issuers && metrics.subdomains ? now : null);
  if (!metrics.issuers || !metrics.subdomains) {
    await markChecked.run();
    return { requests: metrics.requests, alerts: [] };
  }

  const { results } = await db.prepare('SELECT kind, value FROM cert_baseline WHERE site_id = ?1').bind(site.id).all();
  const firstScan = results.length === 0;
  const known = new Set(results.map((r) => `${r.kind} ${r.value}`));
  const newIssuers = metrics.issuers.filter((v) => !known.has(`issuer ${v}`));
  const newSubdomains = metrics.subdomains.filter((v) => !known.has(`subdomain ${v}`));

  const insert = db.prepare(
    `INSERT INTO cert_baseline (site_id, kind, value, status, first_seen, last_seen, approved_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6) ON CONFLICT DO NOTHING`,
  );
  const insertSubdomain = db.prepare(
    `INSERT INTO cert_baseline (site_id, kind, value, status, first_seen, last_seen, checked_at)
     VALUES (?1, 'subdomain', ?2, 'known', ?3, ?3, 0) ON CONFLICT DO NOTHING`,
  );
  const touch = db.prepare('UPDATE cert_baseline SET last_seen = ?4 WHERE site_id = ?1 AND kind = ?2 AND value = ?3');
  const seenIssuers = metrics.issuers.filter((v) => known.has(`issuer ${v}`));
  const seenSubdomains = metrics.subdomains.filter((v) => known.has(`subdomain ${v}`));
  await db.batch([
    ...newIssuers.map((v) => (firstScan ? insert.bind(site.id, 'issuer', v, 'approved', now, now) : insert.bind(site.id, 'issuer', v, 'pending', now, null))),
    ...(firstScan ? [] : newIssuers.map((v) => openIncident(db, Number(site.id), 'cert_issuer', v, now))),
    ...newSubdomains.map((v) => insertSubdomain.bind(site.id, v, now)),
    ...seenIssuers.map((v) => touch.bind(site.id, 'issuer', v, now)),
    ...seenSubdomains.map((v) => touch.bind(site.id, 'subdomain', v, now)),
    markChecked,
  ]);

  const alerts =
    !firstScan && (newIssuers.length || newSubdomains.length)
      ? [{
          dedupKey: `unexpected_cert:${site.id}:${now}`,
          type: /** @type {const} */ ('unexpected_cert'),
          siteId: site.id,
          payload: { domain: metrics.domain, issuers: newIssuers.slice(0, 5), subdomains: newSubdomains.slice(0, 10), more: Math.max(0, newSubdomains.length - 10) },
        }]
      : [];
  return { requests: metrics.requests, alerts };
}

/**
 * @param {D1Database} db
 * @param {number} siteId
 */
export async function listCertBaseline(db, siteId) {
  const { results } = await db
    .prepare(
      `SELECT kind, value, status, first_seen, last_seen FROM cert_baseline WHERE site_id = ?1
        ORDER BY kind, CASE status WHEN 'pending' THEN 0 ELSE 1 END, value`,
    )
    .bind(siteId)
    .all();
  return results;
}

/**
 * Approves a pending issuer, or removes an issuer or subdomain.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {'issuer' | 'subdomain'} kind
 * @param {string} value
 * @param {'approve' | 'remove'} action
 * @param {number} now
 */
export async function reviewCertEntry(db, siteId, kind, value, action, now) {
  const statement =
    action === 'approve'
      ? db
          .prepare("UPDATE cert_baseline SET status = 'approved', approved_at = ?4 WHERE site_id = ?1 AND kind = ?2 AND value = ?3 AND kind = 'issuer'")
          .bind(siteId, kind, value, now)
      : db.prepare('DELETE FROM cert_baseline WHERE site_id = ?1 AND kind = ?2 AND value = ?3').bind(siteId, kind, value);
  const [result] = await db.batch([statement, ...(kind === 'issuer' ? [closeIncident(db, siteId, 'cert_issuer', value, now)] : [])]);
  if (result.meta.changes > 0 && action === 'remove' && kind === 'subdomain') {
    // A subdomain that is no longer watched cannot stay an open takeover risk.
    await db.batch([
      db.prepare("UPDATE findings SET resolved_at = ?3 WHERE site_id = ?1 AND kind = 'takeover' AND subject = ?2 AND resolved_at IS NULL").bind(siteId, value, now),
      closeIncident(db, siteId, 'takeover', value, now),
    ]);
  }
  return result.meta.changes > 0;
}
