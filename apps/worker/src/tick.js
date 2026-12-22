/**
 * One cron tick: check the sites that are due, confirm failures and recoveries,
 * queue alerts and send them.
 */
import { confirm } from '../../../packages/core/alerts/confirmation.js';
import { applyIncidentChanges } from '../../../packages/core/alerts/incidents.js';
import { drainOutbox, enqueueAlerts } from '../../../packages/core/alerts/outbox.js';
import { DEFAULT_SLOW_CONFIRM, evaluateSpeed, slowThreshold } from '../../../packages/core/alerts/slow.js';
import { claimDueReminders } from '../../../packages/core/alerts/reminders.js';
import { check as headersCheck, parseStoredHeaders } from '../../../packages/core/checks/headers.js';
import { check as cookiesCheck } from '../../../packages/core/checks/cookies.js';
import { check as keywordCheck } from '../../../packages/core/checks/keyword.js';
import { check as versionsCheck } from '../../../packages/core/checks/versions.js';
import { runBrokenLinksJob, runHttpsRedirectJob, runSslJob, runExposedFilesJob, runSeoSpamJob } from '../../../packages/core/daily.js';
import { evaluateHeartbeats } from '../../../packages/core/heartbeats.js';
import { runMonthlyReportJob } from '../../../packages/core/reports/monthly.js';
import { runIntegrationsJob } from '../../../packages/core/integrations/index.js';
import { runDnsJob } from '../../../packages/core/dns.js';
import { runDnsblJob } from '../../../packages/core/dnsbl.js';
import { runCertWatchJob } from '../../../packages/core/certs.js';
import { runScriptFilesJob } from '../../../packages/core/script-files.js';
import { runSearchVisibilityJob } from '../../../packages/core/search-visibility.js';
import { runScoreJob } from '../../../packages/core/score.js';
import { runTakeoverJob } from '../../../packages/core/takeover.js';
import { runCmsJob } from '../../../packages/core/cms.js';
import { runLookalikeJob } from '../../../packages/core/lookalike.js';
import { runPortJob } from '../../../packages/core/port-job.js';
import { runScreenshotJob } from '../../../packages/core/screenshots.js';
import { check as scriptsCheck } from '../../../packages/core/checks/scripts.js';
import { fetchPage } from '../../../packages/core/checks/page.js';
import { requestOptions } from '../../../packages/core/checks/api.js';
import { check as uptimeCheck } from '../../../packages/core/checks/uptime.js';
import { healthStatus } from '../../../packages/core/status.js';
import { isEligible, MAX_PER_TICK as MAX_SECOND_OPINIONS, REQUESTS_PER_CONFIRMATION, secondOpinion } from '../../../packages/core/second-location.js';
import { loadBaselines, scanStatements } from '../../../packages/core/scripts.js';
import { runLibrariesJob } from '../../../packages/core/libraries.js';
import { runPublicStatusJob } from '../../../packages/core/public-status.js';
import { runUptimeDailyJob } from '../../../packages/core/uptime-daily.js';
import { runResourcesJob } from '../../../packages/core/resources.js';
import { MAX_REDIRECTS } from '../../../packages/core/net/safe-fetch.js';
import { pageIncidents } from '../../../packages/core/page-incidents.js';
import { resolvedAlert } from '../../../packages/core/alerts/security-incidents.js';
import { pingWatchdog, recordTick } from '../../../packages/core/watchdog.js';
import { getSettings, intSetting, listDueSites, pruneChecks, saveCheckResults } from '../../../packages/core/db.js';
import { countQueries, QUERY_LIMIT } from '../../../packages/core/query-budget.js';
import { pruneWindows } from '../../../packages/core/maintenance.js';

