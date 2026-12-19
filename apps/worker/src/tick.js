/**
 * One cron tick: check the sites that are due, confirm failures and recoveries,
 * and store the results.
 */
import { confirm } from '../../../packages/core/alerts/confirmation.js';
import { applyIncidentChanges } from '../../../packages/core/alerts/incidents.js';
import { claimDueReminders } from '../../../packages/core/alerts/reminders.js';
import { check as headersCheck, parseStoredHeaders } from '../../../packages/core/checks/headers.js';
import { check as keywordCheck, needsBody } from '../../../packages/core/checks/keyword.js';
import { fetchPage } from '../../../packages/core/checks/page.js';
import { check as uptimeCheck } from '../../../packages/core/checks/uptime.js';
import { getSettings, intSetting, listDueSites, pruneChecks, saveCheckResults } from '../../../packages/core/db.js';

/**
 * Most sites checked in one tick. The free plan allows 50 outbound requests per
 * invocation; each site needs one request and at most one retry (40 in total),
 * which leaves room for notifications. Sites that do not fit are picked up first
 * on the next tick, because the most overdue go first.
 */
export const MAX_SITES_PER_TICK = 20;

/** How long to wait before retrying a failed request (README: "a few seconds"). */
export const RETRY_DELAY_MS = 3_000;

/**
 * @typedef {object} SiteResult
 * @property {number} siteId
 * @property {{ type: string, [key: string]: unknown }[]} findings  keyword and lost-header findings, for the alert rules
 * @property {'down' | 'recovered' | null} transition  confirmed change of the site's availability
 * @property {number | null} incidentId  the incident opened or closed by the transition
 */

/**
 * @param {{ DB: D1Database }} env
 * @param {number} tickTime  the cron's scheduled time, epoch ms
 * @param {{ now?: () => number, sleep?: (ms: number) => Promise<void> }} [options]
 * @returns {Promise<{ checked: number, pruned: number, results: SiteResult[], reminders: import('../../../packages/core/alerts/reminders.js').Reminder[] }>}
 */
export async function runTick(env, tickTime, options = {}) {
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const results = await checkDueSites(env, tickTime, now, sleep);
  // Reminders are evaluated on every tick, not only when the site itself is due,
  // so a site with a 60-minute interval still gets its 30-minute reminder.
  const reminders = await claimDueReminders(env.DB, now());
  const pruned = await maybePrune(env, tickTime, now);
  return { checked: results.length, pruned, results, reminders };
}

/**
 * @param {{ DB: D1Database }} env
 * @param {number} tickTime
 * @param {() => number} now
 * @param {(ms: number) => Promise<void>} sleep
 * @returns {Promise<SiteResult[]>}
 */
async function checkDueSites(env, tickTime, now, sleep) {
  const sites = await listDueSites(env.DB, tickTime, MAX_SITES_PER_TICK);
  if (sites.length === 0) return [];

  const settings = await getSettings(env.DB);
  const thresholds = {
    failConfirm: intSetting(settings, 'fail_confirm_count', 2),
    recoverConfirm: intSetting(settings, 'recover_confirm_count', 2),
  };

  const outcomes = await Promise.all(sites.map((site) => checkSite(site, env, thresholds, sleep)));
  const finishedAt = now();
  await saveCheckResults(env.DB, outcomes.map((o) => o.row), tickTime, finishedAt);

  const changes = outcomes
    .filter((o) => o.transition)
    .map((o) => ({
      siteId: o.row.siteId,
      kind: /** @type {const} */ ('down'),
      action: /** @type {const} */ (o.transition === 'down' ? 'open' : 'close'),
      cause: o.row.error,
    }));
  const applied = await applyIncidentChanges(env.DB, changes, finishedAt);
  const incidentBySite = new Map(applied.map((a) => [a.siteId, a.incidentId]));

  return outcomes.map((o) => ({
    siteId: o.row.siteId,
    findings: o.findings,
    transition: o.transition,
    incidentId: incidentBySite.get(o.row.siteId) ?? null,
  }));
}

/**
 * Fetches the page once (plus one retry if it fails) and runs every
 * per-request check on that response.
 * @param {import('../../../packages/core/db.js').DueSite} site
 * @param {object} env
 * @param {{ failConfirm: number, recoverConfirm: number }} thresholds
 * @param {(ms: number) => Promise<void>} sleep
 */
async function checkSite(site, env, thresholds, sleep) {
  const readBody = needsBody(site);
  let page = await fetchPage(site.url, { readBody });
  let uptime = await uptimeCheck(site, env, { page });
  let retried = false;
  if (!uptime.ok) {
    await sleep(RETRY_DELAY_MS);
    page = await fetchPage(site.url, { readBody });
    uptime = await uptimeCheck(site, env, { page });
    retried = true;
  }
  const keyword = await keywordCheck(site, env, { page });
  const headers = await headersCheck(site, env, { page, previous: parseStoredHeaders(site.headers) });
  const confirmation = confirm(
    { failures: site.consecutive_failures, successes: site.consecutive_successes, incidentOpen: site.down_open === 1 },
    uptime.ok,
    thresholds,
  );

  return {
    row: {
      siteId: site.id,
      intervalMin: site.interval_min,
      ok: uptime.ok,
      statusCode: uptime.metrics.status_code,
      responseMs: uptime.metrics.response_ms,
      retried,
      error: uptime.metrics.error,
      keywordOk: keyword.metrics.keyword_ok,
      headers: headers.metrics.present,
      failures: confirmation.failures,
      successes: confirmation.successes,
    },
    findings: [...keyword.findings, ...headers.findings],
    transition: confirmation.transition,
  };
}

/**
 * Removes old check rows once an hour, on the tick at minute 0.
 * @param {{ DB: D1Database }} env
 * @param {number} tickTime
 * @param {() => number} now
 */
async function maybePrune(env, tickTime, now) {
  return new Date(tickTime).getUTCMinutes() === 0 ? pruneChecks(env.DB, now()) : 0;
}
