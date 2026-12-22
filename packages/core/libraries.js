/**
 * Vulnerability scan: stores the libraries found on each site, asks OSV about
 * every version in use once a day, and keeps one finding per vulnerable
 * version on a site. A version that is only a guess is shown in the dashboard
 * but never alerts and never costs points.
 */
import { resolvedAlert } from './alerts/security-incidents.js';
import { measuredSql } from './db.js';
import { recordScans } from './findings.js';
import { isExact } from './security/libraries.js';
import { compareSemver, fetchAdvisory, fixedVersion, MAX_QUERIES, queryVersions } from './security/osv.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Advisories read in one tick; the rest follow on the next. */
export const MAX_DETAILS = 10;
const MAX_IN_ALERT = 5;
const ORDER = ['critical', 'high', 'medium', null, 'low'];

/** @typedef {import('./security/osv.js').Severity} Severity */
/** @typedef {{ id: string, cve: string | null, severity: Severity | null, summary: string, fixed: string | null }} Vulnerability */

/**
 * Statements that replace a site's libraries, for the batch of the scan that found them.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {import('./security/libraries.js').FoundLibrary[]} libraries
 * @param {number} now
 */
export function saveLibraries(db, siteId, libraries, now) {
  const rows = libraries.map((l) => ({ ...l, exact: isExact(l.version) ? 1 : 0 }));
  return [
    db
      .prepare(
        `INSERT INTO site_libraries (site_id, file_key, package, version, exact, certainty, source, url, first_seen, last_seen)
         SELECT ?1, value ->> 'file_key', value ->> 'package', value ->> 'version', value ->> 'exact', value ->> 'certainty', value ->> 'source', value ->> 'url', ?3, ?3
           FROM json_each(?2) WHERE true
         ON CONFLICT (site_id, file_key, package, version) DO UPDATE SET
           certainty = excluded.certainty, source = excluded.source, url = excluded.url, last_seen = excluded.last_seen`,
      )
      .bind(siteId, JSON.stringify(rows), now),
    db.prepare('DELETE FROM site_libraries WHERE site_id = ?1 AND last_seen <> ?2').bind(siteId, now),
    db.prepare('UPDATE site_state SET libraries_scanned_at = ?2 WHERE site_id = ?1').bind(siteId, now),
  ];
}

/**
 * Job of every tick: asks OSV about versions that are due, or else brings the
 * findings of one site up to date.
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runLibrariesJob(env, now, budget) {
  const db = env.DB;
  const { results: due } = await db
    .prepare(
      `SELECT DISTINCT l.package, l.version, c.advisories, c.checked_at
         FROM site_libraries l
         JOIN sites s ON s.id = l.site_id AND s.active = 1
         LEFT JOIN library_checks c ON c.package = l.package AND c.version = l.version
        WHERE l.exact = 1 AND (c.next_check_at IS NULL OR c.next_check_at <= ?1)
        LIMIT ?2`,
    )
    .bind(now, MAX_QUERIES)
    .all();
  if (due.length > 0) return budget < 2 ? { requests: 0, alerts: [] } : { requests: await refresh(db, /** @type {any} */ (due), now, budget), alerts: [] };
  return { requests: 0, alerts: await evaluateNextSite(db, now) };
}

/**
 * @param {D1Database} db
 * @param {{ package: string, version: string, advisories: string | null, checked_at: number | null }[]} due
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<number>}  requests made
 */