/** Outbound fetches one invocation may make on the free plan. */
export const SUBREQUEST_LIMIT = 50;
/** Fetches kept in reserve, never used by checks or notifications. */
const SUBREQUEST_RESERVE = 2;
/** Fetches daily jobs leave for notifications. */
const NOTIFICATION_RESERVE = 5;
/**
 * D1 queries kept for the end of the tick: sending the outbox (6), the hourly
 * clean-up (3) and recording the tick (1), plus a margin of 2.
 */
const QUERY_RESERVE = 12;

/**
 * Most sites checked in one tick. Each site needs one request and at most one
 * retry (40 in total), which leaves room for notifications; alerts that do not
 * fit wait in the outbox for the next tick. Redirects cost extra requests (see
 * requestPool). Sites that do not fit are picked up first on the next tick,
 * because the most overdue go first.
 */
export const MAX_SITES_PER_TICK = 20;

/** Check errors that mean the site leads into a private network. */
const PRIVATE_ERRORS = new Set(['private_address', 'blocked_address']);

/** How long to wait before retrying a failed request (docs/monitoring.md: "a few seconds"). */
export const RETRY_DELAY_MS = 3_000;

/**
 * @typedef {(env: any, now: number, budget: number) => Promise<{ requests: number, alerts: import('../../../packages/core/alerts/outbox.js').Alert[] }>} DailyJob
 */

/**
 * @typedef {object} SiteResult
 * @property {number} siteId
 * @property {{ type: string, [key: string]: unknown }[]} findings  keyword and lost-header findings
 * @property {'down' | 'recovered' | null} transition  confirmed change of the site's availability
 * @property {number | null} incidentId  the down incident opened or closed by the transition
 */

/**
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} tickTime  the cron's scheduled time, epoch ms
 * @param {{ now?: () => number, sleep?: (ms: number) => Promise<void>, dailyJobs?: boolean, jobs?: DailyJob[] }} [options]
 *   dailyJobs: false skips the daily jobs (for tests of the per-check flow); jobs replaces DAILY_JOBS (for tests)
 */
export async function runTick(env, tickTime, options = {}) {
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  /** @type {string[]} */
  const errors = [];
  // Everything below runs on a counting D1 binding, so jobs stop before the query limit.
  const queries = countQueries(env.DB);
  env = Object.create(env, { DB: { value: queries.db } });

  const { results, alerts, requests } = await checkDueSites(env, tickTime, now, sleep);

  // Reminders are evaluated on every tick, not only when the site itself is due,
  // so a site with a 60-minute interval still gets its 30-minute reminder.
  const reminderTime = now();
  const reminders = await claimDueReminders(env.DB, reminderTime);
  for (const r of reminders) {
    alerts.push({
      dedupKey: `still_down:${r.incidentId}:${r.reminderCount}`,
      type: 'still_down',
      siteId: r.siteId,
      incidentId: r.incidentId,
      payload: { opened_at: r.openedAt, closed_at: reminderTime, reminder_count: r.reminderCount },
    });
  }

  alerts.push(...(await evaluateHeartbeats(env.DB, now())));

  // The incidents behind these alerts are already written, so the alerts are
  // queued before any daily job runs: a job that fails must not lose them.
  await enqueueAlerts(env.DB, alerts, now());

  // Daily jobs use what the checks left, keeping room for at least a few notifications.
  // Each job runs on its own: when one throws, its error is recorded and the
  // alerts of the jobs before it are still queued. A failed job may have used
  // any part of its budget, so no further job runs on that tick. A job that
  // could go over the D1 query limit is left out; it runs on a later tick.
  let used = requests;
  if (options.dailyJobs !== false) {
    for (const job of options.jobs ?? jobsForTick(tickTime)) {
      if (queries.used() + (JOB_QUERIES.get(job) ?? MAX_JOB_QUERIES) > QUERY_LIMIT - QUERY_RESERVE) continue;
      const budget = SUBREQUEST_LIMIT - SUBREQUEST_RESERVE - NOTIFICATION_RESERVE - used;
      try {
        const result = await job(env, now(), budget);
        used += result.requests;
        await enqueueAlerts(env.DB, result.alerts, now());
      } catch (err) {
        errors.push(`${job.name || 'job'}: ${errorMessage(err)}`);
        used += Math.max(0, budget);
        break;
      }
    }
  }

  let notifications = { sent: 0, failed: 0, deferred: 0, suppressed: 0 };
  try {
    notifications = await drainOutbox(env, now(), SUBREQUEST_LIMIT - SUBREQUEST_RESERVE - used);
  } catch (err) {
    errors.push(`outbox: ${errorMessage(err)}`);
  }
  let pruned = 0;
  try {
    pruned = await maybePrune(env, tickTime, now);
  } catch (err) {
    errors.push(`prune: ${errorMessage(err)}`);
  }
  for (const e of errors) console.error(`tick ${tickTime}: ${e}`);
  try {
    await recordTick(env.DB, now(), errors);
  } catch (err) {
    console.error(`tick ${tickTime}: record: ${errorMessage(err)}`);
  }
  // The outside ping uses one of the reserved subrequests.
  await pingWatchdog(env, errors.length > 0);
  return { checked: results.length, pruned, results, reminders, notifications, errors };
}

