/**
 * Shared D1 helpers for the worker and the dashboard API.
 * Query functions are added with the roadmap items that need them.
 */

/** Site states, matching the CHECK constraint on site_state.status. */
export const SITE_STATUSES = /** @type {const} */ (['UP', 'DOWN', 'MAINTENANCE', 'PAUSED', 'UNKNOWN']);

/** Allowed per-site check intervals in minutes, matching the CHECK constraint on sites.interval_min. */
export const CHECK_INTERVALS = /** @type {const} */ ([1, 5, 15, 30, 60]);

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/**
 * @typedef {object} DueSite
 * @property {number} id
 * @property {string} name
 * @property {string} url
 * @property {number} interval_min
 * @property {string | null} keyword
 * @property {string | null} error_keyword
 * @property {number} maintenance
 * @property {number} [private_dns]  1 while the host resolves to a private address
 * @property {string} [http_method]
 * @property {string | null} [request_headers]
 * @property {string | null} [request_body]
 * @property {string | null} [auth_secret]
 * @property {string | null} [expected_status]
 * @property {string | null} [json_assertions]
 * @property {string | null} headers  JSON list of security headers seen in the last check (site_state.headers)
 * @property {number} consecutive_failures
 * @property {number} consecutive_successes
 * @property {number} down_open     1 when a down incident is open for the site
 * @property {number} keyword_open  1 when a keyword incident is open for the site
 * @property {number} slow_open     1 when a slow response incident is open for the site
 * @property {number} consecutive_slow  slow answers in a row
 * @property {number} consecutive_fast  fast answers in a row
 * @property {string | null} status  status stored by the previous check
 * @property {number | null} scripts_scanned_at  when the first script scan ran, or null
 * @property {string | null} cookies  JSON cookie flags from the last check
 */

/**
 * Active sites whose next check time has arrived, most overdue first.
 * Sites without a state row (never checked) are due immediately. Paused sites are skipped;
 * sites in maintenance mode are still checked.
 * @param {D1Database} db
 * @param {number} now   epoch ms
 * @param {number} limit
 * @returns {Promise<DueSite[]>}
 */
export async function listDueSites(db, now, limit) {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.name, s.url, s.interval_min, s.keyword, s.error_keyword, s.maintenance, s.private_dns,
              s.http_method, s.request_headers, s.request_body, s.auth_secret, s.expected_status, s.json_assertions, st.headers, st.status, st.scripts_scanned_at, st.cookies,
              COALESCE(st.consecutive_failures, 0)  AS consecutive_failures,
              COALESCE(st.consecutive_successes, 0) AS consecutive_successes,
              EXISTS (SELECT 1 FROM incidents i
                       WHERE i.site_id = s.id AND i.kind = 'down' AND i.closed_at IS NULL) AS down_open,
              EXISTS (SELECT 1 FROM incidents i
                       WHERE i.site_id = s.id AND i.kind = 'keyword' AND i.closed_at IS NULL) AS keyword_open,
              EXISTS (SELECT 1 FROM incidents i
                       WHERE i.site_id = s.id AND i.kind = 'slow' AND i.closed_at IS NULL) AS slow_open,
              COALESCE(st.consecutive_slow, 0) AS consecutive_slow,
              COALESCE(st.consecutive_fast, 0) AS consecutive_fast
         FROM sites s
         LEFT JOIN site_state st ON st.site_id = s.id
        WHERE s.active = 1
          AND (st.next_check_at IS NULL OR st.next_check_at <= ?1)
        ORDER BY COALESCE(st.next_check_at, 0), s.id
        LIMIT ?2`,
    )
    .bind(now, limit)
    .all();
  return /** @type {DueSite[]} */ (results);
}

/**
 * The time a site is next due: the start of the tick's minute plus the site's interval.
 * Aligning to the minute keeps the schedule from drifting by the few seconds a tick takes.
 * @param {number} intervalMin
 * @param {number} tickTime  epoch ms of the cron tick
 */
export function nextCheckAt(intervalMin, tickTime) {
  return Math.floor(tickTime / MINUTE) * MINUTE + intervalMin * MINUTE;
}

/**
 * @typedef {object} CheckRow
 * @property {number} siteId
 * @property {number} intervalMin
 * @property {boolean} ok
 * @property {number | null} statusCode
 * @property {number} responseMs
 * @property {boolean} retried
 * @property {string | null} error
 * @property {boolean | null} [keywordOk]  keyword check result, or null when not evaluated
 * @property {string[] | null} [headers]   security headers present, or null to keep the previous list
 * @property {Record<string, string> | null} [headerValues]  values of those headers
 * @property {number} [failures]   consecutive failed checks including this one
 * @property {number} [successes]  consecutive successful checks including this one
 * @property {number} [slow]       slow answers in a row including this one
 * @property {number} [fast]       fast answers in a row including this one
 * @property {string} [status]     site status after this check (see status.js)
 * @property {object[] | null} [cookies]       cookie names and flags, or null to keep the previous list
 * @property {object[] | null} [versionLeaks]  version-revealing headers, or null to keep the previous list
 */

/**
 * Writes check results to `checks` and the latest values to `site_state` in one batch.
 * @param {D1Database} db
 * @param {CheckRow[]} rows
 * @param {number} tickTime  epoch ms of the cron tick, used for the next due time
 * @param {number} now       epoch ms when the checks finished
 */
export async function saveCheckResults(db, rows, tickTime, now) {
  if (rows.length === 0) return;
  const insertCheck = db.prepare(
    `INSERT INTO checks (site_id, ts, ok, status_code, response_ms, retried, error)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
  );
  const upsertState = db.prepare(
    `INSERT INTO site_state (site_id, last_check_at, next_check_at, last_status_code, last_response_ms, last_error,
                             keyword_ok, headers, consecutive_failures, consecutive_successes, status,
                             cookies, version_leaks, header_values, consecutive_slow, consecutive_fast, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?2)
     ON CONFLICT (site_id) DO UPDATE SET
       last_check_at    = excluded.last_check_at,
       next_check_at    = excluded.next_check_at,
       last_status_code = excluded.last_status_code,
       last_response_ms = excluded.last_response_ms,
       last_error       = excluded.last_error,
       keyword_ok       = excluded.keyword_ok,
       headers          = COALESCE(excluded.headers, site_state.headers),
       consecutive_failures  = excluded.consecutive_failures,
       consecutive_successes = excluded.consecutive_successes,
       status           = excluded.status,
       cookies          = COALESCE(excluded.cookies, site_state.cookies),
       version_leaks    = COALESCE(excluded.version_leaks, site_state.version_leaks),
       header_values    = COALESCE(excluded.header_values, site_state.header_values),
       consecutive_slow = excluded.consecutive_slow,
       consecutive_fast = excluded.consecutive_fast,
       updated_at       = excluded.updated_at`,
  );
  const statements = rows.flatMap((r) => [
    insertCheck.bind(r.siteId, now, r.ok ? 1 : 0, r.statusCode, r.responseMs, r.retried ? 1 : 0, r.error),
    upsertState.bind(
      r.siteId,
      now,
      nextCheckAt(r.intervalMin, tickTime),
      r.statusCode,
      r.responseMs,
      r.error,
      r.keywordOk == null ? null : r.keywordOk ? 1 : 0,
      r.headers ? JSON.stringify(r.headers) : null,
      r.failures ?? (r.ok ? 0 : 1),
      r.successes ?? (r.ok ? 1 : 0),
      r.status ?? 'UNKNOWN',
      r.cookies ? JSON.stringify(r.cookies) : null,
      r.versionLeaks ? JSON.stringify(r.versionLeaks) : null,
      r.headerValues ? JSON.stringify(r.headerValues) : null,
      r.slow ?? 0,
      r.fast ?? 0,
    ),
  ]);
  await db.batch(statements);
}

