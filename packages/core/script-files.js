/**
 * Script file baseline: decides whether a changed file is worth an alert.
 *
 * Many scripts (tag managers, analytics) are rebuilt all the time, so a file
 * is watched only after LEARN_SCANS daily scans in a row found it unchanged.
 * One that changes MAX_CHANGES times before that is ignored. After that, a
 * change alerts once and waits for review; if the old content comes back, the
 * file is watched again.
 */
import { closeIncident, openIncident, resolvedAlert, reviewAndClose } from './alerts/security-incidents.js';
import { check as filesCheck, REQUESTS } from './checks/script-files.js';
import { measuredSql } from './db.js';
import { saveLibraries } from './libraries.js';
import { pageLibraries } from './security/libraries.js';

const DAY = 24 * 60 * 60 * 1000;
export const LEARN_SCANS = 7;
export const MAX_CHANGES = 3;
/** Files the page has not loaded for this long are forgotten. */
const FORGET_MS = 30 * DAY;
const MAX_IN_ALERT = 5;

/** @typedef {{ status: 'learning' | 'watched' | 'changed' | 'ignored', approved_hash: string, current_hash: string, same_scans: number, changes: number }} FileState */

/**
 * The state of a file after a scan.
 * @param {FileState | undefined} row  undefined for a file seen for the first time
 * @param {string} hash
 * @returns {FileState & { alert: boolean }}
 */
export function nextState(row, hash) {
  if (!row) return { status: 'learning', approved_hash: hash, current_hash: hash, same_scans: 1, changes: 0, alert: false };
  const same = row.current_hash === hash;
  const base = { ...row, current_hash: hash, same_scans: same ? row.same_scans + 1 : 1, changes: row.changes + (same ? 0 : 1), alert: false };
  switch (row.status) {
    case 'learning': {
      const status = base.changes >= MAX_CHANGES ? 'ignored' : base.same_scans >= LEARN_SCANS ? 'watched' : 'learning';
      return { ...base, approved_hash: hash, status };
    }
    case 'watched':
      return hash === row.approved_hash ? base : { ...base, status: 'changed', alert: true };
    case 'changed':
      return hash === row.approved_hash ? { ...base, status: 'watched' } : base;
    default:
      return { ...base, approved_hash: hash };
  }
}

