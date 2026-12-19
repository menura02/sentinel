/**
 * Watching the watcher: the worker records each tick in `settings`, so the
 * dashboard can warn when ticks stop, and optionally pings an outside
 * dead man's switch (for example a healthchecks.io check) on every tick.
 */

/** A tick older than this means the worker has stopped. */
export const STALE_AFTER_MS = 5 * 60_000;
/** A job error is shown in the dashboard for this long. */
export const ERROR_SHOWN_MS = 24 * 60 * 60_000;
/** The outside ping may take at most this long. */
export const PING_TIMEOUT_MS = 5_000;

const UPSERT = 'INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value';

/**
 * @param {D1Database} db
 * @param {number} now
 * @param {string[]} errors  the tick's job errors, one line each
 */
export async function recordTick(db, now, errors) {
  const statements = [db.prepare(UPSERT).bind('worker_last_tick_at', String(now))];
  if (errors.length > 0) {
    statements.push(db.prepare(UPSERT).bind('worker_last_error', JSON.stringify({ at: now, message: errors.join('; ').slice(0, 500) })));
  }
  await db.batch(statements);
}

/**
 * @typedef {object} WorkerHealth
 * @property {number | null} last_tick_at
 * @property {boolean} stale            no tick within STALE_AFTER_MS (or never)
 * @property {{ at: number, message: string } | null} last_error  the latest job error of the last 24 hours
 */

/**
 * @param {D1Database} db
 * @param {number} now
 * @returns {Promise<WorkerHealth>}
 */
export async function workerHealth(db, now) {
  const { results } = await db
    .prepare("SELECT key, value FROM settings WHERE key IN ('worker_last_tick_at', 'worker_last_error')")
    .all();
  const map = new Map(results.map((r) => [r.key, String(r.value)]));
  const tickAt = Number(map.get('worker_last_tick_at'));
  const lastTick = Number.isFinite(tickAt) && tickAt > 0 ? tickAt : null;
  let lastError = null;
  try {
    const parsed = JSON.parse(map.get('worker_last_error') ?? 'null');
    if (parsed && Number.isFinite(parsed.at) && typeof parsed.message === 'string' && now - parsed.at <= ERROR_SHOWN_MS) {
      lastError = { at: parsed.at, message: parsed.message };
    }
  } catch {
    lastError = null;
  }
  return { last_tick_at: lastTick, stale: lastTick === null || now - lastTick > STALE_AFTER_MS, last_error: lastError };
}

/**
 * The outside ping URL from the WATCHDOG_URL secret, or null when it is not set
 * or not an http(s) URL.
 * @param {Record<string, any>} env
 */
export function watchdogUrl(env) {
  const raw = typeof env.WATCHDOG_URL === 'string' ? env.WATCHDOG_URL.trim() : '';
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

/**
 * Pings the outside watchdog: the URL itself after a clean tick, `<url>/fail`
 * after a tick with job errors (the healthchecks.io convention). Uses one
 * subrequest. Never throws.
 * @param {Record<string, any>} env
 * @param {boolean} failed
 * @returns {Promise<number>}  requests made (0 or 1)
 */
export async function pingWatchdog(env, failed) {
  const url = watchdogUrl(env);
  if (!url) return 0;
  if (failed) url.pathname = `${url.pathname.replace(/\/+$/, '')}/fail`;
  try {
    const response = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(PING_TIMEOUT_MS) });
    await response.body?.cancel().catch(() => {});
  } catch {
    // An unreachable watchdog must not affect the tick.
  }
  return 1;
}
