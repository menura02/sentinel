import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { FakeHTMLRewriter } from '../../test/htmlrewriter.js';
import { parseReasons, runSearchVisibilityJob } from './search-visibility.js';
import { getSite } from './sites.js';

const DAY = 24 * 60 * 60 * 1000;
const t0 = Date.UTC(2026, 0, 1);

/** @type {any} */
let db;
let siteId;
let html;
let robots;
let robotsStatus;
let pageStatus;

beforeEach(() => {
  db = createTestD1();
  siteId = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Shop', 'https://shop.example/', 0, 0)").run().lastInsertRowid);
  db.raw.prepare('INSERT INTO site_state (site_id, updated_at) VALUES (?, 0)').run(siteId);
  html = '<p>ok</p>';
  robots = '';
  robotsStatus = 200;
  pageStatus = 200;
  vi.stubGlobal('HTMLRewriter', FakeHTMLRewriter);
  vi.stubGlobal('fetch', vi.fn(async (url) => (String(url).endsWith('/robots.txt') ? new Response(robots, { status: robotsStatus }) : new Response(html, { status: pageStatus }))));
});

const scan = (day) => runSearchVisibilityJob({ DB: db }, t0 + day * DAY, 40);
const shown = async () => (await getSite(db, siteId)).search_blocked;

describe('runSearchVisibilityJob', () => {
  it('alerts once for each new reason and clears it when it is gone', async () => {
    expect((await scan(0)).alerts).toEqual([]);
    expect(await shown()).toEqual([]);

    html = '<meta name="robots" content="noindex">';
    expect((await scan(1)).alerts).toEqual([{ dedupKey: `search_blocked:${siteId}:${t0 + DAY}`, type: 'search_blocked', siteId, payload: { reasons: ['noindex_meta'] } }]);
    expect((await scan(2)).alerts).toEqual([]);
    robots = 'User-agent: *\nDisallow: /';
    expect((await scan(3)).alerts[0].payload).toEqual({ reasons: ['robots_txt'] });
    expect(await shown()).toEqual(['noindex_meta', 'robots_txt']);

    html = '<p>ok</p>';
    robots = '';
    expect((await scan(4)).alerts).toEqual([
      { dedupKey: `resolved:${siteId}:search_blocked:${t0 + 4 * DAY}`, type: 'resolved', siteId, payload: { items: [{ kind: 'search_blocked', subject: 'noindex_meta' }, { kind: 'search_blocked', subject: 'robots_txt' }], more: 0 } },
    ]);
    expect((await scan(5)).alerts).toEqual([]);
    expect(await shown()).toEqual([]);
  });

  it('only records a site that is hidden from the start', async () => {
    html = '<meta name="robots" content="noindex">';
    expect((await scan(0)).alerts).toEqual([]);
    expect(await shown()).toEqual(['noindex_meta']);
  });

  it('keeps the last known state for what cannot be read', async () => {
    robots = 'User-agent: *\nDisallow: /';
    await scan(0);
    robotsStatus = 503;
    await scan(1);
    expect(await shown()).toEqual(['robots_txt']);
    pageStatus = 503;
    await scan(2);
    expect(await shown()).toEqual(['robots_txt']);
    pageStatus = 200;
    robotsStatus = 200;
    expect((await scan(3)).alerts).toEqual([]);
  });

  it('does not take a failed first check as the baseline', async () => {
    pageStatus = 503;
    await scan(0);
    pageStatus = 200;
    html = '<meta name="robots" content="noindex">';
    expect((await scan(1)).alerts).toEqual([]);
  });

  it('runs once a day per site and only with enough budget', async () => {
    expect(await runSearchVisibilityJob({ DB: db }, t0, 3)).toEqual({ requests: 0, alerts: [] });
    expect((await scan(0)).requests).toBe(2);
    expect(await scan(0.5)).toEqual({ requests: 0, alerts: [] });
  });
});

describe('parseReasons', () => {
  it('returns null for missing or broken values and drops unknown codes', () => {
    expect(parseReasons(null)).toBeNull();
    expect(parseReasons('{')).toBeNull();
    expect(parseReasons('{}')).toBeNull();
    expect(parseReasons('["robots_txt","other"]')).toEqual(['robots_txt']);
  });
});
