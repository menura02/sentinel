import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../../test/d1.js';
import worker from './index.js';
import { MAX_SITES_PER_TICK, runTick } from './tick.js';

const MINUTE = 60_000;
const t0 = Date.UTC(2026, 0, 1, 12, 3, 0);

/** @type {ReturnType<typeof createTestD1>} */
let db;

function addSite(url, interval = 5, active = 1) {
  return Number(
    db.raw
      .prepare("INSERT INTO sites (name, url, interval_min, active, created_at, updated_at) VALUES ('s', ?, ?, ?, ?, ?)")
      .run(url, interval, active, t0, t0).lastInsertRowid,
  );
}

beforeEach(() => {
  db = createTestD1();
});

describe('runTick', () => {
  it('checks due sites and records up and down results', async () => {
    const up = addSite('https://up.example');
    const down = addSite('https://down.example', 1);
    addSite('https://paused.example', 5, 0);
    const fetchMock = vi.fn(async (url) => new Response('', { status: url.includes('down') ? 503 : 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await runTick({ DB: db }, t0, { now: () => t0 + 500 });

    expect(result).toMatchObject({ checked: 2, pruned: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const checks = db.raw.prepare('SELECT site_id, ok, status_code, error FROM checks ORDER BY site_id').all();
    expect(checks).toEqual([
      { site_id: up, ok: 1, status_code: 200, error: null },
      { site_id: down, ok: 0, status_code: 503, error: 'http_503' },
    ]);
    const next = db.raw.prepare('SELECT site_id, next_check_at FROM site_state ORDER BY site_id').all();
    expect(next).toEqual([
      { site_id: up, next_check_at: t0 + 5 * MINUTE },
      { site_id: down, next_check_at: t0 + MINUTE },
    ]);
  });

  it('respects each site\'s interval across ticks', async () => {
    addSite('https://one.example', 1);
    addSite('https://five.example', 5);
    const fetchMock = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);

    const checkedPerTick = [];
    for (let m = 0; m < 10; m++) checkedPerTick.push((await runTick({ DB: db }, t0 + m * MINUTE)).checked);

    // The 1-minute site every tick; the 5-minute site on ticks 0 and 5.
    expect(checkedPerTick).toEqual([2, 1, 1, 1, 1, 2, 1, 1, 1, 1]);
  });

  it('checks no more than MAX_SITES_PER_TICK sites in one tick', async () => {
    for (let i = 0; i < MAX_SITES_PER_TICK + 5; i++) addSite(`https://s${i}.example`);
    const fetchMock = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);

    expect((await runTick({ DB: db }, t0)).checked).toBe(MAX_SITES_PER_TICK);
    expect((await runTick({ DB: db }, t0 + MINUTE)).checked).toBe(5);
    expect(fetchMock).toHaveBeenCalledTimes(MAX_SITES_PER_TICK + 5);
  });

  it('does nothing when no site is due', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await runTick({ DB: db }, t0)).toEqual({ checked: 0, pruned: 0, results: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('prunes old checks on the tick at minute 0', async () => {
    const id = addSite('https://a.example', 60, 0);
    db.raw.prepare('INSERT INTO checks (site_id, ts, ok) VALUES (?, ?, 1)').run(id, t0 - 40 * 24 * 60 * MINUTE);
    const onTheHour = Date.UTC(2026, 0, 1, 13, 0, 0);

    expect((await runTick({ DB: db }, onTheHour - MINUTE)).pruned).toBe(0);
    expect((await runTick({ DB: db }, onTheHour)).pruned).toBe(1);
  });
});

describe('keyword and security headers', () => {
  const html = (body, headers = {}) => new Response(`<html><body>${body}</body></html>`, { headers });

  it('reads the body only for sites with a keyword rule, with one request per site', async () => {
    const withKw = addSite('https://kw.example');
    const withoutKw = addSite('https://plain.example');
    db.raw.prepare("UPDATE sites SET keyword = 'Welcome' WHERE id = ?").run(withKw);
    const fetchMock = vi.fn(async () => html('Welcome home'));
    vi.stubGlobal('fetch', fetchMock);

    await runTick({ DB: db }, t0);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const state = db.raw.prepare('SELECT site_id, keyword_ok FROM site_state ORDER BY site_id').all();
    expect(state).toEqual([{ site_id: withKw, keyword_ok: 1 }, { site_id: withoutKw, keyword_ok: null }]);
  });

  it('reports a missing keyword on a 200 page without marking the check as failed', async () => {
    const id = addSite('https://kw.example');
    db.raw.prepare("UPDATE sites SET keyword = 'Welcome', error_keyword = 'database error' WHERE id = ?").run(id);
    vi.stubGlobal('fetch', vi.fn(async () => html('Database Error: too many connections')));

    const { results } = await runTick({ DB: db }, t0);

    expect(results).toEqual([{ siteId: id, findings: [
      { type: 'keyword', reason: 'missing' },
      { type: 'keyword', reason: 'error_word' },
    ] }]);
    expect(db.raw.prepare('SELECT ok FROM checks').get().ok).toBe(1);
    expect(db.raw.prepare('SELECT keyword_ok FROM site_state').get().keyword_ok).toBe(0);
  });

  it('stores security headers and reports one that disappears', async () => {
    const id = addSite('https://h.example', 1);
    const full = { 'Strict-Transport-Security': 'max-age=63072000', 'X-Frame-Options': 'DENY' };
    const responses = [html('', full), html('', { 'X-Frame-Options': 'DENY' })];
    vi.stubGlobal('fetch', vi.fn(async () => responses.shift()));

    const first = await runTick({ DB: db }, t0);
    expect(first.results[0].findings).toEqual([]);
    expect(JSON.parse(db.raw.prepare('SELECT headers FROM site_state').get().headers)).toEqual([
      'Strict-Transport-Security', 'X-Frame-Options',
    ]);

    const second = await runTick({ DB: db }, t0 + MINUTE);
    expect(second.results).toEqual([{ siteId: id, findings: [{ type: 'header_lost', header: 'Strict-Transport-Security' }] }]);
    expect(JSON.parse(db.raw.prepare('SELECT headers FROM site_state').get().headers)).toEqual(['X-Frame-Options']);
  });

  it('keeps the last known headers while the site is down', async () => {
    addSite('https://h.example', 1);
    const responses = [
      html('', { 'X-Frame-Options': 'DENY' }),
      new Response('bad gateway', { status: 502 }),
      html('', { 'X-Frame-Options': 'DENY' }),
    ];
    vi.stubGlobal('fetch', vi.fn(async () => responses.shift()));

    await runTick({ DB: db }, t0);
    const down = await runTick({ DB: db }, t0 + MINUTE);
    expect(down.results[0].findings).toEqual([]);
    expect(db.raw.prepare('SELECT headers FROM site_state').get().headers).toBe('["X-Frame-Options"]');
    const back = await runTick({ DB: db }, t0 + 2 * MINUTE);
    expect(back.results[0].findings).toEqual([]);
  });
});

describe('worker entry point', () => {
  it('runs a tick on the scheduled event', async () => {
    addSite('https://a.example');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok')));
    await worker.scheduled({ scheduledTime: t0, cron: '* * * * *' }, { DB: db }, {});
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM checks').get().n).toBe(1);
  });
});
