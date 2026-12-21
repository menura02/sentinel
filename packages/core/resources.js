/**
 * Change tracking: compares what a site's homepage loads with what is known,
 * once a day, and asks for approval of new scripts and unknown hosts.
 *
 * The first scan is approved. After that a new script always waits for review,
 * and any other new item (iframe, stylesheet, form target, embed) does when
 * its host is unknown. Scripts and iframes from a host that is not approved
 * are the business of the script domain check: their domain is reported there
 * (see scripts.js), so one problem gives one message.
 *
 * Inline scripts can differ on every load. Each is learned for LEARN_SCANS
 * daily scans; one that changes MAX_CHANGES times before that is ignored.
 */
import { closeIncident, openIncident, resolvedAlert } from './alerts/security-incidents.js';
import { check as resourcesCheck, REQUESTS } from './checks/resources.js';
import { registeredDomain } from './security/ct.js';

const DAY = 24 * 60 * 60 * 1000;
export const LEARN_SCANS = 7;
export const MAX_CHANGES = 3;
/** A pending item is resolved when two daily scans in a row did not find it. */
const GONE_MS = 1.5 * DAY;
/** Known items not seen for this long are forgotten. */
const FORGET_MS = 365 * DAY;
const MAX_IN_ALERT = 8;

/**
 * @typedef {object} Row
 * @property {import('./checks/resources.js').ResourceKind} kind
 * @property {string} key
 * @property {string | null} host
 * @property {string} sample
 * @property {number | null} position
 * @property {'learning' | 'approved' | 'pending' | 'ignored'} status
 * @property {string | null} approved_hash
 * @property {string | null} current_hash
 * @property {number} same_scans
 * @property {number} changes
 * @property {number} first_seen
 * @property {number} last_seen
 * @property {number | null} approved_at
 */

/**
 * A known inline script after a scan.
 * @param {Row} row
 * @param {string | null} hash
 * @returns {{ row: Row, event: 'changed' | 'restored' | null }}
 */
export function nextInline(row, hash) {
  const same = row.current_hash === hash;
  const next = { ...row, current_hash: hash, same_scans: same ? row.same_scans + 1 : 1, changes: row.changes + (same ? 0 : 1) };
  switch (row.status) {
    case 'learning':
      next.approved_hash = hash;
      if (next.changes >= MAX_CHANGES) next.status = 'ignored';
      else if (next.same_scans >= LEARN_SCANS) next.status = 'approved';
      return { row: next, event: null };
    case 'approved':
      if (hash === row.approved_hash) return { row: next, event: null };
      return { row: { ...next, status: 'pending' }, event: 'changed' };
    case 'pending':
      // approved_hash is empty for a script that was never approved.
      if (hash === row.approved_hash) return { row: { ...next, status: 'approved' }, event: 'restored' };
      return { row: next, event: null };
    default:
      return { row: next, event: null };
  }
}

/** How an item is named in alerts and incidents. @param {Row} row */
function subjectOf(row) {
  return `${row.kind} ${row.kind === 'inline_script' ? `#${row.key.slice(0, 8)}` : row.key}`;
}

