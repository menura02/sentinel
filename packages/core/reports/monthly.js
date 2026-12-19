/**
 * Monthly client report: on the first days of each month, one report per active
 * site covering the previous calendar month (UTC), sent by email.
 *
 * Uptime comes from down incidents, which are kept for good; response times
 * come from the checks still kept (30 days), so the first day of a 31-day month
 * may be missing from them. The security part is the site's current state.
 *
 * Reports go through the outbox like alerts, which routes them to the site's
 * own email channels, or to the default email channels when it has none.
 */

const DAY = 24 * 60 * 60 * 1000;
const MAX_INCIDENTS = 10;

/**
 * The previous calendar month (UTC) of a moment.
 * @param {number} now
 * @returns {{ month: string, start: number, end: number }}
 */
export function previousMonth(now) {
  const d = new Date(now);
  const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  const s = new Date(end - DAY);
  const start = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), 1);
  return { month: s.toISOString().slice(0, 7), start, end };
}

/**
 * Down time inside [start, end) from incidents, merging overlaps.
 * @param {{ opened_at: number, closed_at: number | null }[]} incidents
 * @param {number} start
 * @param {number} end
 */
export function downtimeWithin(incidents, start, end) {
  const spans = incidents
    .map((i) => [Math.max(start, i.opened_at), Math.min(end, i.closed_at ?? end)])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  let total = 0;
  let cur = null;
  for (const [a, b] of spans) {
    if (cur && a <= cur[1]) cur[1] = Math.max(cur[1], b);
    else {
      if (cur) total += cur[1] - cur[0];
      cur = [a, b];
    }
  }
  if (cur) total += cur[1] - cur[0];
  return total;
}

/**
 * Builds the report data for one site and month.
 * @param {D1Database} db
 * @param {{ id: number, created_at: number }} site
 * @param {{ month: string, start: number, end: number }} period
 */
export async function buildReport(db, site, period) {
  const { start, end } = period;
  const [incidents, stats, p95, state, pending, score] = await db.batch([
    db
      .prepare(
        `SELECT kind, cause, opened_at, closed_at FROM incidents
          WHERE site_id = ?1 AND opened_at < ?3 AND (closed_at IS NULL OR closed_at > ?2)
          ORDER BY opened_at`,
      )
      .bind(site.id, start, end),
    db
      .prepare(
        `SELECT COUNT(*) AS checks, CAST(ROUND(AVG(response_ms)) AS INTEGER) AS avg_ms
           FROM checks WHERE site_id = ?1 AND ts >= ?2 AND ts < ?3`,
      )
      .bind(site.id, start, end),
    db
      .prepare(
        `WITH r AS (
           SELECT response_ms, ROW_NUMBER() OVER (ORDER BY response_ms) AS n, COUNT(*) OVER () AS total
             FROM checks WHERE site_id = ?1 AND ts >= ?2 AND ts < ?3 AND response_ms IS NOT NULL
         )
         SELECT response_ms AS p95 FROM r WHERE n = MAX(1, (total * 95 + 99) / 100)`,
      )
      .bind(site.id, start, end),
    db
      .prepare(
        `SELECT headers, cookies, version_leaks, https_redirect_ok, ssl_not_after, broken_links
           FROM site_state WHERE site_id = ?1`,
      )
      .bind(site.id),
    db.prepare("SELECT COUNT(*) AS n FROM script_baseline WHERE site_id = ?1 AND status = 'pending'").bind(site.id),
    db.prepare('SELECT grade, points FROM scores WHERE site_id = ?1 AND day < ?2 ORDER BY day DESC LIMIT 1').bind(site.id, new Date(end).toISOString().slice(0, 10)),
  ]);

  const rows = /** @type {{ kind: string, cause: string | null, opened_at: number, closed_at: number | null }[]} */ (incidents.results);
  const down = rows.filter((r) => r.kind === 'down');
  const watched = end - Math.max(start, site.created_at);
  const downtime = downtimeWithin(down, start, end);
  const st = state.results[0] ?? {};
  const parse = (json) => {
    try {
      return json ? JSON.parse(json) : null;
    } catch {
      return null;
    }
  };
  const headers = parse(st.headers);
  const cookies = parse(st.cookies);
  const leaks = parse(st.version_leaks);
  const broken = parse(st.broken_links);

  return {
    month: period.month,
    uptime: watched > 0 ? Math.floor((1 - downtime / watched) * 10000) / 100 : null,
    downtime_ms: downtime,
    incidents: rows.length,
    down_incidents: down.length,
    incident_list: down.slice(0, MAX_INCIDENTS).map((r) => ({
      opened_at: r.opened_at,
      duration_ms: Math.min(end, r.closed_at ?? end) - Math.max(start, r.opened_at),
      cause: r.cause,
    })),
    checks: Number(stats.results[0]?.checks ?? 0),
    avg_ms: stats.results[0]?.avg_ms ?? null,
    p95_ms: p95.results[0]?.p95 ?? null,
    security: {
      grade: score.results[0] ? { grade: String(score.results[0].grade), points: Number(score.results[0].points) } : null,
      headers: Array.isArray(headers) ? headers.length : null,
      https_redirect: st.https_redirect_ok == null ? null : st.https_redirect_ok === 1,
      ssl_days: st.ssl_not_after == null ? null : Math.floor((st.ssl_not_after - end) / DAY),
      weak_cookies: Array.isArray(cookies) ? cookies.filter((c) => !c.secure || !c.httponly || !c.samesite).length : null,
      version_leaks: Array.isArray(leaks) ? leaks.length : null,
      broken_links: Array.isArray(broken) ? broken.length : null,
      scripts_pending: Number(pending.results[0]?.n ?? 0),
    },
  };
}

/**
 * Queues the previous month's report for up to `limit` sites that have none yet.
 * Sites added after the month ended, and paused sites, get no report.
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} [_budget]  unused: building a report makes no outbound request
 * @param {number} [limit]    reports to queue in one tick
 * @returns {Promise<{ requests: number, alerts: import('../alerts/outbox.js').Alert[] }>}
 */
export async function runMonthlyReportJob(env, now, _budget = 0, limit = 2) {
  const db = env.DB;
  const period = previousMonth(now);
  const { results: sites } = await db
    .prepare(
      `SELECT s.id, s.created_at FROM sites s
        WHERE s.active = 1 AND s.created_at < ?1
          AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.site_id = s.id AND r.month = ?2)
        ORDER BY s.id LIMIT ?3`,
    )
    .bind(period.end, period.month, limit)
    .all();
  const alerts = [];
  for (const site of sites) {
    const report = await buildReport(db, /** @type {any} */ (site), period);
    // The row is claimed first, so a second tick racing this one cannot queue the report again.
    const claimed = await db
      .prepare('INSERT INTO reports (site_id, month, queued_at) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING RETURNING site_id')
      .bind(site.id, period.month, now)
      .first();
    if (!claimed) continue;
    alerts.push({
      dedupKey: `monthly_report:${site.id}:${period.month}`,
      type: /** @type {const} */ ('monthly_report'),
      siteId: Number(site.id),
      payload: report,
    });
  }
  return { requests: 0, alerts };
}
