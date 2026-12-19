/**
 * One cron tick: check the sites that are due and store the results.
 */
import { check as uptimeCheck } from '../../../packages/core/checks/uptime.js';
import { listDueSites, pruneChecks, saveCheckResults } from '../../../packages/core/db.js';

/**
 * Most sites checked in one tick. The free plan allows 50 outbound requests per
 * invocation; each site needs one request now and may need a retry and
 * notifications later, so a tick leaves plenty of headroom. Sites that do not
 * fit are picked up first on the next tick, because the most overdue go first.
 */
export const MAX_SITES_PER_TICK = 20;

/**
 * @param {{ DB: D1Database }} env
 * @param {number} tickTime  the cron's scheduled time, epoch ms
 * @param {{ now?: () => number }} [options]
 * @returns {Promise<{ checked: number, pruned: number }>}
 */
export async function runTick(env, tickTime, options = {}) {
  const now = options.now ?? (() => Date.now());
  const sites = await listDueSites(env.DB, tickTime, MAX_SITES_PER_TICK);

  const results = await Promise.all(sites.map((site) => uptimeCheck(site, env)));
  const rows = sites.map((site, i) => ({
    siteId: site.id,
    intervalMin: site.interval_min,
    ok: results[i].ok,
    statusCode: results[i].metrics.status_code,
    responseMs: results[i].metrics.response_ms,
    retried: false,
    error: results[i].metrics.error,
  }));
  await saveCheckResults(env.DB, rows, tickTime, now());

  // Old check rows are removed once an hour, on the tick at minute 0.
  let pruned = 0;
  if (new Date(tickTime).getUTCMinutes() === 0) pruned = await pruneChecks(env.DB, now());

  return { checked: sites.length, pruned };
}