/**
 * Daily job: one site per tick.
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runResourcesJob(env, now, budget) {
  if (budget < REQUESTS) return { requests: 0, alerts: [] };
  const db = env.DB;
  // The script domain check runs first: it holds the approved domains.
  const site = await db
    .prepare(
      `SELECT s.id, s.url, st.resources_scanned_at AS scanned_at FROM sites s JOIN site_state st ON st.site_id = s.id
        WHERE s.active = 1 AND s.private_dns = 0 AND st.scripts_scanned_at IS NOT NULL
          AND (st.resources_checked_at IS NULL OR st.resources_checked_at <= ?1)
        ORDER BY COALESCE(st.resources_checked_at, 0), s.id
        LIMIT 1`,
    )
    .bind(now - DAY)
    .first();
  if (!site) return { requests: 0, alerts: [] };
  const siteId = Number(site.id);

  const { metrics } = await resourcesCheck(/** @type {{ url: string }} */ (site), env);
  // A page that could not be read says nothing about what changed.
  if (metrics.resources === null) {
    await db.prepare('UPDATE site_state SET resources_checked_at = ?2 WHERE site_id = ?1').bind(siteId, now).run();
    return { requests: metrics.requests, alerts: [] };
  }

  // Read after the request, so that an approval given meanwhile counts.
  const [stored, domains] = await db.batch([
    db.prepare('SELECT * FROM page_resources WHERE site_id = ?1').bind(siteId),
    db.prepare('SELECT domain, status FROM script_baseline WHERE site_id = ?1').bind(siteId),
  ]);
  const plan = compare({
    siteUrl: String(site.url),
    first: site.scanned_at == null,
    resources: metrics.resources,
    known: /** @type {any} */ (stored.results),
    domains: new Map(domains.results.map((d) => [String(d.domain), String(d.status)])),
    now,
  });

  const drop = db.prepare('DELETE FROM page_resources WHERE site_id = ?1 AND kind = ?2 AND key = ?3');
  const closing = [...plan.gone, ...plan.restored];
  const results = await db.batch([
    ...closing.map((r) => closeIncident(db, siteId, 'page_resource', subjectOf(r), now)),
    db.prepare('UPDATE site_state SET resources_checked_at = ?2, resources_scanned_at = ?2 WHERE site_id = ?1').bind(siteId, now),
    saveRows(db, siteId, plan.rows),
    ...plan.gone.filter((r) => r.approved_at === null).map((r) => drop.bind(siteId, r.kind, r.key)),
    db.prepare('DELETE FROM page_resources WHERE site_id = ?1 AND last_seen < ?2').bind(siteId, now - FORGET_MS),
    ...plan.review.map(({ row, severity }) => openIncident(db, siteId, 'page_resource', subjectOf(row), now, severity)),
    ...plan.newDomains.flatMap((domain) => [
      db
        .prepare("INSERT INTO script_baseline (site_id, domain, status, first_seen, last_seen) VALUES (?1, ?2, 'pending', ?3, ?3) ON CONFLICT DO NOTHING")
        .bind(siteId, domain, now),
      openIncident(db, siteId, 'script_domain', domain, now),
    ]),
  ]);

  /** @type {import('./alerts/outbox.js').Alert[]} */
  const alerts = plan.newDomains.map((domain) => ({ dedupKey: `new_script:${siteId}:${domain}:${now}`, type: 'new_script', siteId, payload: /** @type {any} */ ({ domain }) }));
  if (plan.review.length) {
    const items = plan.review.slice(0, MAX_IN_ALERT).map(({ row, changed, newHost }) => ({
      kind: row.kind,
      label: row.kind === 'inline_script' ? `#${row.key.slice(0, 8)}` : shorten(row.sample),
      position: row.position,
      hosts: row.kind === 'inline_script' ? shorten(row.sample) : '',
      changed,
      new_host: newHost,
    }));
    alerts.push({ dedupKey: `page_changed:${siteId}:${now}`, type: 'page_changed', siteId, payload: /** @type {any} */ ({ items, more: plan.review.length - items.length }) });
  }
  // Only what had an incident of its own was reported, so only its end is news.
  const ended = closing.filter((_, i) => results[i].results.length > 0).map((r) => ({ kind: 'page_resource', subject: subjectOf(r) }));
  return { requests: metrics.requests, alerts: [...alerts, ...resolvedAlert(siteId, ended, `page_resource:${now}`)] };
}

/** @param {string} text */
function shorten(text) {
  return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}