async function refresh(db, due, now, budget) {
  const later = db.prepare(
    `INSERT INTO library_checks (package, version, next_check_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (package, version) DO UPDATE SET next_check_at = excluded.next_check_at`,
  );
  const answers = await queryVersions(due);
  if (!answers) {
    await db.batch(due.map((l) => later.bind(l.package, l.version, now + HOUR)));
    return 1;
  }

  const modified = new Map(answers.flat().map((a) => [a.id, a.modified]));
  const { results: stored } = await db.prepare('SELECT id, modified FROM advisories WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify([...modified.keys()])).all();
  const known = new Map(stored.map((r) => [String(r.id), String(r.modified)]));
  const wanted = [...modified].filter(([id, at]) => known.get(id) !== at).map(([id]) => id);
  const batch = wanted.slice(0, Math.min(MAX_DETAILS, budget - 1));
  const details = await Promise.all(batch.map(fetchAdvisory));

  const upsert = db.prepare(
    `INSERT INTO advisories (id, modified, severity, summary, cve, affected, withdrawn, fetched_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
     ON CONFLICT (id) DO UPDATE SET modified = excluded.modified, severity = excluded.severity, summary = excluded.summary, cve = excluded.cve,
       affected = excluded.affected, withdrawn = excluded.withdrawn, fetched_at = excluded.fetched_at`,
  );
  const statements = [];
  for (const a of details) {
    if (!a) continue;
    // The time from the list is kept: it is what the next list is compared with.
    statements.push(upsert.bind(a.id, modified.get(a.id), a.severity, a.summary, a.cve, JSON.stringify(a.affected), a.withdrawn ? 1 : 0, now));
    known.set(a.id, a.modified);
  }
  const failed = new Set(batch.filter((_, i) => !details[i]));
  const save = db.prepare(
    `INSERT INTO library_checks (package, version, advisories, checked_at, added_at, next_check_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT (package, version) DO UPDATE SET advisories = excluded.advisories, checked_at = excluded.checked_at,
       added_at = COALESCE(excluded.added_at, library_checks.added_at), next_check_at = excluded.next_check_at`,
  );
  due.forEach((l, i) => {
    const ids = answers[i].map((a) => a.id);
    const missing = ids.filter((id) => !known.has(id));
    if (missing.length > 0) {
      // Not all details are here yet, so the version keeps its last complete answer.
      statements.push(later.bind(l.package, l.version, missing.some((id) => failed.has(id)) ? now + HOUR : now));
      return;
    }
    const before = new Set(l.advisories ? JSON.parse(l.advisories) : []);
    const added = l.checked_at !== null && ids.some((id) => !before.has(id));
    statements.push(save.bind(l.package, l.version, JSON.stringify(ids), now, added ? now : null, now + DAY));
  });
  statements.push(
    db.prepare('DELETE FROM library_checks WHERE NOT EXISTS (SELECT 1 FROM site_libraries l WHERE l.package = library_checks.package AND l.version = library_checks.version)'),
    db.prepare('DELETE FROM advisories WHERE fetched_at < ?1 AND id NOT IN (SELECT j.value FROM library_checks c, json_each(c.advisories) j)').bind(now - DAY),
  );
  await db.batch(statements);
  return 1 + batch.length;
}

/**
 * @param {D1Database} db
 * @param {number} siteId
 */
const libraryStatements = (db, siteId) => [
  db
    .prepare(
      `SELECT l.package, l.version, l.exact, l.certainty, l.source, l.url, c.advisories, c.checked_at, c.added_at
         FROM site_libraries l LEFT JOIN library_checks c ON c.package = l.package AND c.version = l.version
        WHERE l.site_id = ?1 ORDER BY l.package, l.version, CASE l.certainty WHEN 'certain' THEN 0 WHEN 'likely' THEN 1 ELSE 2 END`,
    )
    .bind(siteId),
  db
    .prepare(
      `SELECT id, severity, summary, cve, affected FROM advisories WHERE withdrawn = 0 AND id IN (
         SELECT j.value FROM site_libraries l JOIN library_checks c ON c.package = l.package AND c.version = l.version, json_each(c.advisories) j WHERE l.site_id = ?1)`,
    )
    .bind(siteId),
];

/**
 * One entry per package and version. Both the libraries and the
 * vulnerabilities of each come worst first.
 * @param {any[]} rows
 * @param {any[]} advisories
 */
function combine(rows, advisories) {
  const byId = new Map(advisories.map((a) => [String(a.id), a]));
  /** @type {Map<string, { package: string, version: string, exact: boolean, certainty: string, source: string, files: string[], checked_at: number | null, added_at: number | null, fixed: string | null, vulnerabilities: Vulnerability[] }>} */
  const out = new Map();
  for (const r of rows) {
    const key = `${r.package}@${r.version}`;
    const entry = out.get(key);
    // Rows come with the surest first, so the first one sets the certainty.
    if (entry) {
      entry.files.push(String(r.url));
      continue;
    }
    const vulnerabilities = /** @type {string[]} */ (r.advisories ? JSON.parse(r.advisories) : [])
      .flatMap((id) => byId.get(id) ?? [])
      .map((a) => ({ id: String(a.id), cve: a.cve ?? null, severity: a.severity ?? null, summary: String(a.summary), fixed: fixedVersion(JSON.parse(a.affected), r.package, r.version) }))
      .sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity) || a.id.localeCompare(b.id));
    const fixes = vulnerabilities.map((v) => v.fixed);
    out.set(key, {
      package: r.package, version: r.version, exact: r.exact === 1, certainty: r.certainty, source: r.source, files: [String(r.url)],
      checked_at: r.checked_at ?? null, added_at: r.added_at ?? null,
      // Only a version that fixes all of them is worth naming for the library as a whole.
      fixed: fixes.length && fixes.every((f) => f !== null) ? /** @type {string} */ ([...fixes].sort((a, b) => compareSemver(String(a), String(b))).at(-1)) : null,
      vulnerabilities,
    });
  }
  const rank = (/** @type {{ vulnerabilities: Vulnerability[] }} */ l) => (l.vulnerabilities.length ? ORDER.indexOf(l.vulnerabilities[0].severity) : ORDER.length);
  return [...out.values()].sort((a, b) => rank(a) - rank(b) || a.package.localeCompare(b.package));
}

