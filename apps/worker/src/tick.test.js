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

    expect(result).toEqual({ checked: 2, pruned: 0 });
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
    expect(await runTick({ DB: db }, t0)).toEqual({ checked: 0, pruned: 0 });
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

describe('worker entry point', () => {
  it('runs a tick on the scheduled event', async () => {
    addSite('https://a.example');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok')));
    await worker.scheduled({ scheduledTime: t0, cron: '* * * * *' }, { DB: db }, {});
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM checks').get().n).toBe(1);
  });
});
