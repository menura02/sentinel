/**
 * Notification outbox with deduplication.
 *
 * Alerts are queued with a dedup key (for example `down:<incident id>`); queuing
 * the same key twice does nothing. Each tick sends queued alerts to every enabled
 * channel as far as the subrequest budget allows. Every delivery is logged in
 * `events` under `<dedup key>:<channel id>`, a UNIQUE column, so the same alert is
 * never sent to the same channel twice. Temporary failures are retried with
 * backoff; an item leaves the outbox once every channel has an event for it.
 */
import { renderAlert } from './messages.js';
import { windowOpenSql } from '../maintenance.js';
import { sendToChannel, usesExternalRequest } from '../notify/index.js';

/** Items handled per tick. */
export const BATCH_SIZE = 20;
/** Attempts per channel before a delivery is logged as failed. */
export const MAX_ATTEMPTS = 5;

/**
 * @typedef {object} Alert
 * @property {string} dedupKey
 * @property {'down' | 'recovered' | 'still_down' | 'keyword' | 'slow' | 'header_lost' | 'new_script' | 'script_changed' | 'page_changed' | 'search_blocked' | 'weak_cookie' | 'no_https_redirect' | 'ssl_expiring' | 'monthly_report' | 'integration' | 'dns_changed' | 'exposed_file' | 'unexpected_cert' | 'score_dropped' | 'seo_spam' | 'takeover' | 'outdated_cms' | 'lookalike' | 'heartbeat_late' | 'heartbeat_failed' | 'heartbeat_back' | 'port_down' | 'port_up' | 'dnsbl' | 'private_address' | 'vulnerable_library' | 'resolved'} type
 * @property {number | null} siteId  null for alerts that are not about a site (heartbeats)
 * @property {number | null} [incidentId]
 * @property {Omit<import('./messages.js').AlertPayload, 'site_name' | 'site_url'>} payload
 *   message parameters; the site's name and URL are added when the alert is sent
 */

/**
 * @param {D1Database} db
 * @param {Alert[]} alerts
 * @param {number} now
 */
export async function enqueueAlerts(db, alerts, now) {
  if (alerts.length === 0) return;
  const insert = db.prepare(
    `INSERT INTO outbox (created_at, dedup_key, type, site_id, incident_id, payload, next_attempt_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?1)
     ON CONFLICT (dedup_key) DO NOTHING`,
  );
  await db.batch(
    alerts.map((a) => insert.bind(now, a.dedupKey, a.type, a.siteId, a.incidentId ?? null, JSON.stringify(a.payload))),
  );
}

/**
 * Sends due outbox items.
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget  outbound fetches this tick may still make
 * @returns {Promise<{ sent: number, failed: number, deferred: number, suppressed: number }>}
 */
