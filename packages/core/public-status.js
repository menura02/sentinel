/**
 * The public status page. It is open to everyone, so it never queries the
 * tables behind the dashboard: the worker writes a small summary into
 * public_snapshot, and the page's API reads that one row and nothing else.
 *
 * The summary holds, for each site switched on for the page, its name, current
 * state, uptime per day and the start and end of its outages. It never holds
 * addresses, ids, causes of an outage or anything about security.
 */
import { windowOpenSql } from './maintenance.js';
import { displayStatus } from './status.js';
import { utcDay } from './uptime-daily.js';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
export const PUBLIC_DAYS = 90;
export const MAX_PUBLIC_SITES = 20;
const MAX_OUTAGES = 100;
/** The summary is written again after this long even when nothing changed. */
export const REFRESH_MS = 5 * MINUTE;
/** An older summary means the worker has stopped: the page must not claim that all is well. */
export const STALE_MS = 15 * MINUTE;

/** @typedef {{ name: string, status: string, uptime: number | null, days: (number | null)[], outages: { opened_at: number, closed_at: number | null }[] }} PublicSite */

/** @param {number} checks @param {number} failed */
const percent = (checks, failed) => (checks > 0 ? Math.floor(((checks - failed) / checks) * 10000) / 100 : null);

/**
 * Prepares and stores the summary.
 * @param {D1Database} db
 * @param {number} now
 */
