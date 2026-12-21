/**
 * Daily CMS version job: one site per tick. The latest WordPress release is
 * fetched at most once a day and kept in settings, so checking many sites
 * costs one WordPress.org request a day.
 */
import { check as cmsCheck, fetchLatestWordPress, REQUESTS } from './security/cms.js';
import { resolvedAlert } from './alerts/security-incidents.js';
import { recordFindings } from './findings.js';
import { measuredSql } from './db.js';

const DAY = 24 * 60 * 60 * 1000;

/**
 * @param {D1Database} db
 * @param {number} now
 * @param {{ fetched: boolean }} usage
 */
async function latestWordPress(db, now, usage) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'wordpress_latest'").first();
  let cached = null;
  try {
    cached = row ? JSON.parse(String(row.value)) : null;
  } catch {}
  if (cached && typeof cached.version === 'string' && now - Number(cached.fetched_at) < DAY) return cached.version;
  usage.fetched = true;
  const version = await fetchLatestWordPress();
  if (version) {
    await db
      .prepare("INSERT INTO settings (key, value) VALUES ('wordpress_latest', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
      .bind(JSON.stringify({ version, fetched_at: now }))
      .run();
    return version;
  }
  return cached?.version ?? null;
}

/**
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runCmsJob(env, now, budget) {
  if (budget < REQUESTS) return { requests: 0, alerts: [] };
  const db = env.DB;
  const site = await db
    .prepare(
      `SELECT s.id, s.url, st.cms_version AS previous FROM sites s JOIN site_state st ON st.site_id = s.id
        WHERE s.active = 1 AND s.private_dns = 0 AND (st.cms_checked_at IS NULL OR st.cms_checked_at <= ?1)
        ORDER BY COALESCE(st.cms_checked_at, 0), s.id
        LIMIT 1`,
    )
    .bind(now - DAY)
    .first();
  if (!site) return { requests: 0, alerts: [] };

  const usage = { fetched: false };
  const { metrics, findings } = await cmsCheck(site, env, { latest: () => latestWordPress(db, now, usage) });
  const requests = metrics.requests + (usage.fetched ? 1 : 0);
  if (!metrics.checked) {
    await db.prepare('UPDATE site_state SET cms_checked_at = ?2 WHERE site_id = ?1').bind(site.id, now).run();
    return { requests, alerts: [] };
  }
  await db
    .prepare(`UPDATE site_state SET cms_checked_at = ?2, cms_name = ?3, cms_version = ?4, cms_latest = ?5, ${measuredSql('cms', '?2')} WHERE site_id = ?1`)
    .bind(site.id, now, metrics.cms, metrics.version, metrics.latest)
    .run();
  const { opened, resolved } = await recordFindings(db, site.id, 'outdated_cms', findings, findings.length ? [] : ['WordPress'], now);
  const alerts = opened.length
    ? [{
        dedupKey: `outdated_cms:${site.id}:${now}`,
        type: /** @type {const} */ ('outdated_cms'),
        siteId: site.id,
        payload: { cms: 'WordPress', version: metrics.version, latest: metrics.latest },
      }]
    : resolvedAlert(site.id, resolved.map((subject) => ({ kind: 'outdated_cms', subject })), `outdated_cms:${now}`);
  return { requests, alerts };
}
