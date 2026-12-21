/**
 * Incidents for the problems read from the page on every check: a lost
 * security header, a weak cookie, a script domain nobody approved. A page can
 * alternate between two versions (two servers, a cache), so a problem ends
 * only after it has stayed away for a while; until then it does not alert again.
 */
import { closeIncident, openIncident } from './alerts/security-incidents.js';
import { missingFlags } from './checks/cookies.js';

const MINUTE = 60_000;
/** How long a problem must stay away before it counts as resolved. */
export const QUIET_MS = { header_lost: 30 * MINUTE, weak_cookie: 24 * 60 * MINUTE, script_domain: 24 * 60 * MINUTE };
/** Finding type → incident kind and the field that names the problem. */
const FINDINGS = { header_lost: ['header_lost', 'header'], weak_cookie: ['weak_cookie', 'cookie'], new_script: ['script_domain', 'domain'] };

/** @typedef {{ kind: string, subject: string, clear_since: number | null }} OpenIncident */

/**
 * Open incidents of these kinds, per site, as a statement for a batch.
 * @param {D1Database} db
 * @param {number[]} siteIds
 */
export function openIncidentsStatement(db, siteIds) {
  return db
    .prepare(
      `SELECT site_id, kind, subject, clear_since FROM security_incidents
        WHERE closed_at IS NULL AND site_id IN (SELECT value FROM json_each(?1)) AND kind IN ('header_lost', 'weak_cookie', 'script_domain')`,
    )
    .bind(JSON.stringify(siteIds));
}

/**
 * @param {D1Database} db
 * @param {number} siteId
 * @param {{ headers: string[] | null, cookies: import('./checks/cookies.js').CookieFlags[] | null, domains: string[] | null }} page
 *   what this check read; null where nothing could be read
 * @param {{ type: string, [key: string]: unknown }[]} findings
 * @param {OpenIncident[]} open  the site's open incidents
 * @param {number} now
 * @returns {{ statements: D1PreparedStatement[], findings: { type: string, [key: string]: unknown }[], resolved: { kind: string, subject: string }[] }}
 *   findings: those that should alert; a problem already open is left out
 */
export function pageIncidents(db, siteId, page, findings, open, now) {
  const statements = [];
  const resolved = [];
  const isOpen = new Set(open.map((i) => `${i.kind} ${i.subject}`));
  const fresh = findings.filter((f) => {
    const map = FINDINGS[f.type];
    if (!map) return true;
    const [kind, field] = map;
    const subject = String(f[field]);
    if (isOpen.has(`${kind} ${subject}`)) return false;
    statements.push(openIncident(db, siteId, kind, subject, now));
    return true;
  });

  const setClear = db.prepare('UPDATE security_incidents SET clear_since = ?4 WHERE site_id = ?1 AND kind = ?2 AND subject = ?3 AND closed_at IS NULL');
  for (const { kind, subject, clear_since: clearSince } of open) {
    const present = stillThere(kind, subject, page);
    if (present === null) continue;
    if (present) {
      if (clearSince !== null) statements.push(setClear.bind(siteId, kind, subject, null));
    } else if (clearSince === null) {
      statements.push(setClear.bind(siteId, kind, subject, now));
    } else if (now - clearSince >= QUIET_MS[kind]) {
      statements.push(closeIncident(db, siteId, kind, subject, now));
      if (kind === 'script_domain') {
        statements.push(db.prepare("DELETE FROM script_baseline WHERE site_id = ?1 AND domain = ?2 AND status = 'pending'").bind(siteId, subject));
      }
      resolved.push({ kind, subject });
    }
  }
  return { statements, findings: fresh, resolved };
}

/**
 * Whether the problem is on the page now, or null when the page does not say.
 * @param {string} kind
 * @param {string} subject
 * @param {{ headers: string[] | null, cookies: import('./checks/cookies.js').CookieFlags[] | null, domains: string[] | null }} page
 */
function stillThere(kind, subject, page) {
  if (kind === 'header_lost') return page.headers && !page.headers.includes(subject);
  if (kind === 'script_domain') return page.domains && page.domains.includes(subject);
  return page.cookies && page.cookies.some((c) => c.name === subject && missingFlags(c).length > 0);
}
