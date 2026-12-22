/**
 * Incident history for the dashboard: outages and keyword problems
 * (`incidents`) together with security problems (`security_incidents`), with
 * filters and the numbers behind the chart. Also a site's grade over time.
 */
import { clampOffset } from './detail.js';

const DAY = 24 * 60 * 60 * 1000;
export const SEVERITIES = /** @type {const} */ (['critical', 'high', 'medium', 'low']);
export const TYPES = /** @type {const} */ (['availability', 'security']);
/** Period → days in one bar and number of bars. */
export const PERIODS = /** @type {Record<number, { size: number, bars: number }>} */ ({
  30: { size: 1, bars: 30 },
  90: { size: 7, bars: 13 },
  365: { size: 7, bars: 52 },
});
export const MAX_ITEMS = 200;

/** @typedef {{ days: number, siteId: number | null, severity: string | null, type: string | null }} HistoryFilter */

/**
 * @param {URLSearchParams} params
 * @returns {HistoryFilter | null}  null when a value is not valid
 */
export function parseHistoryFilter(params) {
  const days = Number(params.get('days') ?? 30);
  const site = params.get('site') || null;
  const severity = params.get('severity') || null;
  const type = params.get('type') || null;
  if (!Object.hasOwn(PERIODS, days)) return null;
  if (site !== null && !/^[1-9]\d{0,9}$/.test(site)) return null;
  if (severity !== null && !SEVERITIES.includes(/** @type {any} */ (severity))) return null;
  if (type !== null && !TYPES.includes(/** @type {any} */ (type))) return null;
  return { days, siteId: site === null ? null : Number(site), severity, type };
}

/**
 * Incidents that were open at any time in the period, newest first, and how
 * many began in each bar of the chart. Everything follows the same filter.
 * @param {D1Database} db
 * @param {HistoryFilter} filter
 * @param {number} now
 * @param {number} [tzOffsetMin]  the browser's Date#getTimezoneOffset(), so bars follow local days
 */
export async function listIncidentHistory(db, filter, now, tzOffsetMin = 0) {
  const { size, bars } = PERIODS[filter.days];
  const offset = clampOffset(tzOffsetMin) * 60 * 1000;
  const since = Math.floor((now - offset) / DAY) * DAY + offset - (size * bars - 1) * DAY;
  const all = `WITH e AS (
      SELECT 'availability' AS type, id, site_id, kind, '' AS subject, cause, severity, opened_at, closed_at FROM incidents
      UNION ALL
      SELECT 'security', id, site_id, kind, subject, NULL, severity, opened_at, closed_at FROM security_incidents
    )`;
  const where = `(e.closed_at IS NULL OR e.closed_at >= ?1) AND (?2 IS NULL OR e.site_id = ?2) AND (?3 IS NULL OR e.severity = ?3) AND (?4 IS NULL OR e.type = ?4)`;
  const params = [since, filter.siteId, filter.severity, filter.type];
  const [items, counts, totals] = await db.batch([
    db
      .prepare(
        `${all} SELECT e.*, s.name AS site_name,
                e.type = 'availability' AND EXISTS (SELECT 1 FROM screenshots x WHERE x.incident_id = e.id AND x.image IS NOT NULL) AS has_screenshot
           FROM e JOIN sites s ON s.id = e.site_id WHERE ${where}
          ORDER BY e.opened_at DESC, e.type, e.id DESC LIMIT ${MAX_ITEMS + 1}`,
      )
      .bind(...params),
    db
      .prepare(
        `${all} SELECT CAST((e.opened_at - ?1) / ${size * DAY} AS INTEGER) AS bar, e.severity, COUNT(*) AS n
           FROM e WHERE ${where} AND e.opened_at >= ?1 GROUP BY 1, 2`,
      )
      .bind(...params),
    db
      .prepare(
        `${all} SELECT SUM(e.closed_at IS NULL) AS open, SUM(e.opened_at >= ?1) AS opened,
                SUM(e.closed_at IS NOT NULL) AS closed, AVG(e.closed_at - e.opened_at) AS avg_ms
           FROM e WHERE ${where}`,
      )
      .bind(...params),
  ]);
  const chart = Array.from({ length: bars }, (_, i) => ({ start: since + i * size * DAY, critical: 0, high: 0, medium: 0, low: 0 }));
  for (const r of counts.results) {
    const bar = chart[Number(r.bar)];
    if (bar) bar[/** @type {'critical'} */ (r.severity)] = Number(r.n);
  }
  const total = totals.results[0] ?? {};
  return {
    since,
    bar_days: size,
    chart,
    summary: {
      open: Number(total.open ?? 0),
      opened: Number(total.opened ?? 0),
      closed: Number(total.closed ?? 0),
      avg_ms: total.avg_ms == null ? null : Math.round(Number(total.avg_ms)),
    },
    more: items.results.length > MAX_ITEMS,
    items: items.results.slice(0, MAX_ITEMS).map((r) => ({
      type: r.type,
      id: r.id,
      site_id: r.site_id,
      site_name: r.site_name,
      kind: r.kind,
      subject: r.subject,
      cause: r.cause ?? null,
      severity: r.severity,
      opened_at: r.opened_at,
      closed_at: r.closed_at ?? null,
      duration_ms: Number(r.closed_at ?? now) - Number(r.opened_at),
      has_screenshot: Number(r.has_screenshot) === 1,
    })),
  };
}

export const GRADE_DAYS = 90;

/**
 * The site's daily grades of the last 90 days, oldest first.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {number} now
 */
export async function listGrades(db, siteId, now) {
  const from = new Date(now - (GRADE_DAYS - 1) * DAY).toISOString().slice(0, 10);
  const { results } = await db
    .prepare('SELECT day, grade, points, rules_version FROM scores WHERE site_id = ?1 AND day >= ?2 ORDER BY day')
    .bind(siteId, from)
    .all();
  return { from, days: GRADE_DAYS, grades: results };
}