/**
 * Reads all settings as a key/value map.
 * @param {D1Database} db
 * @returns {Promise<Record<string, string>>}
 */
export async function getSettings(db) {
  const { results } = await db.prepare('SELECT key, value FROM settings').all();
  return Object.fromEntries(results.map((r) => [r.key, r.value]));
}

/**
 * Parses a positive integer setting, falling back to a default when it is missing or invalid.
 * @param {Record<string, string>} settings
 * @param {string} key
 * @param {number} fallback
 */
export function intSetting(settings, key, fallback) {
  const n = Number.parseInt(String(settings[key] ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Reads one setting as an integer, falling back to a default when it is missing or invalid.
 * @param {D1Database} db
 * @param {string} key
 * @param {number} fallback
 */
export async function getIntSetting(db, key, fallback) {
  const value = await db.prepare('SELECT value FROM settings WHERE key = ?1').bind(key).first('value');
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const DEFAULT_RETENTION_DAYS = 30;
/** Old check rows deleted per hour on top of twice what the last hour added. */
export const PRUNE_EXTRA = 500;

/**
 * Deletes check rows older than the retention period (settings.checks_retention_days).
 * Oldest first and in portions: after the period is shortened, deleting everything
 * at once could use up the free plan's daily allowance of written rows.
 * @param {D1Database} db
 * @param {number} now  epoch ms
 * @returns {Promise<number>} number of rows deleted
 */
export async function pruneChecks(db, now) {
  const days = await getIntSetting(db, 'checks_retention_days', DEFAULT_RETENTION_DAYS);
  const result = await db
    .prepare(
      `DELETE FROM checks WHERE id IN (
         SELECT id FROM checks WHERE ts < ?1 ORDER BY ts
          LIMIT ${PRUNE_EXTRA} + 2 * (SELECT COUNT(*) FROM checks WHERE ts > ?2))`,
    )
    .bind(now - days * DAY, now - 60 * MINUTE)
    .run();
  return result.meta.changes;
}

/**
 * Turns maintenance mode on or off for a site.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {boolean} enabled
 * @param {number} now  epoch ms
 * @returns {Promise<boolean>} false when the site does not exist
 */
export async function setMaintenance(db, siteId, enabled, now) {
  const result = await db
    .prepare('UPDATE sites SET maintenance = ?2, updated_at = ?3 WHERE id = ?1')
    .bind(siteId, enabled ? 1 : 0, now)
    .run();
  return result.meta.changes > 0;
}

/**
 * SQL that notes a conclusive run of a daily check in site_state.measured. The
 * *_checked_at columns also move when a check could not measure anything.
 * @param {'exposed' | 'spam' | 'dnsbl' | 'cms' | 'certs' | 'takeover' | 'script_files' | 'unsafe' | 'libraries'} check
 * @param {string} at  SQL parameter with the time, NULL when the run was not conclusive
 */
export const measuredSql = (check, at) =>
  `measured = CASE WHEN ${at} IS NULL THEN measured ELSE json_set(COALESCE(measured, '{}'), '$.${check}', ${at}) END`;
