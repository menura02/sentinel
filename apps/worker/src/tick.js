/**
 * One cron tick: check the sites that are due and store the results.
 */
import { check as headersCheck, parseStoredHeaders } from '../../../packages/core/checks/headers.js';
import { check as keywordCheck, needsBody } from '../../../packages/core/checks/keyword.js';
import { fetchPage } from '../../../packages/core/checks/page.js';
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
 * @typedef {object} SiteResult
 * @property {number} siteId
 * @property {{ type: string, [key: string]: unknown }[]} findings  keyword and lost-header findings, for the alert rules
 */

/**
 * @param {{ DB: D1Database }} env
 * @param {number} tickTime  the cron's scheduled time, epoch ms
 * @param {{ now?: () => number }} [options]
 * @returns {Promise<{ checked: number, pruned: number, results: SiteResult[] }>}
 */
export async function runTick(env, tickTime, options = {}) {
  const now = options.now ?? (() => Date.now());
  const sites = await listDueSites(env.DB, tickTime, MAX_SITES_PER_TICK);

  const outcomes = await Promise.all(sites.map((site) => checkSite(site, env)));
  await saveCheckResults(env.DB, outcomes.map((o) => o.row), tickTime, now());

  // Old check rows are removed once an hour, on the tick at minute 0.
  let pruned = 0;
  if (new Date(tickTime).getUTCMinutes() === 0) pruned = await pruneChecks(env.DB, now());

  return { checked: sites.length, pruned, results: outcomes.map((o) => o.result) };
}

/**
 * Fetches the page once and runs every per-request check on that response.
 * @param {import('../../../packages/core/db.js').DueSite} site
 * @param {object} env
 */
async function checkSite(site, env) {
  const page = await fetchPage(site.url, { readBody: needsBody(site) });
  const uptime = await uptimeCheck(site, env, { page });
  const keyword = await keywordCheck(site, env, { page });
  const headers = await headersCheck(site, env, { page, previous: parseStoredHeaders(site.headers) });

  return {
    row: {
      siteId: site.id,
      intervalMin: site.interval_min,
      ok: uptime.ok,
      statusCode: uptime.metrics.status_code,
      responseMs: uptime.metrics.response_ms,
      retried: false,
      error: uptime.metrics.error,
      keywordOk: keyword.metrics.keyword_ok,
      headers: headers.metrics.present,
    },
    result: { siteId: site.id, findings: [...keyword.findings, ...headers.findings] },
  };
}
