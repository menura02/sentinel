/**
 * Security findings: opened when a check reports a problem, reopened if it
 * comes back, and resolved when a later check of the same subject is clean.
 */

import { closeIncident, openIncident } from './alerts/security-incidents.js';

/**
 * Records one scan of a site for one kind of finding.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {string} kind
 * @param {{ subject: string, severity: string }[]} found  subjects found now
 * @param {string[]} clean  subjects checked and found clean now
 * @param {number} now
 * @returns {Promise<{ opened: string[], resolved: string[] }>}  subjects that are new or reopened, and those that ended
 */
export async function recordFindings(db, siteId, kind, found, clean, now) {
  const [result] = await recordScans(db, kind, [{ siteId, found, clean }], now);
  return result;
}

/**
 * Records scans of one kind for any number of sites with at most two queries:
 * one that reads the open findings and one batch of writes.
 * @param {D1Database} db
 * @param {string} kind
 * @param {{ siteId: number, found: { subject: string, severity: string }[], clean: string[] }[]} scans
 * @param {number} now
 * @param {D1PreparedStatement[]} [extra]  other writes to send in the same batch
 * @returns {Promise<{ opened: string[], resolved: string[] }[]>}  per scan
 */
export async function recordScans(db, kind, scans, now, extra = []) {
  /** @type {Map<number, Set<string>>} */
  const openBySite = new Map(scans.map((s) => [s.siteId, new Set()]));
  if (scans.length > 0) {
    const { results } = await db
      .prepare('SELECT site_id, subject FROM findings WHERE site_id IN (SELECT value FROM json_each(?1)) AND kind = ?2 AND resolved_at IS NULL')
      .bind(JSON.stringify([...openBySite.keys()]), kind)
      .all();
    for (const r of results) openBySite.get(Number(r.site_id))?.add(String(r.subject));
  }
  const upsert = db.prepare(
    `INSERT INTO findings (site_id, kind, subject, severity, first_seen, last_seen)
     VALUES (?1, ?2, ?3, ?4, ?5, ?5)
     ON CONFLICT (site_id, kind, subject) DO UPDATE SET
       last_seen   = excluded.last_seen,
       severity    = excluded.severity,
       first_seen  = CASE WHEN findings.resolved_at IS NULL THEN findings.first_seen ELSE excluded.first_seen END,
       resolved_at = NULL`,
  );
  const resolve = db.prepare('UPDATE findings SET resolved_at = ?4 WHERE site_id = ?1 AND kind = ?2 AND subject = ?3 AND resolved_at IS NULL');
  const statements = [...extra];
  const outcome = scans.map(({ siteId, found, clean }) => {
    const open = /** @type {Set<string>} */ (openBySite.get(siteId));
    const fresh = found.filter((f) => !open.has(f.subject));
    const resolved = clean.filter((s) => open.has(s));
    statements.push(
      ...found.map((f) => upsert.bind(siteId, kind, f.subject, f.severity, now)),
      ...fresh.map((f) => openIncident(db, siteId, kind, f.subject, now, f.severity)),
      ...resolved.flatMap((s) => [resolve.bind(siteId, kind, s, now), closeIncident(db, siteId, kind, s, now)]),
    );
    return { opened: fresh.map((f) => f.subject), resolved };
  });
  if (statements.length) await db.batch(statements);
  return outcome;
}