/**
 * Daily job: one site per tick.
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runScriptFilesJob(env, now, budget) {
  if (budget < REQUESTS) return { requests: 0, alerts: [] };
  const db = env.DB;
  const site = await db
    .prepare(
      `SELECT s.id, s.url FROM sites s JOIN site_state st ON st.site_id = s.id
        WHERE s.active = 1 AND s.private_dns = 0 AND (st.script_files_checked_at IS NULL OR st.script_files_checked_at <= ?1)
        ORDER BY COALESCE(st.script_files_checked_at, 0), s.id
        LIMIT 1`,
    )
    .bind(now - DAY)
    .first();
  if (!site) return { requests: 0, alerts: [] };

  const [{ results }, libraries] = await db.batch([
    db.prepare('SELECT * FROM script_files WHERE site_id = ?1').bind(site.id),
    db.prepare("SELECT * FROM site_libraries WHERE site_id = ?1 AND source = 'banner'").bind(site.id),
  ]);
  const rows = new Map(results.map((r) => [String(r.url), r]));
  const known = new Map(results.map((r) => [String(r.url), { hash: String(r.approved_hash), last_seen: Number(r.last_seen) }]));
  const { metrics } = await filesCheck(/** @type {{ url: string }} */ (site), env, { known });

  const upsert = db.prepare(
    `INSERT INTO script_files (site_id, url, status, approved_hash, current_hash, same_scans, changes, first_seen, last_seen, changed_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9)
     ON CONFLICT (site_id, url) DO UPDATE SET
       status = excluded.status, approved_hash = excluded.approved_hash, current_hash = excluded.current_hash,
       same_scans = excluded.same_scans, changes = excluded.changes, last_seen = excluded.last_seen,
       changed_at = COALESCE(excluded.changed_at, script_files.changed_at)`,
  );
  const statements = [db.prepare(`UPDATE site_state SET script_files_checked_at = ?2, ${measuredSql('script_files', '?3')} WHERE site_id = ?1`).bind(site.id, now, metrics.files ? now : null)];
  const changed = [];
  const restored = [];
  for (const { url, hash } of metrics.files ?? []) {
    const row = /** @type {any} */ (rows.get(url));
    const next = nextState(row, hash);
    if (next.alert) {
      changed.push(url);
      statements.push(openIncident(db, Number(site.id), 'script_changed', url, now));
    }
    if (row?.status === 'changed' && next.status === 'watched') {
      restored.push({ kind: 'script_changed', subject: url });
      statements.push(closeIncident(db, Number(site.id), 'script_changed', url, now));
    }
    const changedAt = row && row.current_hash !== hash ? now : null;
    statements.push(upsert.bind(site.id, url, next.status, next.approved_hash, next.current_hash, next.same_scans, next.changes, now, changedAt));
  }
  // A page that could not be read says nothing about which files are gone.
  if (metrics.files) {
    statements.push(
      ...saveLibraries(db, Number(site.id), pageLibraries(metrics.urls, metrics.files, /** @type {any} */ (libraries.results)), now),
      db.prepare('DELETE FROM script_files WHERE site_id = ?1 AND last_seen < ?2').bind(site.id, now - FORGET_MS),
      db
        .prepare(
          `UPDATE security_incidents SET closed_at = ?2 WHERE site_id = ?1 AND kind = 'script_changed' AND closed_at IS NULL
             AND subject NOT IN (SELECT url FROM script_files WHERE site_id = ?1)`,
        )
        .bind(site.id, now),
    );
  }
  await db.batch(statements);

  const siteId = Number(site.id);
  const alerts = changed.length
    ? [{
        dedupKey: `script_changed:${siteId}:${now}`,
        type: /** @type {const} */ ('script_changed'),
        siteId,
        payload: { files: changed.slice(0, MAX_IN_ALERT).map((u) => (u.length > 200 ? `${u.slice(0, 199)}…` : u)), more: Math.max(0, changed.length - MAX_IN_ALERT) },
      }]
    : [];
  return { requests: metrics.requests, alerts: [...alerts, ...resolvedAlert(siteId, restored, `script_changed:${now}`)] };
}

/**
 * A site's script files for the dashboard, the ones to review first.
 * @param {D1Database} db
 * @param {number} siteId
 */
export async function listScriptFiles(db, siteId) {
  const { results } = await db
    .prepare(
      `SELECT url, status, first_seen, last_seen, changed_at FROM script_files WHERE site_id = ?1
        ORDER BY CASE status WHEN 'changed' THEN 0 WHEN 'watched' THEN 1 WHEN 'learning' THEN 2 ELSE 3 END, url`,
    )
    .bind(siteId)
    .all();
  return results;
}

/**
 * approve: accepts the changed content. ignore: stops watching the file.
 * watch: starts learning an ignored file again.
 */
export const FILE_ACTIONS = /** @type {const} */ (['approve', 'ignore', 'watch']);

/**
 * @param {D1Database} db
 * @param {number} siteId
 * @param {string} url
 * @param {typeof FILE_ACTIONS[number]} action
 * @param {number} [now]
 * @returns {Promise<boolean>}  false when the file is not listed, or the action does not apply to its state
 */
export async function reviewScriptFile(db, siteId, url, action, now = Date.now()) {
  const sql = {
    approve: "UPDATE script_files SET status = 'watched', approved_hash = current_hash WHERE site_id = ?1 AND url = ?2 AND status = 'changed'",
    ignore: "UPDATE script_files SET status = 'ignored' WHERE site_id = ?1 AND url = ?2 AND status <> 'ignored'",
    watch: "UPDATE script_files SET status = 'learning', approved_hash = current_hash, same_scans = 1, changes = 0 WHERE site_id = ?1 AND url = ?2 AND status = 'ignored'",
  }[action];
  return reviewAndClose(db, db.prepare(sql).bind(siteId, url), closeIncident(db, siteId, 'script_changed', url, now));
}