/**
 * @param {D1Database} db
 * @param {number} now
 * @returns {Promise<import('./alerts/outbox.js').Alert[]>}
 */
async function evaluateNextSite(db, now) {
  const site = await db
    .prepare(
      `SELECT s.id, st.libraries_evaluated_at AS evaluated_at FROM sites s JOIN site_state st ON st.site_id = s.id
        WHERE s.active = 1 AND st.libraries_scanned_at IS NOT NULL
          AND (st.libraries_evaluated_at IS NULL OR st.libraries_scanned_at > st.libraries_evaluated_at
               OR EXISTS (SELECT 1 FROM site_libraries l JOIN library_checks c ON c.package = l.package AND c.version = l.version
                           WHERE l.site_id = s.id AND c.checked_at > st.libraries_evaluated_at))
        ORDER BY COALESCE(st.libraries_evaluated_at, 0), s.id LIMIT 1`,
    )
    .first();
  if (!site) return [];
  const siteId = Number(site.id);
  const [rows, advisories, open] = await db.batch([
    ...libraryStatements(db, siteId),
    db.prepare("SELECT subject FROM findings WHERE site_id = ?1 AND kind = 'vulnerable_library' AND resolved_at IS NULL").bind(siteId),
  ]);
  const sure = combine(rows.results, advisories.results).filter((l) => l.exact && l.certainty !== 'uncertain');
  const subject = (/** @type {{ package: string, version: string }} */ l) => `${l.package}@${l.version}`;
  const vulnerable = sure.filter((l) => l.vulnerabilities.length > 0);
  // How serious a flaw is on this site cannot be seen from outside, so it is
  // recorded as high at most: a critical one would fail the whole grade.
  const found = vulnerable.map((l) => {
    const worst = l.vulnerabilities[0].severity ?? 'medium';
    return { subject: subject(l), severity: worst === 'critical' ? 'high' : worst };
  });
  const undecided = new Set([...vulnerable, ...sure.filter((l) => l.checked_at === null)].map(subject));
  const clean = open.results.map((r) => String(r.subject)).filter((s) => !undecided.has(s));
  const complete = sure.every((l) => l.checked_at !== null && now - l.checked_at < 7 * DAY);

  const mark = db.prepare(`UPDATE site_state SET libraries_evaluated_at = ?2, ${measuredSql('libraries', '?3')} WHERE site_id = ?1`).bind(siteId, now, complete ? now : null);
  const [{ opened, resolved }] = await recordScans(db, 'vulnerable_library', [{ siteId, found, clean }], now, [mark]);
  const isNew = new Set(opened);
  const news = vulnerable.filter((l) => isNew.has(subject(l)) || (l.added_at !== null && l.added_at > Number(site.evaluated_at ?? 0)));
  /** @type {import('./alerts/outbox.js').Alert[]} */
  const alerts = resolvedAlert(siteId, resolved.map((s) => ({ kind: 'vulnerable_library', subject: s })), `vulnerable_library:${now}`);
  if (news.length > 0) {
    alerts.push({
      dedupKey: `vulnerable_library:${siteId}:${now}`,
      type: 'vulnerable_library',
      siteId,
      payload: /** @type {any} */ ({
        libraries: news.slice(0, MAX_IN_ALERT).map((l) => ({
          name: l.package, version: l.version, certainty: l.certainty, severity: l.vulnerabilities[0].severity, fixed: l.fixed,
          ids: l.vulnerabilities.slice(0, 3).map((v) => v.cve ?? v.id), count: l.vulnerabilities.length,
        })),
        more: Math.max(0, news.length - MAX_IN_ALERT),
      }),
    });
  }
  return alerts;
}

/**
 * A site's libraries for the dashboard, vulnerable ones first.
 * @param {D1Database} db
 * @param {number} siteId
 */
export async function listLibraries(db, siteId) {
  const [rows, advisories, state] = await db.batch([
    ...libraryStatements(db, siteId),
    db.prepare('SELECT libraries_scanned_at FROM site_state WHERE site_id = ?1').bind(siteId),
  ]);
  const libraries = combine(rows.results, advisories.results).map(({ added_at, ...l }) => l);
  return { scanned_at: state.results[0]?.libraries_scanned_at ?? null, libraries };
}