/**
 * The most D1 queries each job can make in one tick, the one that queues its
 * alerts included. A batch counts as one query. Every job in FIRST_JOBS and
 * DAILY_JOBS needs an entry.
 * @type {Map<DailyJob, number>}
 */
export const JOB_QUERIES = new Map(/** @type {[DailyJob, number][]} */ ([
  [runPortJob, 4],
  [runScreenshotJob, 2],
  [runPublicStatusJob, 3],
  [runHttpsRedirectJob, 3],
  [runSslJob, 3],
  [runCertWatchJob, 4],
  [runTakeoverJob, 4],
  [runScriptFilesJob, 4],
  [runResourcesJob, 4],
  [runDnsJob, 4],
  [runDnsblJob, 5],
  [runExposedFilesJob, 5],
  [runSeoSpamJob, 6],
  [runSearchVisibilityJob, 3],
  [runCmsJob, 7],
  [runBrokenLinksJob, 2],
  [runIntegrationsJob, 6],
  [runLookalikeJob, 5],
  [runLibrariesJob, 6],
  [runScoreJob, 6],
  [runMonthlyReportJob, 6],
  [runUptimeDailyJob, 2],
]));
/** Assumed for a job without an entry. */
const MAX_JOB_QUERIES = Math.max(...JOB_QUERIES.values());

/**
 * Jobs that run first on every tick: port monitors have their own intervals,
 * screenshots must be taken while a site is down, and the public page should
 * show an outage soon.
 */
export const FIRST_JOBS = [runPortJob, runScreenshotJob, runPublicStatusJob];

/** Daily jobs, each for at most one site (or a few names) per tick. */
export const DAILY_JOBS = [
  runHttpsRedirectJob,
  runSslJob,
  runCertWatchJob,
  runTakeoverJob,
  runScriptFilesJob,
  runResourcesJob,
  runDnsJob,
  runDnsblJob,
  runExposedFilesJob,
  runSeoSpamJob,
  runSearchVisibilityJob,
  runCmsJob,
  runBrokenLinksJob,
  runIntegrationsJob,
  runLookalikeJob,
  runLibrariesJob,
  runScoreJob,
  runMonthlyReportJob,
  runUptimeDailyJob,
];

/**
 * The jobs of one tick, in order. The daily jobs start one place later every
 * minute, so on busy ticks, when not all of them fit, none is always left out.
 * @param {number} tickTime
 * @returns {DailyJob[]}
 */
export function jobsForTick(tickTime) {
  const start = Math.floor(tickTime / 60_000) % DAILY_JOBS.length;
  return [...FIRST_JOBS, ...DAILY_JOBS.slice(start), ...DAILY_JOBS.slice(0, start)];
}

/**
 * A short, single-line description of an error, without stack traces.
 * @param {unknown} err
 */
