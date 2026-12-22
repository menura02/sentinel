/**
 * The tick against the free plan's D1 limit: 50 queries per invocation, with a
 * batch counted as one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../../test/d1.js';
import { FakeHTMLRewriter } from '../../../test/htmlrewriter.js';
import { countQueries, QUERY_LIMIT } from '../../../packages/core/query-budget.js';
import { DAILY_JOBS, FIRST_JOBS, JOB_QUERIES, jobsForTick, runTick, SUBREQUEST_LIMIT } from './tick.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const t0 = Date.UTC(2026, 0, 1, 12, 0, 0);
const sleep = async () => {};

/** @type {ReturnType<typeof createTestD1>} */
let db;
/** Set to false to take every site down. */
let up;
/** Changes DNS records, certificates and page findings when it changes. */
let round;
/** Outbound requests since the last reset. */
let requests;

beforeEach(() => {
  db = createTestD1();
  up = true;
  round = 1;
  requests = 0;
  vi.stubGlobal('HTMLRewriter', FakeHTMLRewriter);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (input, init) => {
    requests++;
    const url = new URL(String(input));
    if (url.hostname === 'hooks.slack.com') return new Response('ok');
    if (url.hostname === 'safebrowsing.googleapis.com') return Response.json({ threats: url.searchParams.getAll('urls').map((u) => ({ url: u, threatTypes: ['MALWARE'] })) });
    if (url.hostname === 'api.wordpress.org') return Response.json({ offers: [{ current: '9.9' }] });
    if (url.hostname === 'api.osv.dev') {
      if (url.pathname.includes('/vulns/')) return Response.json({ id: url.pathname.split('/').pop(), affected: [] });
      return Response.json({ results: JSON.parse(init.body).queries.map((q) => ({ vulns: [{ id: `GHSA-${q.version.replaceAll('.', '-')}`, modified: '1' }] })) });
    }
    if (url.hostname === 'crt.sh') {
      const domain = String(url.searchParams.get('q')).replace('%.', '');
      return Response.json([1, 2, 3, 4, 5, 6].map((n) => ({
        issuer_name: `C=US, O=CA ${round}`,
        name_value: `r${round}n${n}.${domain}`,
        common_name: domain,
        not_before: '2025-12-01T00:00:00',
        not_after: '2026-01-10T00:00:00',
      })));
    }
    if (url.hostname === 'cloudflare-dns.com') {
      const name = String(url.searchParams.get('name'));
      if (/^r\d+n/.test(name)) return Response.json({ Status: 3, Answer: [{ type: 5, data: 'gone.azurewebsites.net.' }] });
      if (/spamcop|psbl|mailspike/.test(name)) return Response.json({ Status: 0, Answer: [{ type: 1, data: '127.0.0.2' }] });
      return Response.json({ Status: 0, Answer: [{ type: 1, data: `203.0.113.${round}` }, { type: 2, data: `ns${round}.example.` }] });
    }
    if (!up) return new Response('', { status: 503 });
    if (url.pathname === '/.git/HEAD') return new Response('ref: refs/heads/main\n');
    return new Response(
      `<html><head><meta name="generator" content="WordPress 6.0"><script src="https://cdn${round}.example/x.js"></script><script src="https://unpkg.com/jquery@3.${round}.0"></script></head><body><a href="/a">a</a></body></html>`,
      { headers: { 'content-type': 'text/html', 'set-cookie': `c${round}=1` } },
    );
  }));
});

const env = () => ({ DB: db, SLACK_A: 'https://hooks.slack.com/a', SLACK_B: 'https://hooks.slack.com/b', GOOGLE_SB: 'key' });

function seed(siteCount) {
  for (let i = 0; i < siteCount; i++) {
    db.raw.prepare("INSERT INTO sites (name, url, interval_min, active, created_at, updated_at) VALUES ('s', ?, 5, 1, ?, ?)").run(`https://shop${i}.com/`, t0 - 60 * DAY, t0);
  }
  for (const name of ['SLACK_A', 'SLACK_B']) db.raw.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES ('slack', ?, ?, 0)").run(name, name);
  db.raw.prepare("INSERT INTO integrations (type, site_id, config, created_at) VALUES ('safe_browsing', NULL, ?, 0)").run(JSON.stringify({ secret_name: 'GOOGLE_SB', api: 'safebrowsing' }));
  db.raw.prepare("INSERT INTO heartbeats (name, token_hash, interval_min, grace_min, created_at) VALUES ('Backup', ?, 1, 0, ?)").run('0'.repeat(64), t0 - DAY);
  db.raw.prepare("INSERT INTO port_monitors (name, host, port, tls, interval_min, created_at) VALUES ('Mail', 'mail.example', 993, 1, 1, 0)").run();
}

