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
  const { results } = await db
    .prepare('SELECT subject FROM findings WHERE site_id = ?1 AND kind = ?2 AND resolved_at IS NULL')
    .bind(siteId, kind)
    .all();
  const open = new Set(results.map((r) => String(r.subject)));
  const opened = found.filter((f) => !open.has(f.subject)).map((f) => f.subject);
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
  const statements = [
    ...found.map((f) => upsert.bind(siteId, kind, f.subject, f.severity, now)),
    ...clean.filter((s) => open.has(s)).map((s) => resolve.bind(siteId, kind, s, now)),
  ];
  if (statements.length) await db.batch(statements);
  return opened;
}
