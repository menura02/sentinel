/**
 * Longer periods for the charts of the site detail page. The page itself loads
 * 24 hours of response times and 30 days of uptime (detail.js); these series
 * are read only when someone picks another period.
 */
import { DEFAULT_RETENTION_DAYS, getIntSetting } from './db.js';
import { utcDay } from './uptime-daily.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Days of response times that can be chosen, with the width of one point. */
export const RESPONSE_PERIODS = /** @type {const} */ ({ 7: HOUR, 30: 4 * HOUR, 90: 12 * HOUR });
/** Days of uptime that can be chosen, with the days in one bar. A year is 52 whole weeks. */
export const UPTIME_PERIODS = /** @type {const} */ ({ 90: { bars: 90, days: 1 }, 365: { bars: 52, days: 7 } });

/**
 * Response times from the stored checks, averaged per point.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {number} now
 * @param {keyof typeof RESPONSE_PERIODS} days
 */
export async function getResponseSeries(db, siteId, now, days) {
  const bucket = RESPONSE_PERIODS[days];
  // Whole points only: the last one is the bucket that contains now.
  const end = (Math.floor(now / bucket) + 1) * bucket;
  const since = end - days * DAY;
  const [points, p95] = await db.batch([
    db
      .prepare(
        // The bucket is inlined because D1 may bind numbers as REAL (see detail.js).
        `SELECT (ts / ${bucket}) * ${bucket} AS bucket,
                CAST(ROUND(AVG(response_ms)) AS INTEGER) AS avg_ms,
                COUNT(*) AS checks,
                SUM(1 - ok) AS failed
           FROM checks
          WHERE site_id = ?1 AND ts >= ?2
          GROUP BY bucket
          ORDER BY bucket`,
      )
      .bind(siteId, since),
    db
      .prepare(
        `WITH r AS (
           SELECT response_ms, ROW_NUMBER() OVER (ORDER BY response_ms) AS n, COUNT(*) OVER () AS total
             FROM checks
            WHERE site_id = ?1 AND ts >= ?2 AND response_ms IS NOT NULL
         )
         SELECT response_ms AS p95 FROM r WHERE n = MAX(1, (total * 95 + 99) / 100)`,
      )
      .bind(siteId, since),
  ]);
  return {
    days,
    since,
    end,
    bucket_ms: bucket,
    retention_days: await getIntSetting(db, 'checks_retention_days', DEFAULT_RETENTION_DAYS),
    p95_ms: p95.results[0] ? Number(p95.results[0].p95) : null,
    points: points.results.map((p) => ({
      ts: Number(p.bucket),
      avg_ms: p.avg_ms == null ? null : Number(p.avg_ms),
      checks: Number(p.checks),
      failed: Number(p.failed),
    })),
  };
}

/**
 * Uptime from the daily counts, which are kept for over a year. Days are UTC days.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {number} now
 * @param {keyof typeof UPTIME_PERIODS} days
 */
export async function getUptimeSeries(db, siteId, now, days) {
  const period = UPTIME_PERIODS[days];
  const length = period.bars * period.days;
  const start = Math.floor(now / DAY) * DAY - (length - 1) * DAY;
  const { results } = await db
    .prepare('SELECT day, checks, failed FROM uptime_daily WHERE site_id = ?1 AND day >= ?2 ORDER BY day')
    .bind(siteId, utcDay(start))
    .all();

  const bars = Array.from({ length: period.bars }, (_, i) => ({
    day: utcDay(start + i * period.days * DAY),
    last_day: utcDay(start + ((i + 1) * period.days - 1) * DAY),
    checks: 0,
    failed: 0,
  }));
  let checks = 0;
  let failed = 0;
  let badDays = 0;
  for (const row of results) {
    const bar = bars[Math.floor((Date.parse(String(row.day)) - start) / DAY / period.days)];
    if (!bar) continue;
    bar.checks += Number(row.checks);
    bar.failed += Number(row.failed);
    checks += Number(row.checks);
    failed += Number(row.failed);
    if (Number(row.failed) > 0) badDays++;
  }
  return {
    days,
    bar_days: period.days,
    uptime: percent(checks, failed),
    bad_days: badDays,
    first_day: results[0] ? String(results[0].day) : null,
    bars: bars.map((b) => ({ ...b, uptime: percent(b.checks, b.failed) })),
  };
}

/**
 * Rounded down, so a period with an outage never shows as 100 %.
 * @param {number} checks
 * @param {number} failed
 */
function percent(checks, failed) {
  return checks ? Math.floor(((checks - failed) / checks) * 10_000) / 100 : null;
}
