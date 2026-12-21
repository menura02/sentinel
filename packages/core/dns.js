/**
 * DNS baseline: compares each daily lookup with the site's approved records.
 *
 * The first scan approves everything it sees. After that, a new NS or MX value
 * is pending and alerts at once. A and AAAA records of large hosts rotate
 * within a pool, so a new address is approved on its own while at least one
 * current address of that type is already approved; only a complete change
 * of addresses waits for approval and alerts. A pending record that is gone
 * again is reported as resolved.
 *
 * The same lookup guards against a name that points into a private network:
 * while it does, the site is not requested (sites.private_dns).
 */
import { closeIncident, openIncident, resolvedAlert, reviewAndClose } from './alerts/security-incidents.js';
import { isPublicAddress } from './net/address.js';
import { check as dnsCheck, REQUESTS } from './security/dns.js';

const DAY = 24 * 60 * 60 * 1000;
const RETRY_MS = 6 * 60 * 60 * 1000;

/**
 * Decides which current records are new and how they are stored.
 * @param {Record<string, string[]>} records  current lookup
 * @param {{ type: string, value: string, status: string }[]} baseline
 * @returns {{ approve: { type: string, value: string }[], pending: { type: string, value: string }[], seen: { type: string, value: string }[] }}
 */
export function compareRecords(records, baseline) {
  const firstScan = baseline.length === 0;
  const known = new Map(baseline.map((b) => [`${b.type} ${b.value}`, b.status]));
  const approve = [];
  const pending = [];
  const seen = [];
  for (const [type, values] of Object.entries(records)) {
    const overlapsApproved = values.some((v) => known.get(`${type} ${v}`) === 'approved');
    for (const value of values) {
      const status = known.get(`${type} ${value}`);
      if (status) seen.push({ type, value });
      else if (firstScan || ((type === 'A' || type === 'AAAA') && overlapsApproved)) approve.push({ type, value });
      else pending.push({ type, value });
    }
  }
  return { approve, pending, seen };
}

/**
 * Daily job: one site per tick.
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runDnsJob(env, now, budget) {
  if (budget < REQUESTS) return { requests: 0, alerts: [] };
  const db = env.DB;
  const site = await db
    .prepare(
      `SELECT s.id, s.url FROM sites s JOIN site_state st ON st.site_id = s.id
        WHERE s.active = 1
          AND (st.dns_checked_at IS NULL
               OR (st.dns_error IS NULL AND st.dns_checked_at <= ?1)
               OR (st.dns_error IS NOT NULL AND st.dns_checked_at <= ?2))
        ORDER BY COALESCE(st.dns_checked_at, 0), s.id
        LIMIT 1`,
    )
    .bind(now - DAY, now - RETRY_MS)
    .first();
  if (!site) return { requests: 0, alerts: [] };

  const { metrics } = await dnsCheck(site, env);
  const markChecked = db.prepare('UPDATE site_state SET dns_checked_at = ?2, dns_error = ?3 WHERE site_id = ?1').bind(site.id, now, metrics.error);
  if (!metrics.records) {
    await markChecked.run();
    return { requests: metrics.requests, alerts: [] };
  }

  const { results: baseline } = await db.prepare('SELECT type, value, status FROM dns_baseline WHERE site_id = ?1').bind(site.id).all();
  const { approve, pending, seen } = compareRecords(metrics.records, /** @type {any} */ (baseline));
  const insert = db.prepare(
    `INSERT INTO dns_baseline (site_id, type, value, status, first_seen, last_seen, approved_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6) ON CONFLICT DO NOTHING`,
  );
  const touch = db.prepare('UPDATE dns_baseline SET last_seen = ?4 WHERE site_id = ?1 AND type = ?2 AND value = ?3');
  const current = new Set(Object.entries(metrics.records).flatMap(([type, values]) => values.map((v) => `${type} ${v}`)));
  const gone = baseline.filter((b) => b.status === 'pending' && !current.has(`${b.type} ${b.value}`)).map((b) => ({ type: String(b.type), value: String(b.value) }));
  const forget = db.prepare("DELETE FROM dns_baseline WHERE site_id = ?1 AND type = ?2 AND value = ?3 AND status = 'pending'");
  const internal = [...(metrics.records.A ?? []), ...(metrics.records.AAAA ?? [])].filter((ip) => !isPublicAddress(ip));
  const siteId = Number(site.id);
  const [guard] = await db.batch([
    internal.length ? openIncident(db, siteId, 'private_address', '', now) : closeIncident(db, siteId, 'private_address', '', now),
    db.prepare('UPDATE sites SET private_dns = ?2 WHERE id = ?1 AND private_dns <> ?2').bind(siteId, internal.length ? 1 : 0),
    ...pending.map((r) => openIncident(db, siteId, 'dns_record', `${r.type} ${r.value}`, now)),
    ...gone.flatMap((r) => [forget.bind(siteId, r.type, r.value), closeIncident(db, siteId, 'dns_record', `${r.type} ${r.value}`, now)]),
    ...approve.map((r) => insert.bind(site.id, r.type, r.value, 'approved', now, now)),
    ...pending.map((r) => insert.bind(site.id, r.type, r.value, 'pending', now, null)),
    ...seen.map((r) => touch.bind(site.id, r.type, r.value, now)),
    markChecked,
  ]);

  /** @type {import('./alerts/outbox.js').Alert[]} */
  const alerts = pending.length
    ? [{
        dedupKey: `dns_changed:${site.id}:${now}`,
        type: /** @type {const} */ ('dns_changed'),
        siteId,
        payload: /** @type {any} */ ({ host: metrics.host, changes: pending.slice(0, 10).map((r) => `${r.type} ${r.value}`) }),
      }]
    : [];
  const resolved = gone.map((r) => ({ kind: 'dns_record', subject: `${r.type} ${r.value}` }));
  if (guard.results.length && internal.length) {
    alerts.push({ dedupKey: `private_address:${siteId}:${now}`, type: 'private_address', siteId, payload: /** @type {any} */ ({ host: metrics.host, addresses: internal.slice(0, 5) }) });
  } else if (guard.results.length) resolved.push({ kind: 'private_address', subject: '' });
  alerts.push(...resolvedAlert(siteId, resolved, `dns:${now}`));
  return { requests: metrics.requests, alerts };
}

/**
 * @param {D1Database} db
 * @param {number} siteId
 */
export async function listDnsRecords(db, siteId) {
  const { results } = await db
    .prepare('SELECT type, value, status, first_seen, last_seen, approved_at FROM dns_baseline WHERE site_id = ?1 ORDER BY status DESC, type, value')
    .bind(siteId)
    .all();
  return results;
}

/**
 * Approves a pending record, or removes a record (e.g. an old address that is
 * no longer used; if it comes back it is reported as new).
 * @param {D1Database} db
 * @param {number} siteId
 * @param {string} type
 * @param {string} value
 * @param {'approve' | 'remove'} action
 * @param {number} now
 */
export async function reviewDnsRecord(db, siteId, type, value, action, now) {
  const statement =
    action === 'approve'
      ? db.prepare("UPDATE dns_baseline SET status = 'approved', approved_at = ?4 WHERE site_id = ?1 AND type = ?2 AND value = ?3").bind(siteId, type, value, now)
      : db.prepare('DELETE FROM dns_baseline WHERE site_id = ?1 AND type = ?2 AND value = ?3').bind(siteId, type, value);
  return reviewAndClose(db, statement, closeIncident(db, siteId, 'dns_record', `${type} ${value}`, now));
}
