/**
 * Alert channel management for the dashboard API.
 *
 * A channel row stores the NAME of the Wrangler secret that holds the Telegram
 * chat id or email address, never the value. Names must start with ALERT_ so a
 * channel can never point at another secret such as the bot token.
 */

const SECRET_NAME = /^ALERT_[A-Z0-9_]{1,58}$/;
const RESERVED = new Set(['ALERT_EMAIL_FROM']);

/**
 * @param {Record<string, unknown>} body
 * @returns {{ ok: true, value: { type: 'telegram' | 'email', name: string, secret_name: string } } | { ok: false, errors: Record<string, string> }}
 */
export function validateChannelInput(body) {
  /** @type {Record<string, string>} */
  const errors = {};
  const type = body.type;
  if (type !== 'telegram' && type !== 'email') errors.type = 'invalid';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) errors.name = 'required';
  else if (name.length > 100) errors.name = 'too_long';
  const secret = typeof body.secret_name === 'string' ? body.secret_name.trim() : '';
  if (!SECRET_NAME.test(secret) || RESERVED.has(secret)) errors.secret_name = 'invalid_secret_name';
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { type: /** @type {'telegram' | 'email'} */ (type), name, secret_name: secret } };
}

/**
 * @param {D1Database} db
 */
export async function listChannels(db) {
  const { results } = await db.prepare('SELECT id, type, name, secret_name, enabled FROM channels ORDER BY id').all();
  return results.map((r) => ({ id: r.id, type: r.type, name: r.name, secret_name: r.secret_name, enabled: r.enabled === 1 }));
}

/**
 * @param {D1Database} db
 * @param {{ type: string, name: string, secret_name: string }} input
 * @param {number} now
 * @returns {Promise<{ ok: true, channel: object } | { ok: false, error: 'duplicate' }>}
 */
export async function createChannel(db, input, now) {
  const existing = await db.prepare('SELECT id FROM channels WHERE secret_name = ?1').bind(input.secret_name).first();
  if (existing) return { ok: false, error: 'duplicate' };
  const row = await db
    .prepare('INSERT INTO channels (type, name, secret_name, created_at) VALUES (?1, ?2, ?3, ?4) RETURNING id, type, name, secret_name, enabled')
    .bind(input.type, input.name, input.secret_name, now)
    .first();
  return { ok: true, channel: { ...row, enabled: row.enabled === 1 } };
}

/**
 * @param {D1Database} db
 * @param {number} id
 */
export async function deleteChannel(db, id) {
  const result = await db.prepare('DELETE FROM channels WHERE id = ?1').bind(id).run();
  return result.meta.changes > 0;
}
