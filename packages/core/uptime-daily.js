/**
 * Keeps uptime_daily, the number of checks and failures per site and UTC day,
 * so uptime can be shown for longer than single checks are kept.
 */
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Days kept; a little over a year. */
export const KEEP_DAYS = 400;

/** @param {number} ms */
export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * Brings the counts of one site up to date, at most once an hour per site. It
 * counts from the day of the last run, so a day is complete even when the
 * worker did not run over midnight.
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runUptimeDailyJob(env, now) {
  const db = env.DB;
  const site = await db
    .prepare(
      `SELECT site_id, uptime_rolled_at AS rolled_at FROM site_state
        WHERE last_check_at IS NOT NULL AND (uptime_rolled_at IS NULL OR (uptime_rolled_at <= ?1 AND last_check_at >= uptime_rolled_at))
        ORDER BY COALESCE(uptime_rolled_at, 0), site_id LIMIT 1`,
    )
    .bind(now - HOUR)
    .first();
  if (!site) return { requests: 0, alerts: [] };
  const from = Math.floor(Number(site.rolled_at ?? now) / DAY) * DAY;
  await db.batch([
    // Checks are deleted after a while: a later count of the same day never replaces a larger one.
    db
      .prepare(
        `INSERT INTO uptime_daily (site_id, day, checks, failed)
         SELECT site_id, strftime('%Y-%m-%d', ts / 1000, 'unixepoch') AS d, COUNT(*), SUM(1 - ok)
           FROM checks WHERE site_id = ?1 AND ts >= ?2 GROUP BY d
         ON CONFLICT (site_id, day) DO UPDATE SET checks = excluded.checks, failed = excluded.failed
          WHERE excluded.checks >= uptime_daily.checks`,
      )
      .bind(site.site_id, from),
    db.prepare('DELETE FROM uptime_daily WHERE site_id = ?1 AND day < ?2').bind(site.site_id, utcDay(now - KEEP_DAYS * DAY)),
    db.prepare('UPDATE site_state SET uptime_rolled_at = ?2 WHERE site_id = ?1').bind(site.site_id, now),
  ]);
  return { requests: 0, alerts: [] };
}
