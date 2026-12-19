/**
 * Alert channel management for the dashboard API.
 *
 * A channel row stores the NAME of the Wrangler secret that holds the Telegram
 * chat id, the email address or the webhook URL, never the value. Names must start with ALERT_ so a
 * channel can never point at another secret such as the bot token.
 */

const SECRET_NAME = /^ALERT_[A-Z0-9_]{1,58}$/;
const RESERVED = new Set(['ALERT_EMAIL_FROM']);

/**
 * Channel types. Slack, Discord and webhook secrets hold a webhook URL, ntfy
 * secrets a topic URL and Pushover secrets a user or group key.
 */
export const CHANNEL_TYPES = ['telegram', 'email', 'slack', 'discord', 'webhook', 'ntfy', 'pushover'];
/** Suffixes of the companion secrets a channel may read; a channel cannot point at one of them. */
const COMPANION = /_(SIGNING_KEY|TOKEN|EMERGENCY)$/;

/**
 * @param {Record<string, unknown>} body
 * @returns {{ ok: true, value: { type: 'telegram' | 'email' | 'slack' | 'discord' | 'webhook' | 'ntfy' | 'pushover', name: string, secret_name: string, is_default: boolean } } | { ok: false, errors: Record<string, string> }}
 */
export function validateChannelInput(body) {
  /** @type {Record<string, string>} */
  const errors = {};
  const type = body.type;
  if (typeof type !== 'string' || !CHANNEL_TYPES.includes(type)) errors.type = 'invalid';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) errors.name = 'required';
  else if (name.length > 100) errors.name = 'too_long';
  const secret = typeof body.secret_name === 'string' ? body.secret_name.trim() : '';
  if (!SECRET_NAME.test(secret) || RESERVED.has(secret) || COMPANION.test(secret)) errors.secret_name = 'invalid_secret_name';
  if (body.is_default !== undefined && typeof body.is_default !== 'boolean') errors.is_default = 'invalid';
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { type: /** @type {any} */ (type), name, secret_name: secret, is_default: body.is_default !== false } };
}

/**
 * @param {D1Database} db
 */
export async function listChannels(db) {
  const { results } = await db
    .prepare(
      `SELECT c.id, c.type, c.name, c.secret_name, c.enabled, c.is_default,
              (SELECT COUNT(*) FROM site_channels sc WHERE sc.channel_id = c.id) AS site_count
         FROM channels c ORDER BY c.id`,
    )
    .all();
  return results.map(toApiChannel);
}

/** @param {Record<string, any>} r */
function toApiChannel(r) {
  return {
    id: r.id,
    type: r.type,
    name: r.name,
    secret_name: r.secret_name,
    enabled: r.enabled === 1,
    is_default: r.is_default === 1,
    site_count: Number(r.site_count ?? 0),
  };
}

/**
 * @param {D1Database} db
 * @param {{ type: string, name: string, secret_name: string, is_default?: boolean }} input
 * @param {number} now
 * @returns {Promise<{ ok: true, channel: object } | { ok: false, error: 'duplicate' }>}
 */
export async function createChannel(db, input, now) {
  const existing = await db.prepare('SELECT id FROM channels WHERE secret_name = ?1').bind(input.secret_name).first();
  if (existing) return { ok: false, error: 'duplicate' };
  const row = await db
    .prepare(
      'INSERT INTO channels (type, name, secret_name, is_default, created_at) VALUES (?1, ?2, ?3, ?4, ?5) RETURNING id, type, name, secret_name, enabled, is_default',
    )
    .bind(input.type, input.name, input.secret_name, input.is_default === false ? 0 : 1, now)
    .first();
  return { ok: true, channel: toApiChannel(row) };
}

/**
 * Turns the default flag on or off.
 * @param {D1Database} db
 * @param {number} id
 * @param {boolean} isDefault
 */
export async function setChannelDefault(db, id, isDefault) {
  const result = await db.prepare('UPDATE channels SET is_default = ?2 WHERE id = ?1').bind(id, isDefault ? 1 : 0).run();
  return result.meta.changes > 0;
}

/**
 * @param {D1Database} db
 * @param {number} id
 */
export async function deleteChannel(db, id) {
  const result = await db.prepare('DELETE FROM channels WHERE id = ?1').bind(id).run();
  return result.meta.changes > 0;
}
