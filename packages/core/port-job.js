/**
 * The per-tick job for TCP port monitors. Kept apart from ports.js so the
 * dashboard API, which only manages monitors, never bundles the socket API.
 */
import { check as portCheck } from './checks/port.js';
import { getSettings, intSetting } from './db.js';

/** Most monitors checked in one tick. */
export const MAX_PORTS_PER_TICK = 10;
const MINUTE = 60_000;

/**
 * Checks the monitors that are due, within the subrequest budget (each
 * connection is counted as one). The most overdue go first.
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @param {{ connect?: any }} [options]  connect: replaces the socket API (tests)
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runPortJob(env, now, budget, options = {}) {
  const limit = Math.min(MAX_PORTS_PER_TICK, budget);
  if (limit <= 0) return { requests: 0, alerts: [] };
  const { results: due } = await env.DB
    .prepare('SELECT * FROM port_monitors WHERE active = 1 AND next_check_at <= ?1 ORDER BY next_check_at, id LIMIT ?2')
    .bind(now, limit)
    .all();
  if (due.length === 0) return { requests: 0, alerts: [] };

  const settings = await getSettings(env.DB);
  const failConfirm = intSetting(settings, 'fail_confirm_count', 2);
  const recoverConfirm = intSetting(settings, 'recover_confirm_count', 2);
  const outcomes = await Promise.all(due.map((m) => portCheck(m, env, { connect: options.connect })));

  /** @type {import('./alerts/outbox.js').Alert[]} */
  const alerts = [];
  const update = env.DB.prepare(
    `UPDATE port_monitors SET last_check_at = ?2, last_ok = ?3, last_ms = ?4, last_error = ?5,
            failures = ?6, successes = ?7, down_since = ?8, next_check_at = ?9 WHERE id = ?1`,
  );
  const writes = due.map((m, i) => {
    const { ok, metrics } = outcomes[i];
    const failures = ok ? 0 : Number(m.failures) + 1;
    const successes = ok ? Number(m.successes) + 1 : 0;
    let downSince = m.down_since ?? null;
    const payload = { label: m.name, host: m.host, port: m.port };
    if (downSince == null && failures >= failConfirm) {
      downSince = now;
      alerts.push({ dedupKey: `port_down:${m.id}:${now}`, type: 'port_down', siteId: null, payload: { ...payload, cause: metrics.error } });
    } else if (downSince != null && successes >= recoverConfirm) {
      alerts.push({ dedupKey: `port_up:${m.id}:${downSince}`, type: 'port_up', siteId: null, payload: { ...payload, opened_at: downSince, closed_at: now } });
      downSince = null;
    }
    // Keep each monitor on its own grid, like sites.
    const next = now + Number(m.interval_min) * MINUTE;
    return update.bind(m.id, now, ok ? 1 : 0, metrics.response_ms, metrics.error, failures, successes, downSince, next);
  });
  await env.DB.batch(writes);
  return { requests: due.length, alerts };
}
