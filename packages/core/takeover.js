/**
 * Daily takeover check across the subdomains recorded by the certificate
 * watch: a few subdomains per tick, the ones checked longest ago first.
 */
import { check as takeoverCheck, REQUESTS } from './security/takeover.js';
import { resolvedAlert } from './alerts/security-incidents.js';
import { recordScans } from './findings.js';
import { measuredSql } from './db.js';

const DAY = 24 * 60 * 60 * 1000;
const MAX_PER_TICK = 5;

/**
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runTakeoverJob(env, now, budget) {
  const limit = Math.min(MAX_PER_TICK, Math.floor(budget / REQUESTS));
  if (limit < 1) return { requests: 0, alerts: [] };
  const db = env.DB;
  const { results } = await db
    .prepare(
      `SELECT c.site_id, c.value AS subdomain FROM cert_baseline c JOIN sites s ON s.id = c.site_id
        WHERE c.kind = 'subdomain' AND c.checked_at <= ?1 AND s.active = 1 AND s.private_dns = 0
        ORDER BY c.checked_at
        LIMIT ?2`,
    )
    .bind(now - DAY, limit)
    .all();

  if (results.length === 0) return { requests: 0, alerts: [] };

  const markChecked = db.prepare("UPDATE cert_baseline SET checked_at = ?3 WHERE site_id = ?1 AND kind = 'subdomain' AND value = ?2");
  const measured = db.prepare(`UPDATE site_state SET ${measuredSql('takeover', '?2')} WHERE site_id = ?1`);
  const marks = [];
  const scans = [];
  let requests = 0;
  /** @type {import('./alerts/outbox.js').Alert[]} */
  const alerts = [];
  for (const row of results) {
    const siteId = Number(row.site_id);
    const subdomain = String(row.subdomain);
    const { metrics, findings } = await takeoverCheck(subdomain, env);
    requests += metrics.requests;
    marks.push(markChecked.bind(siteId, subdomain, now));
    if (metrics.checked) marks.push(measured.bind(siteId, now));
    if (metrics.checked) scans.push({ siteId, subdomain, found: findings, clean: findings.length ? [] : [subdomain] });
  }

  const outcome = await recordScans(db, 'takeover', scans, now, marks);
  scans.forEach(({ siteId, subdomain, found }, i) => {
    alerts.push(...resolvedAlert(siteId, outcome[i].resolved.map((subject) => ({ kind: 'takeover', subject })), `takeover:${subdomain}:${now}`));
    if (outcome[i].opened.length) {
      const f = found[0];
      alerts.push({
        dedupKey: `takeover:${siteId}:${subdomain}:${now}`,
        type: /** @type {const} */ ('takeover'),
        siteId,
        payload: { subdomain, service: f.service, cname: f.cname },
      });
    }
  });
  return { requests, alerts };
}
