/**
 * TCP port monitors: validation and dashboard queries (the per-tick job is in port-job.js).
 *
 * Each monitor has its own interval. A failure is confirmed by the same
 * consecutive-check counts as sites (settings fail_confirm_count and
 * recover_confirm_count), then one "port down" alert is sent, and one
 * "port back" alert after recovery. Alerts go to the default channels.
 */
import { CHECK_INTERVALS } from './db.js';

const HOSTNAME = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*\.?$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * A public host name or IP address, lower-cased, or null. Private, loopback and
 * link-local addresses are refused (the Workers runtime cannot reach them either).
 * @param {unknown} input
 */
export function normalizeHost(input) {
  if (typeof input !== 'string') return null;
  let host = input.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (!host || host.length > 253) return null;
  const v4 = host.match(IPV4);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number);
    if ([a, b, c, d].some((n) => n > 255)) return null;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return null;
    if (a === 169 && b === 254) return null;
    if (a === 172 && b >= 16 && b <= 31) return null;
    if (a === 192 && b === 168) return null;
    if (a === 100 && b >= 64 && b <= 127) return null;
    return host;
  }
  if (host.includes(':')) {
    if (!/^[0-9a-f:.]+$/.test(host)) return null;
    try {
      host = new URL(`http://[${host}]/`).hostname.slice(1, -1);
    } catch {
      return null;
    }
    if (host === '::' || host === '::1' || /^f[cd]/.test(host) || /^fe[89ab]/.test(host) || host.startsWith('::ffff:')) return null;
    return host;
  }
  if (!HOSTNAME.test(host) || !host.includes('.')) return null;
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return null;
  return host.replace(/\.$/, '');
}

/**
 * @param {Record<string, unknown>} body
 * @returns {{ ok: true, value: { name: string, host: string, port: number, tls: boolean, interval_min: number } } | { ok: false, errors: Record<string, string> }}
 */
export function validatePortInput(body) {
  /** @type {Record<string, string>} */
  const errors = {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) errors.name = 'required';
  else if (name.length > 100) errors.name = 'too_long';
  const host = normalizeHost(body.host);
  if (!host) errors.host = 'invalid_host';
  const port = Number(body.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.port = 'invalid_port';
  else if (port === 25) errors.port = 'port_25';
  const interval = body.interval_min === undefined ? 5 : Number(body.interval_min);
  if (!CHECK_INTERVALS.includes(/** @type {any} */ (interval))) errors.interval_min = 'invalid_interval';
  if (body.tls !== undefined && typeof body.tls !== 'boolean') errors.tls = 'invalid';
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { name, host: /** @type {string} */ (host), port, tls: body.tls === true, interval_min: interval } };
}

/** @param {Record<string, any>} r */
function toApi(r) {
  return {
    id: r.id,
    name: r.name,
    host: r.host,
    port: r.port,
    tls: r.tls === 1,
    interval_min: r.interval_min,
    active: r.active === 1,
    last_check_at: r.last_check_at ?? null,
    last_ms: r.last_ms ?? null,
    last_error: r.last_error ?? null,
    state: r.active !== 1 ? 'PAUSED' : r.down_since != null ? 'DOWN' : r.last_check_at == null ? 'UNKNOWN' : 'UP',
  };
}

/** @param {D1Database} db */
export async function listPortMonitors(db) {
  const { results } = await db.prepare('SELECT * FROM port_monitors ORDER BY name COLLATE NOCASE, id').all();
  return results.map(toApi);
}

/**
 * @param {D1Database} db
 * @param {{ name: string, host: string, port: number, tls: boolean, interval_min: number }} input
 * @param {number} now
 */
export async function createPortMonitor(db, input, now) {
  const row = await db
    .prepare(
      `INSERT INTO port_monitors (name, host, port, tls, interval_min, created_at, next_check_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6) RETURNING *`,
    )
    .bind(input.name, input.host, input.port, input.tls ? 1 : 0, input.interval_min, now)
    .first();
  return toApi(row);
}

/**
 * Pauses or resumes a monitor. Pausing ends an open outage silently.
 * @param {D1Database} db
 * @param {number} id
 * @param {boolean} active
 * @param {number} now
 */
export async function setPortMonitorActive(db, id, active, now) {
  const result = await db
    .prepare(
      `UPDATE port_monitors SET active = ?2, next_check_at = ?3,
              failures = 0, successes = 0, down_since = CASE WHEN ?2 = 1 THEN down_since ELSE NULL END
        WHERE id = ?1`,
    )
    .bind(id, active ? 1 : 0, now)
    .run();
  return result.meta.changes > 0;
}

/**
 * @param {D1Database} db
 * @param {number} id
 */
export async function deletePortMonitor(db, id) {
  const result = await db.prepare('DELETE FROM port_monitors WHERE id = ?1').bind(id).run();
  return result.meta.changes > 0;
}
