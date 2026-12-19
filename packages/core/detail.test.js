import { beforeEach, describe, expect, it } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { clampOffset, getSiteDetail, UPTIME_DAYS } from './detail.js';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const now = Date.UTC(2026, 5, 30, 12, 0); // 12:00 UTC
/** @type {ReturnType<typeof createTestD1>} */
let db;
let siteId;

function addCheck(ts, ok, ms) {
  db.raw.prepare('INSERT INTO checks (site_id, ts, ok, status_code, response_ms) VALUES (?, ?, ?, ?, ?)').run(siteId, ts, ok ? 1 : 0, ok ? 200 : 503, ms);
}

beforeEach(() => {
  db = createTestD1();
  siteId = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('A', 'https://a.example/', 0, 0)").run().lastInsertRowid);
});

describe('getSiteDetail', () => {
  it('returns empty series for a site without checks', async () => {
    const d = await getSiteDetail(db, siteId, now);
    expect(d.response).toEqual([]);
    expect(d.p95_ms).toBeNull();
    expect(d.uptime_24h).toBeNull();
    expect(d.uptime_30d).toBeNull();
    expect(d.uptime).toHaveLength(UPTIME_DAYS);
    expect(d.uptime.at(-1)).toEqual({ day: '2026-06-30', checks: 0, failed: 0, uptime: null });
    expect(d.uptime[0].day).toBe('2026-06-01');
    expect(d.incidents).toEqual([]);
  });

  it('buckets the last 24 hours into 5-minute points', async () => {
    addCheck(now - 10 * MIN, true, 100);
    addCheck(now - 9 * MIN, true, 300);
    addCheck(now - 2 * MIN, false, null);
    addCheck(now - 25 * 60 * MIN, true, 999); // older than 24 hours
    const d = await getSiteDetail(db, siteId, now);
    expect(d.response).toEqual([
      { ts: now - 10 * MIN, avg_ms: 200, checks: 2, failed: 0 },
      { ts: now - 5 * MIN, avg_ms: null, checks: 1, failed: 1 },
    ]);
    expect(d.uptime_24h).toBe(66.66);
  });

  it('computes a nearest-rank p95 over answered checks', async () => {
    for (let i = 1; i <= 100; i++) addCheck(now - i * MIN, true, i * 10);
    addCheck(now - 101 * MIN, false, null);
    expect((await getSiteDetail(db, siteId, now)).p95_ms).toBe(950);
    db.raw.prepare('DELETE FROM checks').run();
    addCheck(now - MIN, true, 42);
    expect((await getSiteDetail(db, siteId, now)).p95_ms).toBe(42);
  });

  it('groups uptime by local day using the browser offset', async () => {
    // 22:30 UTC on 29 June is 01:30 on 30 June in UTC+3 (getTimezoneOffset() = -180).
    addCheck(Date.UTC(2026, 5, 29, 22, 30), false, null);
    addCheck(Date.UTC(2026, 5, 29, 20, 0), true, 100);
    const utc = await getSiteDetail(db, siteId, now, 0);
    expect(utc.uptime.at(-2)).toEqual({ day: '2026-06-29', checks: 2, failed: 1, uptime: 50 });
    const istanbul = await getSiteDetail(db, siteId, now, -180);
    expect(istanbul.uptime.at(-1)).toEqual({ day: '2026-06-30', checks: 1, failed: 1, uptime: 0 });
    expect(istanbul.uptime.at(-2)).toEqual({ day: '2026-06-29', checks: 1, failed: 0, uptime: 100 });
    expect(istanbul.uptime_30d).toBe(50);
  });

  it('lists incidents of the last 30 days, newest first, with open ones running', async () => {
    const add = (kind, opened, closed) => db.raw.prepare('INSERT INTO incidents (site_id, kind, cause, opened_at, closed_at) VALUES (?, ?, ?, ?, ?)').run(siteId, kind, 'http_503', opened, closed);
    add('down', now - 40 * DAY, now - 40 * DAY + MIN);
    add('down', now - 3 * DAY, now - 3 * DAY + 12 * MIN);
    add('keyword', now - 30 * MIN, null);
    const d = await getSiteDetail(db, siteId, now);
    expect(d.incidents.map((i) => [i.kind, i.duration_ms, i.closed_at === null])).toEqual([
      ['keyword', 30 * MIN, true],
      ['down', 12 * MIN, false],
    ]);
  });
});

describe('clampOffset', () => {
  it('accepts real offsets only', () => {
    expect(clampOffset(-180)).toBe(-180);
    expect(clampOffset('60')).toBe(60);
    expect(clampOffset('abc')).toBe(0);
    expect(clampOffset(100000)).toBe(0);
  });
});
