/**
 * Heartbeat monitoring: scheduled jobs ping /hb/<token> (or /hb/<token>/fail);
 * if no ping arrives within the interval plus the grace period, an alert is sent.
 *
 * Tokens are 32 random bytes (base64url), shown once when created and stored
 * only as SHA-256 hashes. Lookups compare hashes in constant time.
 */

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Pings closer together than this are acknowledged but not written. */
export const MIN_PING_GAP_MS = 10_000;
const MINUTE = 60_000;

/** Creates a new token: 32 random bytes as base64url (43 characters). */
export function generateToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** @param {string} token */
export function isTokenFormat(token) {
  return TOKEN_PATTERN.test(token);
}

/**
 * SHA-256 of the token as lower-case hex.
 * @param {string} token
 */
export async function hashToken(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Compares two strings in time that depends only on their length.
 * @param {string} a
 * @param {string} b
 */
export function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Records a ping.
 * @param {D1Database} db
 * @param {string} token
 * @param {'ok' | 'fail'} status
 * @param {number} now
 * @returns {Promise<'ok' | 'not_found' | 'too_soon'>}
 */
export async function recordPing(db, token, status, now) {
  if (!isTokenFormat(token)) return 'not_found';
  const hash = await hashToken(token);
  const row = await db.prepare('SELECT id, token_hash, last_ping_at, active FROM heartbeats WHERE token_hash = ?1').bind(hash).first();
  if (!row || !timingSafeEqual(String(row.token_hash), hash) || row.active !== 1) return 'not_found';
  // A failure report always counts; repeated success pings are throttled.
  if (status === 'ok' && row.last_ping_at != null && now - Number(row.last_ping_at) < MIN_PING_GAP_MS) return 'too_soon';
  await db.prepare('UPDATE heartbeats SET last_ping_at = ?2, last_status = ?3 WHERE id = ?1').bind(row.id, now, status).run();
  return 'ok';
}

/**
 * Validates a new heartbeat.
 * @param {Record<string, unknown>} body
 * @returns {{ ok: true, value: { name: string, interval_min: number, grace_min: number } } | { ok: false, errors: Record<string, string> }}
 */
export function validateHeartbeatInput(body) {
  /** @type {Record<string, string>} */
  const errors = {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) errors.name = 'required';
  else if (name.length > 100) errors.name = 'too_long';
  const interval = Number(body.interval_min);
  if (!Number.isInteger(interval) || interval < 1 || interval > 43200) errors.interval_min = 'invalid';
  const grace = body.grace_min === undefined || body.grace_min === '' ? 5 : Number(body.grace_min);
  if (!Number.isInteger(grace) || grace < 0 || grace > 1440) errors.grace_min = 'invalid';
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { name, interval_min: interval, grace_min: grace } };
}

/**
 * Creates a heartbeat and returns it with its token. The token is never stored
 * or returned again.
 * @param {D1Database} db
 * @param {{ name: string, interval_min: number, grace_min: number }} input
 * @param {number} now
 */
export async function createHeartbeat(db, input, now) {
  const token = generateToken();
  const row = await db
    .prepare(
      `INSERT INTO heartbeats (name, token_hash, interval_min, grace_min, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
       RETURNING id`,
    )
    .bind(input.name, await hashToken(token), input.interval_min, input.grace_min, now)
    .first();
  const heartbeat = (await listHeartbeats(db, now)).find((h) => h.id === row.id);
  return { heartbeat, token };
}

/**
 * Lists heartbeats for the dashboard, without token hashes.
 * @param {D1Database} db
 * @param {number} now
 */
export async function listHeartbeats(db, now) {
  const { results } = await db
    .prepare('SELECT id, name, interval_min, grace_min, active, created_at, last_ping_at, last_status, late_since FROM heartbeats ORDER BY name COLLATE NOCASE, id')
    .all();
  return results.map((r) => ({
    id: r.id,
    name: r.name,
    interval_min: r.interval_min,
    grace_min: r.grace_min,
    active: r.active === 1,
    created_at: r.created_at,
    last_ping_at: r.last_ping_at ?? null,
    last_status: r.last_status ?? null,
    state: heartbeatState(r, now),
  }));
}