export function errorMessage(err) {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return text.replace(/\s+/g, ' ').slice(0, 200);
}

/**
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} tickTime
 * @param {() => number} now
 * @param {(ms: number) => Promise<void>} sleep
 * @returns {Promise<{ results: SiteResult[], alerts: import('../../../packages/core/alerts/outbox.js').Alert[], requests: number }>}
 */
async function checkDueSites(env, tickTime, now, sleep) {
  const sites = await listDueSites(env.DB, tickTime, MAX_SITES_PER_TICK);
  if (sites.length === 0) return { results: [], alerts: [], requests: 0 };

  const settings = await getSettings(env.DB);
  const thresholds = {
    failConfirm: intSetting(settings, 'fail_confirm_count', 2),
    recoverConfirm: intSetting(settings, 'recover_confirm_count', 2),
    slowMs: slowThreshold(settings),
    slowConfirm: intSetting(settings, 'slow_confirm_count', DEFAULT_SLOW_CONFIRM),
  };

  const known = await loadBaselines(env.DB, sites.map((s) => s.id));
  const pool = requestPool(SUBREQUEST_LIMIT - SUBREQUEST_RESERVE - NOTIFICATION_RESERVE, sites.length);
  const checked = await Promise.all(
    sites.map((site, i) => checkSite(site, env, thresholds, sleep, site.scripts_scanned_at == null ? null : (known.domains.get(site.id) ?? []), pool.forSite(i))),
  );
  // A site whose redirects did not fit the budget has no result: it stays due and goes first on the next tick.
  const outcomes = checked.filter((o) => o !== null);
  if (outcomes.length === 0) return { results: [], alerts: [], requests: pool.used() };
  const requestsSoFar = pool.used();
  const confirmations = await confirmElsewhere(env, sites.filter((_, i) => checked[i] !== null), outcomes, settings, thresholds, requestsSoFar, sleep, now);
  const finishedAt = now();
  await saveCheckResults(env.DB, outcomes.map((o) => o.row), tickTime, finishedAt);
  if (confirmations.events.length > 0) await env.DB.batch(confirmations.events);
  const scans = outcomes.flatMap((o) =>
    o.scripts.domains ? scanStatements(env.DB, o.row.siteId, o.scripts.domains, o.scripts.first_scan, finishedAt) : [],
  );
  const problems = new Map(
    outcomes.map((o) => {
      const page = { headers: o.row.headers, cookies: o.row.cookies, domains: o.scripts.domains };
      return [o.row.siteId, pageIncidents(env.DB, o.row.siteId, page, o.findings, known.incidents.get(o.row.siteId) ?? [], finishedAt)];
    }),
  );
  for (const p of problems.values()) scans.push(...p.statements);
  if (scans.length > 0) await env.DB.batch(scans);

  /** @type {import('../../../packages/core/alerts/incidents.js').IncidentChange[]} */
  const changes = [];
  for (const o of outcomes) {
    if (o.transition) {
      changes.push({ siteId: o.row.siteId, kind: 'down', action: o.transition === 'down' ? 'open' : 'close', cause: o.row.error });
    }
    if (o.keywordChange) {
      changes.push({ siteId: o.row.siteId, kind: 'keyword', action: o.keywordChange, cause: o.keywordReason });
    }
    if (o.slowChange) {
      changes.push({ siteId: o.row.siteId, kind: 'slow', action: o.slowChange, cause: `${o.row.responseMs} ms` });
    }
  }
  const applied = await applyIncidentChanges(env.DB, changes, finishedAt);
  const find = (siteId, kind) => applied.find((a) => a.siteId === siteId && a.kind === kind);

  /** @type {import('../../../packages/core/alerts/outbox.js').Alert[]} */
  const alerts = [];
  const results = outcomes.map((o) => {
    const siteId = o.row.siteId;
    const down = find(siteId, 'down');
    if (down?.incidentId && down.action === 'open') {
      const payload = { cause: o.row.error, ...(o.secondLocation ? { second_location: o.secondLocation } : {}) };
      alerts.push({ dedupKey: `down:${down.incidentId}`, type: 'down', siteId, incidentId: down.incidentId, payload });
    }
    if (down?.incidentId && down.action === 'close') {
      alerts.push({
        dedupKey: `recovered:${down.incidentId}`,
        type: 'recovered',
        siteId,
        incidentId: down.incidentId,
        payload: { opened_at: down.openedAt ?? finishedAt, closed_at: finishedAt },
      });
    }
    const keyword = find(siteId, 'keyword');
    if (keyword?.incidentId && keyword.action === 'open') {
      alerts.push({ dedupKey: `keyword:${keyword.incidentId}`, type: 'keyword', siteId, incidentId: keyword.incidentId, payload: { reason: o.keywordReason } });
    }
    if (keyword?.incidentId && keyword.action === 'close' && o.row.keywordOk === true) {
      alerts.push(...resolvedAlert(siteId, [{ kind: 'keyword', subject: '' }], `keyword:${keyword.incidentId}`));
    }
    const slow = find(siteId, 'slow');
    if (slow?.incidentId && slow.action === 'open') {
      const payload = { response_ms: o.row.responseMs, threshold_ms: thresholds.slowMs, count: o.row.slow };
      alerts.push({ dedupKey: `slow:${slow.incidentId}`, type: 'slow', siteId, incidentId: slow.incidentId, payload });
    }
    // Switching the alert off closes the incident without a message.
    if (slow?.incidentId && slow.action === 'close' && thresholds.slowMs > 0) {
      alerts.push(...resolvedAlert(siteId, [{ kind: 'slow', subject: '' }], `slow:${slow.incidentId}`));
    }
    const { findings, resolved } = /** @type {ReturnType<typeof pageIncidents>} */ (problems.get(siteId));
    alerts.push(...resolvedAlert(siteId, resolved, `page:${tickTime}`));
    for (const f of findings) {
      if (f.type === 'header_lost') {
        alerts.push({ dedupKey: `header_lost:${siteId}:${f.header}:${tickTime}`, type: 'header_lost', siteId, payload: { header: String(f.header) } });
      }
      if (f.type === 'weak_cookie') {
        alerts.push({
          dedupKey: `weak_cookie:${siteId}:${f.cookie}:${tickTime}`,
          type: 'weak_cookie',
          siteId,
          payload: { cookie: String(f.cookie), missing: /** @type {string[]} */ (f.missing) },
        });
      }
      if (f.type === 'new_script') {
        alerts.push({ dedupKey: `new_script:${siteId}:${f.domain}:${tickTime}`, type: 'new_script', siteId, payload: { domain: String(f.domain) } });
      }
    }
    return { siteId, findings: o.findings, transition: o.transition, incidentId: down?.incidentId ?? null };
  });

  return { results, alerts, requests: requestsSoFar + confirmations.requests };
}

