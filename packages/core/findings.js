/**
 * Security findings: opened when a check reports a problem, reopened if it
 * comes back, and resolved when a later check of the same subject is clean.
 */

/**
 * Records one scan of a site for one kind of finding.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {string} kind
 * @param {{ subject: string, severity: string }[]} found  subjects found now
 * @param {string[]} clean  subjects checked and found clean now
 * @param {number} now
 * @returns {Promise<string[]>}  subjects that are new or reopened
 */
export async function recordFindings(db, siteId, kind, found, clean, now) {
  const [opened] = await recordScans(db, kind, [{ siteId, found, clean }], now);
  return opened;
}

/**
 * Records scans of one kind for any number of sites with at most two queries:
 * one that reads the open findings and one batch of writes.
 * @param {D1Database} db
 * @param {string} kind
 * @param {{ siteId: number, found: { subject: string, severity: string }[], clean: string[] }[]} scans
 * @param {number} now
 * @param {D1PreparedStatement[]} [extra]  other writes to send in the same batch
 * @returns {Promise<string[][]>}  per scan, the subjects that are new or reopened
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
  const opened = scans.map(({ siteId, found, clean }) => {
    const open = /** @type {Set<string>} */ (openBySite.get(siteId));
    statements.push(
      ...found.map((f) => upsert.bind(siteId, kind, f.subject, f.severity, now)),
      ...clean.filter((s) => open.has(s)).map((s) => resolve.bind(siteId, kind, s, now)),
    );
    return found.filter((f) => !open.has(f.subject)).map((f) => f.subject);
  });
  if (statements.length) await db.batch(statements);
  return opened;
}