export async function refreshSnapshot(db, now) {
  const start = Math.floor(now / DAY) * DAY - (PUBLIC_DAYS - 1) * DAY;
  const from = utcDay(start);
  const [sites, days, outages] = await db.batch([
    db
      .prepare(
        `SELECT s.id, COALESCE(p.label, s.name) AS name, s.active, s.maintenance, st.status AS health, ${windowOpenSql('s', '?1')} AS window_open
           FROM public_sites p JOIN sites s ON s.id = p.site_id LEFT JOIN site_state st ON st.site_id = s.id
          ORDER BY p.position, name COLLATE NOCASE, s.id LIMIT ${MAX_PUBLIC_SITES}`,
      )
      .bind(now),
    db.prepare('SELECT u.site_id, u.day, u.checks, u.failed FROM public_sites p JOIN uptime_daily u ON u.site_id = p.site_id WHERE u.day >= ?1').bind(from),
    db
      .prepare(
        `SELECT i.site_id, i.opened_at, i.closed_at FROM public_sites p JOIN incidents i ON i.site_id = p.site_id
          WHERE i.kind = 'down' AND (i.closed_at IS NULL OR i.closed_at >= ?1)
          ORDER BY i.opened_at DESC LIMIT ${MAX_OUTAGES}`,
      )
      .bind(start),
  ]);
  /** @type {Map<string, { checks: number, failed: number }>} */
  const byDay = new Map(days.results.map((r) => [`${r.site_id} ${r.day}`, { checks: Number(r.checks), failed: Number(r.failed) }]));
  const list = sites.results.map((s) => {
    let checks = 0;
    let failed = 0;
    const bars = Array.from({ length: PUBLIC_DAYS }, (_, i) => {
      const d = byDay.get(`${s.id} ${utcDay(start + i * DAY)}`);
      if (!d) return null;
      checks += d.checks;
      failed += d.failed;
      return percent(d.checks, d.failed);
    });
    return /** @type {PublicSite} */ ({
      name: String(s.name),
      status: displayStatus({ active: Number(s.active), maintenance: s.maintenance === 1 || s.window_open === 1 }, /** @type {any} */ (s.health)),
      uptime: percent(checks, failed),
      days: bars,
      outages: outages.results
        .filter((o) => o.site_id === s.id)
        .map((o) => ({ opened_at: Number(o.opened_at), closed_at: o.closed_at == null ? null : Number(o.closed_at) })),
    });
  });
  await db
    .prepare('INSERT INTO public_snapshot (id, data, updated_at) VALUES (1, ?1, ?2) ON CONFLICT (id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
    .bind(JSON.stringify({ from, sites: list }), now)
    .run();
}

/**
 * Job of every tick: writes the summary again when it is five minutes old, or
 * at once when a site on the page went down, came back, was changed or deleted.
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runPublicStatusJob(env, now) {
  const db = env.DB;
  const row = await db
    .prepare(
      `WITH snap AS (SELECT COALESCE(MAX(updated_at), 0) AS at, COALESCE(MAX(json_array_length(data, '$.sites')), 0) AS shown FROM public_snapshot),
            total AS (SELECT COUNT(*) AS n FROM public_sites)
       SELECT CASE
         WHEN total.n <> snap.shown THEN 1
         WHEN total.n = 0 THEN 0
         WHEN snap.at <= ?1 THEN 1
         ELSE EXISTS (SELECT 1 FROM public_sites p JOIN sites s ON s.id = p.site_id WHERE s.updated_at >= snap.at)
           OR EXISTS (SELECT 1 FROM public_sites p JOIN incidents i ON i.site_id = p.site_id WHERE i.opened_at >= snap.at OR i.closed_at >= snap.at)
       END AS due FROM snap, total`,
    )
    .bind(now - REFRESH_MS)
    .first();
  if (row?.due) await refreshSnapshot(db, now);
  return { requests: 0, alerts: [] };
}

/**
 * What the public API answers. Reads the prepared summary only.
 * @param {D1Database} db
 * @param {number} now
 * @returns {Promise<{ updated_at: number | null, stale: boolean, from: string | null, sites: PublicSite[] }>}
 */
export async function readPublicStatus(db, now) {
  const row = await db.prepare('SELECT data, updated_at FROM public_snapshot WHERE id = 1').first();
  if (!row) return { updated_at: null, stale: false, from: null, sites: [] };
  const { from, sites } = JSON.parse(String(row.data));
  return { updated_at: Number(row.updated_at), stale: sites.length > 0 && now - Number(row.updated_at) > STALE_MS, from, sites };
}

/**
 * @param {D1Database} db
 * @param {number} siteId
 * @returns {Promise<{ enabled: boolean, label: string | null, position: number } | null>}  null when the site does not exist
 */
export async function getPublicSite(db, siteId) {
  const row = await db.prepare('SELECT p.site_id, p.label, p.position FROM sites s LEFT JOIN public_sites p ON p.site_id = s.id WHERE s.id = ?1').bind(siteId).first();
  if (!row) return null;
  return { enabled: row.site_id != null, label: /** @type {any} */ (row.label ?? null), position: Number(row.position ?? 0) };
}

/**
 * @param {Record<string, unknown>} body
 * @returns {{ ok: true, value: { enabled: boolean, label: string | null, position: number } } | { ok: false, errors: Record<string, string> }}
 */
export function validatePublicInput(body) {
  /** @type {Record<string, string>} */
  const errors = {};
  if (typeof body.enabled !== 'boolean') errors.enabled = 'invalid';
  const label = body.label ?? '';
  if (typeof label !== 'string') errors.public_label = 'invalid';
  else if (label.trim().length > 100) errors.public_label = 'too_long';
  const position = body.position ?? 0;
  if (!Number.isInteger(position) || Number(position) < 0 || Number(position) > 999) errors.public_position = 'invalid';
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { enabled: Boolean(body.enabled), label: String(label).trim() || null, position: Number(position) } };
}

/**
 * Shows a site on the public page or takes it off. The summary is written
 * again right away, so a site taken off is gone at once.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {{ enabled: boolean, label: string | null, position: number }} input
 * @param {number} now
 * @returns {Promise<'ok' | 'not_found' | 'too_many'>}
 */
export async function setPublicSite(db, siteId, input, now) {
  const row = await db
    .prepare('SELECT (SELECT COUNT(*) FROM public_sites WHERE site_id <> ?1) AS others FROM sites WHERE id = ?1')
    .bind(siteId)
    .first();
  if (!row) return 'not_found';
  if (!input.enabled) await db.prepare('DELETE FROM public_sites WHERE site_id = ?1').bind(siteId).run();
  else if (Number(row.others) >= MAX_PUBLIC_SITES) return 'too_many';
  else {
    await db
      .prepare(
        `INSERT INTO public_sites (site_id, label, position) VALUES (?1, ?2, ?3)
         ON CONFLICT (site_id) DO UPDATE SET label = excluded.label, position = excluded.position`,
      )
      .bind(siteId, input.label, input.position)
      .run();
  }
  await refreshSnapshot(db, now);
  return 'ok';
}