/**
 * Second-location confirmation (docs/monitoring.md, "Alert reliability"): before a down
 * incident opens, Globalping probes request the site too. When one of them
 * gets an answer that counts as up, the incident does not open on this check;
 * the failure count stays one short of confirmation, so the next failed check
 * asks again. Only as many sites as the subrequest budget allows are asked,
 * keeping room for the down alerts; the rest are confirmed as usual.
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {import('../../../packages/core/db.js').DueSite[]} sites
 * @param {any[]} outcomes  per-site outcomes, changed in place
 * @param {Record<string, string>} settings
 * @param {{ failConfirm: number }} thresholds
 * @param {number} used  subrequests used by the checks
 * @param {(ms: number) => Promise<void>} sleep
 * @param {() => number} now
 */
async function confirmElsewhere(env, sites, outcomes, settings, thresholds, used, sleep, now) {
  /** @type {D1PreparedStatement[]} */
  const events = [];
  let requests = 0;
  if (settings.second_location !== '1') return { events, requests };
  const available = SUBREQUEST_LIMIT - SUBREQUEST_RESERVE - NOTIFICATION_RESERVE - used;
  const slots = Math.min(MAX_SECOND_OPINIONS, Math.floor(available / REQUESTS_PER_CONFIRMATION));
  let asked = 0;
  for (let i = 0; i < outcomes.length && asked < slots; i++) {
    const o = outcomes[i];
    const site = sites[i];
    // An address refused here must not be requested by someone else either.
    if (o.transition !== 'down' || !isEligible(site) || PRIVATE_ERRORS.has(o.row.error)) continue;
    asked++;
    const opinion = await secondOpinion(site, env, { sleep });
    requests += opinion.requests;
    const where = opinion.probes.map((p) => [p.city, p.country].filter(Boolean).join(', ')).filter(Boolean);
    if (opinion.verdict === 'up') {
      o.transition = null;
      o.row.failures = Math.max(0, thresholds.failConfirm - 1);
      o.row.status = healthStatus({ downOpen: false, successes: 0, previous: site.status });
      events.push(
        env.DB.prepare(
          `INSERT INTO events (ts, site_id, type, dedup_key, status, detail) VALUES (?1, ?2, 'second_location', ?3, 'suppressed', ?4)
           ON CONFLICT (dedup_key) DO NOTHING`,
        ).bind(now(), site.id, `second_location:${site.id}:${now()}`, JSON.stringify({ cause: o.row.error, probes: opinion.probes })),
      );
    } else {
      o.secondLocation = { verdict: opinion.verdict, where };
    }
  }
  return { events, requests };
}

