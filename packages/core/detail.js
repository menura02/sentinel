/**
 * Data for the site detail page: a 24-hour response chart, 30-day uptime bars,
 * p95 response time and an incident timeline. Everything is aggregated in D1
 * so the response stays small whatever the check interval.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Width of one point on the 24-hour chart. */
export const BUCKET_MS = 5 * 60 * 1000;
export const UPTIME_DAYS = 30;
const MAX_INCIDENTS = 50;

/**
 * @typedef {object} ResponsePoint
 * @property {number} ts           bucket start (epoch ms)
 * @property {number | null} avg_ms  mean response time of the bucket's checks that got an answer
 * @property {number} checks
 * @property {number} failed
 */

/**
 * @typedef {object} UptimeDay
 * @property {string} day         local date, YYYY-MM-DD
 * @property {number} checks
 * @property {number} failed
 * @property {number | null} uptime  percentage, null when there were no checks
 */

/**
 * @param {D1Database} db
 * @param {number} siteId
 * @param {number} now
 * @param {number} [tzOffsetMin]  the browser's Date#getTimezoneOffset(), so days follow local midnight
 */
export async function getSiteDetail(db, siteId, now, tzOffsetMin = 0) {
  const offset = clampOffset(tzOffsetMin) * 60 * 1000;
  const since24h = now - DAY;
  // Start of the local day 29 days ago, so the bars cover 30 whole local days.
  const todayStart = Math.floor((now - offset) / DAY) * DAY + offset;
  const since30d = todayStart - (UPTIME_DAYS - 1) * DAY;

  const [points, p95, days, incidents] = await db.batch([
    db
      .prepare(
        // Constants are inlined: D1 may bind JS numbers as REAL, which would turn
        // these divisions into floating-point ones.
        `SELECT (ts / ${BUCKET_MS}) * ${BUCKET_MS} AS bucket,
                CAST(ROUND(AVG(response_ms)) AS INTEGER) AS avg_ms,
                COUNT(*) AS checks,
                SUM(1 - ok) AS failed
           FROM checks
          WHERE site_id = ?1 AND ts > ?2
          GROUP BY bucket
          ORDER BY bucket`,
      )
      .bind(siteId, since24h),
    // Nearest-rank p95 over the last 24 hours of answered checks.
    db
      .prepare(
        `WITH r AS (
           SELECT response_ms, ROW_NUMBER() OVER (ORDER BY response_ms) AS n, COUNT(*) OVER () AS total
             FROM checks
            WHERE site_id = ?1 AND ts > ?2 AND response_ms IS NOT NULL
         )
         SELECT response_ms AS p95, total FROM r WHERE n = MAX(1, (total * 95 + 99) / 100)`,
      )
      .bind(siteId, since24h),
    db
      .prepare(
        `SELECT (ts - CAST(?3 AS INTEGER)) / ${DAY} AS d, COUNT(*) AS checks, SUM(1 - ok) AS failed
           FROM checks
          WHERE site_id = ?1 AND ts >= ?2
          GROUP BY 1`,
      )
      .bind(siteId, since30d, offset),
    db
      .prepare(
        `SELECT id, kind, cause, opened_at, closed_at,
                EXISTS (SELECT 1 FROM screenshots x WHERE x.incident_id = incidents.id AND x.image IS NOT NULL) AS has_screenshot
           FROM incidents
          WHERE site_id = ?1 AND (closed_at IS NULL OR closed_at >= ?2)
          ORDER BY opened_at DESC
          LIMIT ?3`,
      )
      .bind(siteId, since30d, MAX_INCIDENTS),
  ]);

  /** @type {Map<number, { checks: number, failed: number }>} */
  const byDay = new Map(days.results.map((r) => [Number(r.d), { checks: Number(r.checks), failed: Number(r.failed) }]));
  /** @type {UptimeDay[]} */
  const uptime = [];
  for (let i = 0; i < UPTIME_DAYS; i++) {
    const start = since30d + i * DAY;
    const key = Math.floor((start - offset) / DAY);
    const row = byDay.get(key) ?? { checks: 0, failed: 0 };
    uptime.push({
      day: new Date(start - offset).toISOString().slice(0, 10),
      checks: row.checks,
      failed: row.failed,
      uptime: row.checks ? round2(((row.checks - row.failed) / row.checks) * 100) : null,
    });
  }

  const total24 = points.results.reduce((a, p) => a + Number(p.checks), 0);
  const failed24 = points.results.reduce((a, p) => a + Number(p.failed), 0);
  const total30 = uptime.reduce((a, d) => a + d.checks, 0);
  const failed30 = uptime.reduce((a, d) => a + d.failed, 0);
  const p95Row = p95.results[0];

  return {
    response: /** @type {ResponsePoint[]} */ (
      points.results.map((p) => ({ ts: Number(p.bucket), avg_ms: p.avg_ms == null ? null : Number(p.avg_ms), checks: Number(p.checks), failed: Number(p.failed) }))
    ),
    bucket_ms: BUCKET_MS,
    since: since24h,
    p95_ms: p95Row ? Number(p95Row.p95) : null,
    uptime_24h: total24 ? round2(((total24 - failed24) / total24) * 100) : null,
    uptime_30d: total30 ? round2(((total30 - failed30) / total30) * 100) : null,
    uptime,
    incidents: incidents.results.map((r) => ({
      id: r.id,
      kind: r.kind,
      cause: r.cause ?? null,
      opened_at: r.opened_at,
      closed_at: r.closed_at ?? null,
      duration_ms: (r.closed_at ?? now) - r.opened_at,
      has_screenshot: Number(r.has_screenshot) === 1,
    })),
  };
}

/** @param {unknown} value */
export function clampOffset(value) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && Math.abs(n) <= 14 * 60 ? n : 0;
}

/** @param {number} n */
function round2(n) {
  return Math.floor(n * 100) / 100;
}