export async function drainOutbox(env, now, budget) {
  const db = env.DB;
  const { results: items } = await db
    .prepare(
      `SELECT o.*, s.name AS site_name, s.url AS site_url,
              CASE WHEN s.id IS NULL THEN 0 WHEN s.maintenance = 1 OR ${windowOpenSql('s', '?1')} THEN 1 ELSE 0 END AS site_maintenance
         FROM outbox o LEFT JOIN sites s ON s.id = o.site_id
        WHERE o.next_attempt_at <= ?1
        ORDER BY o.id LIMIT ?2`,
    )
    .bind(now, BATCH_SIZE)
    .all();
  const stats = { sent: 0, failed: 0, deferred: 0, suppressed: 0 };
  if (items.length === 0) return stats;

  const siteIds = [...new Set(items.map((i) => i.site_id).filter((id) => id != null))];
  const [{ results: channels }, { results: links }, language] = await Promise.all([
    db.prepare('SELECT id, type, name, secret_name, is_default FROM channels WHERE enabled = 1 ORDER BY id').all(),
    db.prepare('SELECT site_id, channel_id FROM site_channels WHERE site_id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(siteIds)).all(),
    db.prepare("SELECT value FROM settings WHERE key = 'language'").first('value'),
  ]);
  const routes = channelRoutes(channels, links);
  const channelsFor = (item) => {
    const list = routes.get(item.site_id) ?? routes.get(null) ?? [];
    // Reports are long and meant for clients: they go by email only.
    if (!EMAIL_ONLY.has(item.type)) return list;
    const own = list.filter((c) => c.type === 'email');
    return own.length > 0 ? own : (routes.get(null) ?? []).filter((c) => c.type === 'email');
  };

  const keys = items.flatMap((item) => channelsFor(item).map((c) => `${item.dedup_key}:${c.id}`));
  const done = new Set(
    keys.length === 0
      ? []
      : (await db.prepare('SELECT dedup_key FROM events WHERE dedup_key IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(keys)).all())
          .results.map((r) => r.dedup_key),
  );

  const insertEvent = db.prepare(
    `INSERT INTO events (ts, site_id, incident_id, channel_id, type, dedup_key, status, detail)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
     ON CONFLICT (dedup_key) DO NOTHING`,
  );
  const deleteItem = db.prepare('DELETE FROM outbox WHERE id = ?1');
  const retryItem = db.prepare('UPDATE outbox SET attempts = attempts + 1, next_attempt_at = ?2 WHERE id = ?1');
  /** @type {D1PreparedStatement[]} */
  const writes = [];
  let remaining = budget;

  for (const item of items) {
    const event = (channelId, key, status, detail) =>
      insertEvent.bind(now, item.site_id, item.incident_id, channelId, item.type, key, status, detail ? JSON.stringify(detail) : null);

    // Maintenance mode or an open maintenance window: the site is still checked, but its alerts are not sent.
    // The check happens at send time, so alerts queued before maintenance started are held back too.
    if (item.site_maintenance === 1 && !EMAIL_ONLY.has(item.type)) {
      writes.push(event(null, `${item.dedup_key}:maintenance`, 'suppressed', { reason: 'maintenance' }), deleteItem.bind(item.id));
      stats.suppressed++;
      continue;
    }

    const targets = channelsFor(item);
    if (targets.length === 0) {
      writes.push(event(null, `${item.dedup_key}:none`, 'suppressed', { reason: 'no_channel' }), deleteItem.bind(item.id));
      stats.suppressed++;
      continue;
    }

    const payload = { site_name: item.site_name ?? '', site_url: item.site_url ?? '', ...JSON.parse(item.payload) };
    const message = {
      ...renderAlert(item.type, payload, language),
      alert: {
        type: item.type,
        site: item.site_id == null ? null : { name: item.site_name ?? '', url: item.site_url ?? '' },
        incident_id: item.incident_id ?? null,
        data: JSON.parse(item.payload),
      },
    };
    let pending = 0;
    let needsRetry = false;
    for (const channel of targets) {
      const key = `${item.dedup_key}:${channel.id}`;
      if (done.has(key)) continue;
      if (usesExternalRequest(channel) && remaining <= 0) {
        pending++;
        continue;
      }
      if (usesExternalRequest(channel)) remaining--;
      const result = await sendToChannel(channel, message, env);
      if (result.ok) {
        writes.push(event(channel.id, key, 'sent', null));
        stats.sent++;
      } else if (result.retry && item.attempts + 1 < MAX_ATTEMPTS) {
        pending++;
        needsRetry = true;
      } else {
        writes.push(event(channel.id, key, 'failed', { error: result.error }));
        stats.failed++;
      }
    }

    if (pending === 0) writes.push(deleteItem.bind(item.id));
    else if (needsRetry) writes.push(retryItem.bind(item.id, now + backoff(item.attempts)));
    else stats.deferred++;
  }

  if (writes.length > 0) await db.batch(writes);
  return stats;
}

/** Message types sent only to email channels. */
const EMAIL_ONLY = new Set(['monthly_report']);

/**
 * Which enabled channels each site's alerts go to. A site with its own channels
 * uses only those; every other site, and alerts with no site (key null), use
 * the default channels. A site whose own channels are all disabled falls back
 * to the defaults rather than going silent.
 * @param {{ id: number, is_default: number }[]} channels  enabled channels
 * @param {{ site_id: number, channel_id: number }[]} links
 * @returns {Map<number | null, any[]>}
 */
export function channelRoutes(channels, links) {
  const byId = new Map(channels.map((c) => [c.id, c]));
  /** @type {Map<number | null, any[]>} */
  const routes = new Map([[null, channels.filter((c) => c.is_default === 1)]]);
  for (const link of links) {
    const channel = byId.get(link.channel_id);
    if (!channel) continue;
    const list = routes.get(link.site_id) ?? [];
    list.push(channel);
    routes.set(link.site_id, list);
  }
  for (const list of routes.values()) list.sort((a, b) => a.id - b.id);
  return routes;
}

/**
 * Wait before the next attempt: 1, 2, 4, 8 minutes.
 * @param {number} attempts  attempts already made
 */
export function backoff(attempts) {
  return 60_000 * 2 ** Math.min(attempts, 4);
}

/**
 * Sends a test message to one channel right away and logs it in events.
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} channelId
 * @param {number} now
 * @returns {Promise<{ ok: true } | { ok: false, error: string }>}
 */
export async function sendTestMessage(env, channelId, now) {
  const channel = await env.DB.prepare('SELECT id, type, name, secret_name FROM channels WHERE id = ?1').bind(channelId).first();
  if (!channel) return { ok: false, error: 'not_found' };
  const language = await env.DB.prepare("SELECT value FROM settings WHERE key = 'language'").first('value');
  const result = await sendToChannel(/** @type {any} */ (channel), renderAlert('test', {}, language), env);
  await env.DB.prepare(
    `INSERT INTO events (ts, channel_id, type, dedup_key, status, detail) VALUES (?1, ?2, 'test', ?3, ?4, ?5)
     ON CONFLICT (dedup_key) DO NOTHING`,
  )
    .bind(now, channel.id, `test:${channel.id}:${now}`, result.ok ? 'sent' : 'failed', result.ok ? null : JSON.stringify({ error: result.error }))
    .run();
  return result.ok ? { ok: true } : { ok: false, error: result.error };
}
