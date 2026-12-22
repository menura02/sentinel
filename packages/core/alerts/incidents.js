/**
 * Opening and closing incidents in D1.
 *
 * An incident opens when a problem is confirmed and closes when the recovery is
 * confirmed. Both times are the moments of confirmation, so each is late by about
 * the same amount and the duration between them is close to the real downtime.
 */

/**
 * @typedef {object} IncidentChange
 * @property {number} siteId
 * @property {'down' | 'slow' | 'keyword' | 'header_lost'} kind
 * @property {'open' | 'close'} action
 * @property {string | null} [cause]  short error code, for 'open'
 */

/** @type {Record<string, string>} */
const SEVERITY = { down: 'critical', slow: 'medium' };

/**
 * Applies incident changes in one batch. Opening is a no-op when an incident of the
 * same kind is already open (unique index incidents_one_open); closing is a no-op
 * when none is open.
 * @param {D1Database} db
 * @param {IncidentChange[]} changes
 * @param {number} now  epoch ms
 * @returns {Promise<{ siteId: number, kind: string, action: 'open' | 'close', incidentId: number | null, openedAt: number | null }[]>}
 */
export async function applyIncidentChanges(db, changes, now) {
  if (changes.length === 0) return [];
  const open = db.prepare(
    `INSERT INTO incidents (site_id, kind, cause, opened_at, severity) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT DO NOTHING
     RETURNING id, opened_at`,
  );
  const close = db.prepare(
    `UPDATE incidents SET closed_at = ?3
      WHERE site_id = ?1 AND kind = ?2 AND closed_at IS NULL
     RETURNING id, opened_at`,
  );
  const results = await db.batch(
    changes.map((c) => (c.action === 'open' ? open.bind(c.siteId, c.kind, c.cause ?? null, now, SEVERITY[c.kind] ?? 'high') : close.bind(c.siteId, c.kind, now))),
  );
  return changes.map((c, i) => {
    const row = /** @type {{ id: number, opened_at: number } | undefined} */ (results[i].results?.[0]);
    return { siteId: c.siteId, kind: c.kind, action: c.action, incidentId: row?.id ?? null, openedAt: row?.opened_at ?? null };
  });
}
