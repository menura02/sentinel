/**
 * D1 queries for the script baseline (approved and pending script domains).
 */
import { closeIncident, reviewAndClose } from './alerts/security-incidents.js';
import { openIncidentsStatement } from './page-incidents.js';
import { followDomainReview } from './resources.js';

/**
 * Loads what the page checks compare with, in one query: each site's known
 * script domains and its open incidents.
 * @param {D1Database} db
 * @param {number[]} siteIds
 * @returns {Promise<{ domains: Map<number, string[]>, incidents: Map<number, import('./page-incidents.js').OpenIncident[]> }>}
 */
export async function loadBaselines(db, siteIds) {
  const domains = new Map();
  const incidents = new Map();
  if (siteIds.length === 0) return { domains, incidents };
  const [baseline, open] = await db.batch([
    db.prepare('SELECT site_id, domain FROM script_baseline WHERE site_id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(siteIds)),
    openIncidentsStatement(db, siteIds),
  ]);
  const add = (map, key, value) => map.set(key, [...(map.get(key) ?? []), value]);
  for (const row of baseline.results) add(domains, row.site_id, row.domain);
  for (const row of open.results) add(incidents, row.site_id, { kind: row.kind, subject: row.subject, clear_since: row.clear_since });
  return { domains, incidents };
}

/**
 * Statements that record a scan: on the first scan every domain is approved;
 * later, new domains are added as pending and known ones get a new last_seen.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {string[]} domains
 * @param {boolean} firstScan
 * @param {number} now
 */
export function scanStatements(db, siteId, domains, firstScan, now) {
  const upsert = db.prepare(
    `INSERT INTO script_baseline (site_id, domain, status, first_seen, last_seen, approved_at)
     VALUES (?1, ?2, ?3, ?4, ?4, ?5)
     ON CONFLICT (site_id, domain) DO UPDATE SET last_seen = excluded.last_seen`,
  );
  const statements = domains.map((d) => upsert.bind(siteId, d, firstScan ? 'approved' : 'pending', now, firstScan ? now : null));
  if (firstScan) {
    statements.push(db.prepare('UPDATE site_state SET scripts_scanned_at = ?2 WHERE site_id = ?1').bind(siteId, now));
  }
  return statements;
}

/**
 * Lists a site's script domains for the dashboard.
 * @param {D1Database} db
 * @param {number} siteId
 */
export async function listScriptDomains(db, siteId) {
  const { results } = await db
    .prepare(
      `SELECT domain, status, first_seen, last_seen, approved_at FROM script_baseline
        WHERE site_id = ?1 ORDER BY status DESC, domain`,
    )
    .bind(siteId)
    .all();
  return results;
}

/**
 * Approves a pending domain, or removes a domain from the list (it is then
 * reported again if the page still loads it).
 * @param {D1Database} db
 * @param {number} siteId
 * @param {string} domain
 * @param {'approve' | 'remove'} action
 * @param {number} now
 * @returns {Promise<boolean>} false when the domain is not on the site's list
 */
export async function reviewScriptDomain(db, siteId, domain, action, now) {
  const statement =
    action === 'approve'
      ? db.prepare("UPDATE script_baseline SET status = 'approved', approved_at = ?3 WHERE site_id = ?1 AND domain = ?2").bind(siteId, domain, now)
      : db.prepare('DELETE FROM script_baseline WHERE site_id = ?1 AND domain = ?2').bind(siteId, domain);
  return reviewAndClose(db, statement, closeIncident(db, siteId, 'script_domain', domain, now), ...followDomainReview(db, siteId, domain, action, now));
}