/**
 * Decides what a scan means, without touching the database.
 * @param {{ siteUrl: string, first: boolean, resources: import('./checks/resources.js').Resource[], known: Row[], domains: Map<string, string>, now: number }} input
 * @returns {{ rows: Row[], review: { row: Row, severity: 'critical' | 'high', changed: boolean, newHost: boolean }[], gone: Row[], restored: Row[], newDomains: string[] }}
 */
export function compare({ siteUrl, first, resources, known, domains, now }) {
  const rows = [];
  const review = [];
  const restored = [];
  const newDomains = new Set();
  const byKey = new Map(known.map((r) => [`${r.kind} ${r.key}`, r]));
  const own = registeredDomain(siteUrl);
  const siteHost = new URL(siteUrl).host.toLowerCase();
  const hosts = new Set(known.filter((r) => r.host && r.status === 'approved').map((r) => r.host));
  const nameOf = (host) => host.replace(/:\d+$/, '');
  const hostKnown = (host) => host === siteHost || (own !== null && (nameOf(host) === own || nameOf(host).endsWith(`.${own}`))) || hosts.has(host) || domains.get(nameOf(host)) === 'approved';

  for (const r of resources) {
    const row = byKey.get(`${r.kind} ${r.key}`);
    if (row) {
      const seen = { ...row, sample: r.sample, position: r.position, last_seen: now };
      if (r.kind !== 'inline_script') {
        rows.push(seen);
        continue;
      }
      const { row: next, event } = nextInline(seen, r.hash);
      rows.push(next);
      if (event === 'changed') review.push({ row: next, severity: /** @type {const} */ ('high'), changed: true, newHost: false });
      if (event === 'restored') restored.push(next);
      continue;
    }
    const inline = r.kind === 'inline_script';
    /** @type {Row} */
    const fresh = {
      kind: r.kind, key: r.key, host: r.host, sample: r.sample, position: r.position,
      status: 'approved', approved_hash: null, current_hash: r.hash, same_scans: 1, changes: 0, first_seen: now, last_seen: now, approved_at: null,
    };
    const host = r.host ?? '';
    const domain = nameOf(host);
    if ((r.kind === 'script' || r.kind === 'iframe') && domains.get(domain) !== 'approved') {
      if (!domains.has(domain)) newDomains.add(domain);
      fresh.status = 'pending';
    } else if (!first && (inline || r.kind === 'script' || !hostKnown(host))) {
      fresh.status = 'pending';
      const newHost = !inline && !hostKnown(host);
      review.push({ row: fresh, severity: newHost ? /** @type {const} */ ('critical') : /** @type {const} */ ('high'), changed: false, newHost });
    } else {
      fresh.approved_at = now;
      if (inline) Object.assign(fresh, { status: 'learning', approved_hash: r.hash });
    }
    rows.push(fresh);
  }

  const present = new Set(resources.map((r) => `${r.kind} ${r.key}`));
  const gone = known.filter((r) => r.status === 'pending' && !present.has(`${r.kind} ${r.key}`) && r.last_seen < now - GONE_MS);
  // A script that was approved before it changed stays known, so it does not alert when it returns as it was.
  for (const r of gone) if (r.approved_at !== null) rows.push({ ...r, status: 'approved', current_hash: r.approved_hash });
  return { rows, review, gone, restored, newDomains: [...newDomains] };
}

/**
 * One statement for all rows of a scan.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {Row[]} rows
 */
function saveRows(db, siteId, rows) {
  const columns = ['kind', 'key', 'host', 'sample', 'position', 'status', 'approved_hash', 'current_hash', 'same_scans', 'changes', 'first_seen', 'last_seen', 'approved_at'];
  const updated = ['sample', 'position', 'status', 'approved_hash', 'current_hash', 'same_scans', 'changes', 'last_seen', 'approved_at'];
  return db
    .prepare(
      `INSERT INTO page_resources (site_id, ${columns.join(', ')})
       SELECT ?1, ${columns.map((c) => `json_extract(value, '$.${c}')`).join(', ')} FROM json_each(?2) WHERE true
       ON CONFLICT (site_id, kind, key) DO UPDATE SET ${updated.map((c) => `${c} = excluded.${c}`).join(', ')}`,
    )
    .bind(siteId, JSON.stringify(rows));
}

