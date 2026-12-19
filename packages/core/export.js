/**
 * CSV export for one site: hourly check statistics (the database does the
 * aggregation, so a month of one-minute checks stays a few hundred rows) and
 * the incident list. Times are UTC in ISO 8601.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
export const MAX_DAYS = 30;

/**
 * One CSV field: quoted when needed, and prefixed with ' when it would
 * otherwise start a spreadsheet formula.
 * @param {unknown} value
 */
export function csvField(value) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * @param {string[]} header
 * @param {unknown[][]} rows
 */
export function toCsv(header, rows) {
  return [header, ...rows].map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
}

const iso = (/** @type {number | null} */ ms) => (ms == null ? null : new Date(ms).toISOString());

/**
 * @param {D1Database} db
 * @param {number} siteId
 * @param {number} days
 * @param {number} now
 */
export async function uptimeCsv(db, siteId, days, now) {
  const since = Math.floor((now - days * DAY) / HOUR) * HOUR;
  const { results } = await db
    .prepare(
      `SELECT (ts / ${HOUR}) * ${HOUR} AS hour, COUNT(*) AS checks, SUM(ok = 0) AS failed,
              CAST(ROUND(AVG(response_ms)) AS INTEGER) AS avg_ms, MAX(response_ms) AS max_ms
         FROM checks WHERE site_id = ?1 AND ts >= ?2
        GROUP BY hour ORDER BY hour`,
    )
    .bind(siteId, since)
    .all();
  return toCsv(
    ['hour_utc', 'checks', 'failed', 'uptime_percent', 'avg_ms', 'max_ms'],
    results.map((r) => [
      iso(Number(r.hour)),
      r.checks,
      r.failed,
      Number(r.checks) ? Math.floor(((Number(r.checks) - Number(r.failed)) / Number(r.checks)) * 10000) / 100 : null,
      r.avg_ms,
      r.max_ms,
    ]),
  );
}

/**
 * @param {D1Database} db
 * @param {number} siteId
 * @param {number} days
 * @param {number} now
 */
export async function incidentsCsv(db, siteId, days, now) {
  const since = now - days * DAY;
  const { results } = await db
    .prepare(
      `SELECT kind, cause, opened_at, closed_at FROM incidents
        WHERE site_id = ?1 AND (closed_at IS NULL OR closed_at >= ?2)
        ORDER BY opened_at`,
    )
    .bind(siteId, since)
    .all();
  return toCsv(
    ['kind', 'cause', 'opened_utc', 'closed_utc', 'duration_min'],
    results.map((r) => [
      r.kind,
      r.cause,
      iso(Number(r.opened_at)),
      iso(r.closed_at == null ? null : Number(r.closed_at)),
      Math.round(((r.closed_at == null ? now : Number(r.closed_at)) - Number(r.opened_at)) / 60000),
    ]),
  );
}