/** Runs one tick and returns its query and request counts. */
async function measure(t) {
  const counted = countQueries(/** @type {any} */ (db));
  requests = 0;
  const result = await runTick({ ...env(), DB: counted.db }, t, { sleep, now: () => t });
  return { queries: counted.used(), requests, errors: result.errors };
}

describe('D1 query limit', () => {
  it.each([1, 5, 25])('is never exceeded with %i sites, every job due, an outage and changes', async (sites) => {
    seed(sites);
    const worst = { queries: 0, requests: 0 };
    for (let m = 0; m <= 180; m++) {
      up = m < 60 || m > 100;
      round = 1 + Math.floor(m / 45);
      const r = await measure(t0 + m * MINUTE + (m > 120 ? DAY : 0));
      expect(r.errors).toEqual([]);
      worst.queries = Math.max(worst.queries, r.queries);
      worst.requests = Math.max(worst.requests, r.requests);
    }
    expect(worst.queries).toBeLessThanOrEqual(QUERY_LIMIT);
    expect(worst.requests).toBeLessThanOrEqual(SUBREQUEST_LIMIT);
  });

  it('still runs every daily job for every site within the day', async () => {
    seed(5);
    for (let m = 0; m < 180; m++) await measure(t0 + m * MINUTE);
    const missed = db.raw.prepare(
      `SELECT site_id FROM site_state WHERE https_checked_at IS NULL OR ssl_checked_at IS NULL OR certs_checked_at IS NULL OR dns_checked_at IS NULL
          OR dnsbl_checked_at IS NULL OR exposed_checked_at IS NULL OR spam_checked_at IS NULL OR cms_checked_at IS NULL
          OR links_checked_at IS NULL OR script_files_checked_at IS NULL OR search_checked_at IS NULL OR score_checked_at IS NULL`,
    ).all();
    expect(missed).toEqual([]);
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM reports').get().n).toBe(5);
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM integrations WHERE last_run_at IS NULL').get().n).toBe(0);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM cert_baseline WHERE kind = 'subdomain' AND checked_at = 0").get().n).toBe(0);
  });

  it('leaves out a job that could go over the limit', async () => {
    const greedy = vi.fn(async (e) => {
      for (let i = 0; i < 32; i++) await e.DB.prepare('SELECT 1').first();
      return { requests: 0, alerts: [] };
    });
    const next = vi.fn(async () => ({ requests: 0, alerts: [] }));
    const result = await runTick(env(), t0, { sleep, now: () => t0, jobs: [greedy, next] });
    expect(greedy).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
    expect(result.errors).toEqual([]);
  });
});

describe('JOB_QUERIES', () => {
  it('covers every job, and no job makes more queries than it declares', async () => {
    const jobs = [...FIRST_JOBS, ...DAILY_JOBS];
    expect([...JOB_QUERIES.keys()]).toEqual(jobs);
    seed(3);
    const browser = { CF_ACCOUNT_ID: 'a', CF_BROWSER_TOKEN: 't' };
    await runTick(env(), t0, { sleep, now: () => t0, dailyJobs: false });
    db.raw.prepare("INSERT INTO incidents (site_id, kind, cause, opened_at) VALUES (1, 'down', 'http_503', ?)").run(t0 + 3 * DAY);
    for (let i = 0; i < 12; i++) {
      round = i + 1;
      const now = t0 + Math.floor(i / 3) * (DAY + MINUTE) + (i % 3);
      for (const job of jobs) {
        const counted = countQueries(/** @type {any} */ (db));
        const { alerts } = await job({ ...env(), ...browser, DB: counted.db }, now, 40);
        const queued = alerts.length > 0 ? 1 : 0;
        expect(counted.used() + queued, job.name).toBeLessThanOrEqual(/** @type {number} */ (JOB_QUERIES.get(job)));
      }
    }
  });
});

describe('jobsForTick', () => {
  it('keeps the first jobs first and gives each daily job its turn at the front', () => {
    const fronts = new Set();
    for (let m = 0; m < DAILY_JOBS.length; m++) {
      const jobs = jobsForTick(t0 + m * MINUTE);
      expect(jobs.slice(0, FIRST_JOBS.length)).toEqual(FIRST_JOBS);
      expect(new Set(jobs).size).toBe(FIRST_JOBS.length + DAILY_JOBS.length);
      fronts.add(jobs[FIRST_JOBS.length]);
    }
    expect(fronts.size).toBe(DAILY_JOBS.length);
  });
});