/**
 * Shares the tick's requests among the sites checked in parallel. The first
 * site, the most overdue one, always has room for its redirects, so sites
 * with long redirect chains cannot keep each other from ever being checked.
 * @param {number} total
 * @param {number} siteCount
 */
export function requestPool(total, siteCount) {
  let left = total;
  let reserved = siteCount > 1 ? MAX_REDIRECTS : 0;
  return {
    used: () => total - left,
    /** @param {number} index  position in the list of due sites */
    forSite: (index) => ({
      /**
       * @param {boolean} retry
       * @returns {(redirect: boolean) => boolean}  takes one request, or answers false when none is left
       */
      take: (retry) => (redirect) => {
        if (left <= 0) return false;
        if (index > 0 && (redirect || retry) && left <= reserved) return false;
        if (index === 0 && redirect && !retry) reserved = Math.max(0, reserved - 1);
        left--;
        return true;
      },
      /** Gives up what the first site did not need. */
      firstAttemptDone: () => {
        if (index === 0) reserved = 0;
      },
    }),
  };
}

/**
 * Fetches the page once (plus one retry if it fails) and runs every
 * per-request check on that response.
 * @param {import('../../../packages/core/db.js').DueSite} site
 * @param {object} env
 * @param {{ failConfirm: number, recoverConfirm: number, slowMs: number, slowConfirm: number }} thresholds
 * @param {(ms: number) => Promise<void>} sleep
 * @param {string[] | null} baseline  known script domains, or null before the first scan
 * @param {ReturnType<ReturnType<typeof requestPool>['forSite']>} budget
 * @returns  the outcome, or null when the request budget did not reach
 */
