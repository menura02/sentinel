/**
 * Security incidents: every problem has a start, an end and a severity. One
 * alert is sent when it opens (by the check that found it) and one when it is
 * resolved. The statements are meant to join a batch the caller sends anyway,
 * so they cost no extra query.
 */

/** @typedef {'critical' | 'high' | 'medium' | 'low'} Severity */

/** Severity of the kinds that do not carry one of their own. */
export const SEVERITY = /** @type {const} */ ({
  script_domain: 'critical',
  script_changed: 'high',
  page_resource: 'high',
  dns_record: 'high',
  cert_issuer: 'high',
  private_address: 'high',
  no_https_redirect: 'high',
  ssl_expiring: 'high',
  search_blocked: 'high',
  header_lost: 'medium',
  weak_cookie: 'medium',
  integration: 'medium',
});

/**
 * Opens an incident unless the same problem is already open. Its result has
 * one row when it was opened now.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {string} kind
 * @param {string} subject
 * @param {number} now
 * @param {string} [severity]
 */
export function openIncident(db, siteId, kind, subject, now, severity = SEVERITY[kind] ?? 'medium') {
  return db
    .prepare(
      `INSERT INTO security_incidents (site_id, kind, subject, severity, opened_at) VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT DO NOTHING RETURNING subject`,
    )
    .bind(siteId, kind, subject, severity, now);
}

/**
 * Closes an incident. Its result has one row when there was one to close.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {string} kind
 * @param {string} subject
 * @param {number} now
 */
export function closeIncident(db, siteId, kind, subject, now) {
  return db
    .prepare(
      `UPDATE security_incidents SET closed_at = MAX(?4, opened_at), clear_since = NULL
        WHERE site_id = ?1 AND kind = ?2 AND subject = ?3 AND closed_at IS NULL RETURNING subject`,
    )
    .bind(siteId, kind, subject, now);
}

/**
 * Runs a review write (approve, remove) together with the statement that
 * closes its incident. No "resolved" alert: the person did it themselves.
 * @param {D1Database} db
 * @param {D1PreparedStatement} write
 * @param {...D1PreparedStatement} close
 * @returns {Promise<boolean>}  whether the write changed a row
 */
export async function reviewAndClose(db, write, ...close) {
  const [result] = await db.batch([write, ...close]);
  return result.meta.changes > 0;
}

/** @typedef {{ kind: string, subject: string }} ResolvedItem */

/**
 * The alert for problems that are gone: one message for everything one check
 * found resolved on a site. An empty list when there is nothing to report.
 * @param {number | null} siteId
 * @param {ResolvedItem[]} items
 * @param {string} key  tells this message apart from others, usually kind and time
 * @param {Record<string, unknown>} [extra]
 * @returns {import('./outbox.js').Alert[]}
 */
export function resolvedAlert(siteId, items, key, extra = {}) {
  if (items.length === 0) return [];
  return [{ dedupKey: `resolved:${siteId ?? 0}:${key}`, type: 'resolved', siteId, payload: /** @type {any} */ ({ items: items.slice(0, 10), more: Math.max(0, items.length - 10), ...extra }) }];
}
