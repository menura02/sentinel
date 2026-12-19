/**
 * Data for the customer status page. Every function takes the customer id and
 * returns only that customer's sites, and only the fields the site's share
 * settings allow. URLs, DNS, integrations, channels, heartbeats, notes and
 * finding subjects (such as exposed file paths) are never returned.
 */
import { shareFromRow } from './customers.js';
import { getSiteDetail } from './detail.js';
import { buildReport, previousMonth } from './reports/monthly.js';
import { displayStatus } from './status.js';
import { windowOpenSql } from './maintenance.js';

const DAY = 24 * 60 * 60 * 1000;

const SHARE_COLUMNS = `sh.uptime AS share_uptime, sh.response AS share_response, sh.incidents AS share_incidents, sh.ssl AS share_ssl,
       sh.domain AS share_domain, sh.grade AS share_grade, sh.findings AS share_findings, sh.report AS share_report`;

/**
 * @param {D1Database} db
 * @param {number} customerId
 * @param {number} now
 */
export async function listCustomerSites(db, customerId, now) {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.name, s.active, s.maintenance, st.status AS health, st.ssl_not_after,
              ${SHARE_COLUMNS},
              (SELECT json_extract(i.metrics, '$.expires_at') FROM integrations i
                WHERE i.site_id = s.id AND i.type = 'domain_expiry' AND i.enabled = 1 LIMIT 1) AS domain_expires_at,
              (SELECT grade FROM scores sc WHERE sc.site_id = s.id ORDER BY sc.day DESC LIMIT 1) AS grade,
              (SELECT json_group_array(json_object('kind', f.kind, 'severity', f.severity)) FROM findings f
                WHERE f.site_id = s.id AND f.resolved_at IS NULL) AS findings,
              ${windowOpenSql('s', '?2')} AS window_open
         FROM site_customers c
         JOIN sites s ON s.id = c.site_id
         LEFT JOIN site_state st ON st.site_id = s.id
         LEFT JOIN site_share sh ON sh.site_id = s.id
        WHERE c.customer_id = ?1
        ORDER BY s.name COLLATE NOCASE, s.id`,
    )
    .bind(customerId, now)
    .all();
  if (results.length === 0) return [];

  const uptime = await uptimeBySite(db, results.map((r) => Number(r.id)), now);
  return results.map((r) => {
    const share = shareFromRow(r, 'share_');
    const u = uptime.get(Number(r.id));
    /** @type {Record<string, unknown>} */
    const site = {
      id: r.id,
      name: r.name,
      status: displayStatus({ active: r.active, maintenance: r.maintenance === 1 || r.window_open === 1 }, r.health),
      share: { uptime: share.uptime, response: share.response, incidents: share.incidents, report: share.report },
    };
    if (share.uptime) Object.assign(site, { uptime_24h: u?.d1 ?? null, uptime_7d: u?.d7 ?? null, uptime_30d: u?.d30 ?? null });
    if (share.ssl) site.ssl_days = r.ssl_not_after == null ? null : Math.floor((Number(r.ssl_not_after) - now) / DAY);
    if (share.domain) site.domain_days = r.domain_expires_at == null ? null : Math.floor((Number(r.domain_expires_at) - now) / DAY);
    if (share.grade) site.grade = r.grade ?? null;
    if (share.findings) site.findings = summarizeFindings(r.findings);
    return site;
  });
}

/**
 * Counts open findings by kind and severity, without their subjects.
 * @param {string | null} json
 */
export function summarizeFindings(json) {
  /** @type {{ kind: string, severity: string }[]} */
  let rows = [];
  try {
    rows = JSON.parse(json ?? '[]');
  } catch {
    rows = [];
  }
  /** @type {Map<string, { kind: string, severity: string, count: number }>} */
  const groups = new Map();
  for (const { kind, severity } of rows) {
    const key = `${kind}:${severity}`;
    const g = groups.get(key) ?? { kind, severity, count: 0 };
    g.count += 1;
    groups.set(key, g);
  }
  const order = ['critical', 'high', 'medium', 'low'];
  return [...groups.values()].sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || a.kind.localeCompare(b.kind));
}

/**
 * Uptime over the last 1, 7 and 30 days for each site, from the check rows.
 * @param {D1Database} db
 * @param {number[]} siteIds
 * @param {number} now
 */
async function uptimeBySite(db, siteIds, now) {
  const { results } = await db
    .prepare(
      `SELECT site_id,
              SUM(ts > ?1) AS c1, SUM(CASE WHEN ts > ?1 THEN 1 - ok ELSE 0 END) AS f1,
              SUM(ts > ?2) AS c7, SUM(CASE WHEN ts > ?2 THEN 1 - ok ELSE 0 END) AS f7,
              COUNT(*) AS c30, SUM(1 - ok) AS f30
         FROM checks
        WHERE ts > ?3 AND site_id IN (${siteIds.map((_, i) => `?${i + 4}`).join(', ')})
        GROUP BY site_id`,
    )
    .bind(now - DAY, now - 7 * DAY, now - 30 * DAY, ...siteIds)
    .all();
  const pct = (c, f) => (Number(c) ? Math.floor(((Number(c) - Number(f)) / Number(c)) * 10000) / 100 : null);
  return new Map(results.map((r) => [Number(r.site_id), { d1: pct(r.c1, r.f1), d7: pct(r.c7, r.f7), d30: pct(r.c30, r.f30) }]));
}

/**
 * The share settings of one of the customer's sites, or null when the site is
 * not theirs.
 * @param {D1Database} db
 * @param {number} customerId
 * @param {number} siteId
 */
async function customerSite(db, customerId, siteId) {
  const row = await db
    .prepare(
      `SELECT s.id, s.created_at, ${SHARE_COLUMNS}
         FROM site_customers c
         JOIN sites s ON s.id = c.site_id
         LEFT JOIN site_share sh ON sh.site_id = s.id
        WHERE c.customer_id = ?1 AND c.site_id = ?2`,
    )
    .bind(customerId, siteId)
    .first();
  return row ? { id: Number(row.id), created_at: Number(row.created_at), share: shareFromRow(row, 'share_') } : null;
}

/**
 * Detail of one of the customer's sites: the 30-day uptime bars, the response
 * chart and the incident list, each when shared.
 * @param {D1Database} db
 * @param {number} customerId
 * @param {number} siteId
 * @param {number} now
 * @param {number} tzOffsetMin
 */
export async function getCustomerSiteDetail(db, customerId, siteId, now, tzOffsetMin) {
  const site = await customerSite(db, customerId, siteId);
  if (!site) return null;
  const detail = await getSiteDetail(db, siteId, now, tzOffsetMin);
  /** @type {Record<string, unknown>} */
  const out = {};
  if (site.share.uptime) Object.assign(out, { uptime: detail.uptime, uptime_24h: detail.uptime_24h, uptime_30d: detail.uptime_30d });
  if (site.share.response) {
    out.response = detail.response;
    out.bucket_ms = detail.bucket_ms;
    out.since = detail.since;
    out.p95_ms = detail.p95_ms;
  }
  if (site.share.incidents) {
    out.incidents = detail.incidents
      .filter((i) => i.kind === 'down')
      .map(({ opened_at, closed_at, duration_ms }) => ({ opened_at, closed_at, duration_ms }));
  }
  return out;
}

/**
 * Last month's report of one of the customer's sites, when shared. The
 * security part is left out unless the grade is shared too, and the uptime
 * figures unless uptime is.
 * @param {D1Database} db
 * @param {number} customerId
 * @param {number} siteId
 * @param {number} now
 * @returns {Promise<object | 'not_found' | 'not_shared'>}
 */
export async function getCustomerReport(db, customerId, siteId, now) {
  const site = await customerSite(db, customerId, siteId);
  if (!site) return 'not_found';
  if (!site.share.report) return 'not_shared';
  const period = previousMonth(now);
  if (site.created_at >= period.end) return { month: period.month, uptime: null, incidents: 0, incident_list: [] };
  const report = await buildReport(db, site, period);
  const { security, ...rest } = report;
  if (!site.share.uptime) {
    delete rest.uptime;
    delete rest.downtime_ms;
  }
  return {
    ...rest,
    incident_list: report.incident_list.map(({ opened_at, duration_ms }) => ({ opened_at, duration_ms })),
    ...(site.share.grade ? { grade: security.grade } : {}),
  };
}