/**
 * NEW (never pinged and not late yet), UP, LATE, FAILED or PAUSED.
 * @param {Record<string, any>} r
 * @param {number} now
 */
export function heartbeatState(r, now) {
  if (r.active !== 1 && r.active !== true) return 'PAUSED';
  if (now > deadline(r)) return 'LATE';
  if (r.last_status === 'fail') return 'FAILED';
  return r.last_ping_at == null ? 'NEW' : 'UP';
}

/**
 * The time by which the next ping must arrive.
 * @param {{ last_ping_at?: number | null, created_at: number, interval_min: number, grace_min: number }} r
 */
export function deadline(r) {
  return Number(r.last_ping_at ?? r.created_at) + (Number(r.interval_min) + Number(r.grace_min)) * MINUTE;
}

/**
 * @param {D1Database} db
 * @param {number} id
 */
export async function deleteHeartbeat(db, id) {
  const result = await db.prepare('DELETE FROM heartbeats WHERE id = ?1').bind(id).run();
  return result.meta.changes > 0;
}

/**
 * Finds heartbeats that need an alert and updates their alert state, for the
 * cron tick. Alerts are deduplicated by key, so a tick that runs twice does not
 * send twice.
 * @param {D1Database} db
 * @param {number} now
 * @returns {Promise<import('./alerts/outbox.js').Alert[]>}
 */
export async function evaluateHeartbeats(db, now) {
  const { results } = await db
    .prepare(
      `SELECT id, name, interval_min, grace_min, created_at, last_ping_at, last_status, late_since, fail_alerted_at
         FROM heartbeats
        WHERE active = 1
          AND (
                (late_since IS NULL
                   AND COALESCE(last_ping_at, created_at) + (interval_min + grace_min) * 60000 < ?1)
             OR (late_since IS NOT NULL AND last_ping_at > late_since)
             OR (last_status = 'fail' AND last_ping_at > COALESCE(fail_alerted_at, 0))
          )`,
    )
    .bind(now)
    .all();

  /** @type {import('./alerts/outbox.js').Alert[]} */
  const alerts = [];
  const writes = [];
  for (const hb of results) {
    const payload = {
      heartbeat_name: hb.name,
      interval_min: hb.interval_min,
      since_ms: hb.last_ping_at == null ? null : now - Number(hb.last_ping_at),
    };
    if (hb.late_since == null && now > deadline(hb)) {
      alerts.push({ dedupKey: `heartbeat_late:${hb.id}:${hb.last_ping_at ?? 'never'}`, type: 'heartbeat_late', siteId: null, payload });
      writes.push(db.prepare('UPDATE heartbeats SET late_since = ?2 WHERE id = ?1').bind(hb.id, now));
    }
    if (hb.late_since != null && hb.last_ping_at > hb.late_since) {
      // A failure report after a late alert gets the failure alert below instead.
      if (hb.last_status === 'ok') {
        alerts.push({ dedupKey: `heartbeat_back:${hb.id}:${hb.last_ping_at}`, type: 'heartbeat_back', siteId: null, payload });
      }
      writes.push(db.prepare('UPDATE heartbeats SET late_since = NULL WHERE id = ?1').bind(hb.id));
    }
    if (hb.last_status === 'fail' && hb.last_ping_at > (hb.fail_alerted_at ?? 0)) {
      alerts.push({ dedupKey: `heartbeat_failed:${hb.id}:${hb.last_ping_at}`, type: 'heartbeat_failed', siteId: null, payload });
      writes.push(db.prepare('UPDATE heartbeats SET fail_alerted_at = last_ping_at WHERE id = ?1').bind(hb.id));
    }
  }
  if (writes.length > 0) await db.batch(writes);
  return alerts;
}
