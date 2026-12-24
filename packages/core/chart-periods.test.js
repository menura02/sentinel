import { beforeEach, describe, expect, it } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { timeTicks } from '../../apps/panel/public/charts.js';
import { getResponseSeries, getUptimeSeries } from './chart-periods.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const now = Date.UTC(2026, 5, 30, 12, 30);
/** @type {ReturnType<typeof createTestD1>} */
let db;
let siteId;

const addSite = (name) =>
  Number(db.raw.prepare('INSERT INTO sites (name, url, created_at, updated_at) VALUES (?, ?, 0, 0)').run(name, `https://${name}.example/`).lastInsertRowid);
const addCheck = (ts, ok, ms, site = siteId) =>
  db.raw.prepare('INSERT INTO checks (site_id, ts, ok, status_code, response_ms) VALUES (?, ?, ?, ?, ?)').run(site, ts, ok ? 1 : 0, ok ? 200 : 503, ms);
const addDay = (day, checks, failed, site = siteId) =>
  db.raw.prepare('INSERT INTO uptime_daily (site_id, day, checks, failed) VALUES (?, ?, ?, ?)').run(site, day, checks, failed);

beforeEach(() => {
  db = createTestD1();
  siteId = addSite('a');
});

describe('getResponseSeries', () => {
  it('averages a week into hourly points that end with the current hour', async () => {
    addCheck(now - 10 * 60_000, true, 100);
    addCheck(now - 5 * 60_000, true, 300);
    addCheck(now - 2 * HOUR, false, null);
    addCheck(now - 8 * DAY, true, 999);
    addCheck(now, true, 5000, addSite('b'));
    const s = await getResponseSeries(db, siteId, now, 7);
    const hour = Date.UTC(2026, 5, 30, 12);
    expect(s).toMatchObject({ days: 7, bucket_ms: HOUR, end: hour + HOUR, since: hour + HOUR - 7 * DAY, p95_ms: 300, retention_days: 30 });
    expect(s.points).toEqual([
      { ts: hour - 2 * HOUR, avg_ms: null, checks: 1, failed: 1 },
      { ts: hour, avg_ms: 200, checks: 2, failed: 0 },
    ]);
  });

  it.each(/** @type {const} */ ([[7, 168], [30, 180], [90, 180]]))('covers %i days with %i points at most', async (days, points) => {
    for (let ts = now - 91 * DAY; ts <= now; ts += HOUR) addCheck(ts, true, 100);
    const s = await getResponseSeries(db, siteId, now, days);
    expect(s.points).toHaveLength(points);
    expect(s.points[0].ts).toBe(s.since);
    expect(s.points.at(-1).ts).toBe(s.end - s.bucket_ms);
  });

  it('is empty without checks and reports the retention setting', async () => {
    db.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('checks_retention_days', '120')").run();
    expect(await getResponseSeries(db, siteId, now, 90)).toMatchObject({ points: [], p95_ms: null, retention_days: 120 });
  });
});

describe('getUptimeSeries', () => {
  it('shows 90 days with one bar per day', async () => {
    addDay('2026-06-30', 100, 1);
    addDay('2026-04-02', 100, 0);
    addDay('2026-04-01', 100, 100); // a day too old
    addDay('2026-06-30', 10, 10, addSite('b'));
    const s = await getUptimeSeries(db, siteId, now, 90);
    expect(s.bars).toHaveLength(90);
    expect(s.bars[0]).toEqual({ day: '2026-04-02', last_day: '2026-04-02', checks: 100, failed: 0, uptime: 100 });
    expect(s.bars.at(-1)).toEqual({ day: '2026-06-30', last_day: '2026-06-30', checks: 100, failed: 1, uptime: 99 });
    expect(s.bars[1].uptime).toBeNull();
    expect(s).toMatchObject({ uptime: 99.5, bad_days: 1, first_day: '2026-04-02', bar_days: 1 });
  });

  it('shows a year with one bar per week and still counts single days', async () => {
    addDay('2026-06-30', 1000, 1);
    addDay('2026-06-24', 1000, 1);
    addDay('2026-06-23', 1000, 0);
    const s = await getUptimeSeries(db, siteId, now, 365);
    expect(s.bars).toHaveLength(52);
    expect(s.bars.at(-1)).toEqual({ day: '2026-06-24', last_day: '2026-06-30', checks: 2000, failed: 2, uptime: 99.9 });
    expect(s.bars.at(-2)).toMatchObject({ last_day: '2026-06-23', uptime: 100 });
    expect(s).toMatchObject({ bar_days: 7, bad_days: 2 });
  });

  it('never rounds an outage up to 100 % and is empty without data', async () => {
    expect(await getUptimeSeries(db, siteId, now, 365)).toMatchObject({ uptime: null, bad_days: 0, first_day: null });
    addDay('2026-06-30', 100_000, 1);
    expect((await getUptimeSeries(db, siteId, now, 90)).uptime).toBe(99.99);
  });
});

describe('timeTicks', () => {
  it('labels hours within a day, fewer on a narrow screen', () => {
    const since = new Date(2026, 5, 1, 0, 0).getTime();
    expect(timeTicks(since, since + DAY, 800).map((t) => new Date(t).getHours())).toEqual([0, 6, 12, 18, 0]);
    expect(timeTicks(since, since + DAY, 300)).toHaveLength(3);
  });

  it.each([7, 30, 90])('labels local midnights over %i days without crowding', (days) => {
    const since = new Date(2026, 5, 1, 9, 0).getTime();
    for (const width of [220, 800]) {
      const ticks = timeTicks(since, since + days * DAY, width);
      expect(ticks.length).toBeGreaterThan(1);
      expect(ticks.length).toBeLessThanOrEqual(Math.floor(width / 70) + 1);
      expect(ticks.every((t) => new Date(t).getHours() === 0)).toBe(true);
    }
  });
});