async function checkSite(site, env, thresholds, sleep, baseline, budget) {
  const { missingSecret, ...request } = requestOptions(site, env);
  // The body is always read (the script check needs it on every page), except
  // for HEAD requests, which have none.
  const fetchOptions = { readBody: request.method !== 'HEAD', ...request };
  // A name that points into a private network is never requested; the site shows as down with this reason.
  const refused = missingSecret ? 'missing_secret' : site.private_dns === 1 ? 'private_address' : null;
  let page = refused ? noRequest(refused) : await fetchPage(site.url, { ...fetchOptions, take: budget.take(false) });
  budget.firstAttemptDone();
  if (page.fetchError === 'no_budget') return null;
  let uptime = await uptimeCheck(site, env, { page });
  let retried = false;
  if (!uptime.ok && !refused && page.fetchError !== 'blocked_address') {
    await sleep(RETRY_DELAY_MS);
    const second = await fetchPage(site.url, { ...fetchOptions, take: budget.take(true) });
    // Without room for the retry, the first answer counts; two failed checks are needed for an alert anyway.
    if (second.fetchError !== 'no_budget') {
      page = second;
      uptime = await uptimeCheck(site, env, { page });
      retried = true;
    }
  }
  const keyword = await keywordCheck(site, env, { page });
  const headers = await headersCheck(site, env, { page, previous: parseStoredHeaders(site.headers) });
  const scripts = await scriptsCheck(site, env, { page, baseline });
  const cookies = await cookiesCheck(site, env, { page, previous: parseJsonList(site.cookies) });
  const versions = await versionsCheck(site, env, { page });
  const confirmation = confirm(
    { failures: site.consecutive_failures, successes: site.consecutive_successes, incidentOpen: site.down_open === 1 },
    uptime.ok,
    thresholds,
  );

  // A keyword incident opens when the rule fails and closes when it passes again;
  // while the page cannot be evaluated (site down, no rule) nothing changes.
  /** @type {'open' | 'close' | null} */
  let keywordChange = null;
  if (keyword.metrics.keyword_ok === false && site.keyword_open !== 1) keywordChange = 'open';
  if (keyword.metrics.keyword_ok === true && site.keyword_open === 1) keywordChange = 'close';
  if (keyword.metrics.keyword_ok === null && site.keyword_open === 1 && !site.keyword?.trim() && !site.error_keyword?.trim()) keywordChange = 'close';

  const speed = evaluateSpeed(
    { slow: site.consecutive_slow, fast: site.consecutive_fast, open: site.slow_open === 1 },
    { ok: uptime.ok, responseMs: uptime.metrics.response_ms },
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
      headerValues: headers.metrics.values,
      failures: confirmation.failures,
      successes: confirmation.successes,
      slow: speed.slow,
      fast: speed.fast,
      // site_state.status holds the health (UP, DOWN, UNKNOWN); pause and
      // maintenance are applied on top of it when the status is shown.
      status: healthStatus({
        downOpen: confirmation.transition === 'down' || (site.down_open === 1 && confirmation.transition !== 'recovered'),
        successes: confirmation.successes,
        previous: site.status,
      }),
      cookies: cookies.metrics.cookies,
      versionLeaks: versions.metrics.leaks,
    },
    findings: [...keyword.findings, ...headers.findings, ...scripts.findings, ...cookies.findings],
    scripts: scripts.metrics,
    transition: confirmation.transition,
    keywordChange,
    slowChange: speed.change,
    keywordReason: keyword.findings[0]?.reason ?? null,
  };
}

/**
 * A page for a check that sent no request, failing with the given code.
 * @param {string} code
 * @returns {import('../../../packages/core/checks/page.js').Page}
 */
function noRequest(code) {
  return { status: null, responseMs: 0, fetchError: code, headers: null, body: null, finalUrl: null };
}

/**
 * @param {string | null | undefined} json
 * @returns {any[] | null}
 */
function parseJsonList(json) {
  if (!json) return null;
  try {
    const value = JSON.parse(json);
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Removes old check rows and long-ended one-off maintenance windows once an hour, on the tick at minute 0.
 * @param {{ DB: D1Database }} env
 * @param {number} tickTime
 * @param {() => number} now
 */
async function maybePrune(env, tickTime, now) {
  if (new Date(tickTime).getUTCMinutes() !== 0) return 0;
  const [checks] = await Promise.all([pruneChecks(env.DB, now()), pruneWindows(env.DB, now())]);
  return checks;
}