/**
 * A site's resources for the dashboard, the ones to review first.
 * @param {D1Database} db
 * @param {number} siteId
 */
export async function listResources(db, siteId) {
  const { results } = await db
    .prepare(
      `SELECT kind, key, host, sample, position, status, first_seen, last_seen, approved_at,
              (kind = 'inline_script' AND status = 'pending' AND approved_hash IS NOT NULL) AS changed
         FROM page_resources WHERE site_id = ?1
        ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, kind, key`,
    )
    .bind(siteId)
    .all();
  return results.map((r) => ({ ...r, changed: r.changed === 1 }));
}

/**
 * approve: accepts a new or changed item. ignore: stops comparing an inline
 * script. watch: starts learning an ignored one again.
 */
export const RESOURCE_ACTIONS = /** @type {const} */ (['approve', 'ignore', 'watch']);
/** Most items reviewed in one request. */
export const MAX_REVIEW = 300;

/**
 * @param {D1Database} db
 * @param {number} siteId
 * @param {{ kind: string, key: string }[]} items
 * @param {typeof RESOURCE_ACTIONS[number]} action
 * @param {number} now
 * @returns {Promise<number>}  how many items the action applied to
 */
export async function reviewResources(db, siteId, items, action, now) {
  // An approved inline script is learned first: only then is it clear whether it changes on every load.
  const learn = "status = CASE kind WHEN 'inline_script' THEN 'learning' ELSE 'approved' END, approved_hash = current_hash, same_scans = 1, changes = 0, approved_at = ?3";
  const change = {
    approve: `${learn} WHERE status = 'pending'`,
    ignore: "status = 'ignored', approved_at = ?3 WHERE status <> 'ignored' AND kind = 'inline_script'",
    watch: `${learn} WHERE status = 'ignored'`,
  }[action];
  const listed = "(kind, key) IN (SELECT json_extract(value, '$.kind'), json_extract(value, '$.key') FROM json_each(?2))";
  const [result] = await db.batch([
    db.prepare(`UPDATE page_resources SET ${change} AND site_id = ?1 AND ${listed}`).bind(siteId, JSON.stringify(items), now),
    ...(action === 'watch' ? [] : [closeReviewed(db, siteId, now)]),
  ]);
  return result.meta.changes;
}

/**
 * Closes the incidents of items that no longer wait for review.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {number} now
 */
export function closeReviewed(db, siteId, now) {
  return db
    .prepare(
      `UPDATE security_incidents SET closed_at = MAX(?2, opened_at), clear_since = NULL
        WHERE site_id = ?1 AND kind = 'page_resource' AND closed_at IS NULL
          AND subject NOT IN (SELECT kind || ' ' || CASE kind WHEN 'inline_script' THEN '#' || substr(key, 1, 8) ELSE key END
                                FROM page_resources WHERE site_id = ?1 AND status = 'pending')`,
    )
    .bind(siteId, now);
}

/**
 * Statements that carry the review of a script domain over to what the page
 * loads from it.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {string} domain
 * @param {'approve' | 'remove'} action
 * @param {number} now
 */
export function followDomainReview(db, siteId, domain, action, now) {
  const where = "WHERE site_id = ?1 AND status = 'pending' AND kind IN ('script', 'iframe') AND (host = ?2 OR host LIKE ?2 || ':%')";
  return [
    action === 'approve'
      ? db.prepare(`UPDATE page_resources SET status = 'approved', approved_at = ?3 ${where}`).bind(siteId, domain, now)
      : db.prepare(`DELETE FROM page_resources ${where}`).bind(siteId, domain),
    closeReviewed(db, siteId, now),
  ];
}
