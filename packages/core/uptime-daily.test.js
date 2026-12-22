import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { pruneChecks } from './db.js';
import { KEEP_DAYS, runUptimeDailyJob } from './uptime-daily.js';

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const t0 = Date.UTC(2026, 5, 10, 12);
let db;

const addSite = (last) => {
  const id = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Shop', 'https://shop.example/', 0, 0)").run().lastInsertRowid);
  db.raw.prepare('INSERT INTO site_state (site_id, last_check_at, updated_at) VALUES (?, ?, 0)').run(id, last);
  return id;
};
const check = (site, ts, ok) => {
  db.raw.prepare('INSERT INTO checks (site_id, ts, ok) VALUES (?, ?, ?)').run(site, ts, ok);
  db.raw.prepare('UPDATE site_state SET last_check_at = ? WHERE site_id = ?').run(ts, site);
};
const rows = () => db.raw.prepare('SELECT site_id, day, checks, failed FROM uptime_daily ORDER BY 1, 2').all().map((r) => [r.site_id, r.day, r.checks, r.failed]);
const run = (now) => runUptimeDailyJob({ DB: db }, now);

beforeEach(() => {
  db = createTestD1();
});

describe('daily uptime counts', () => {
  it('counts per UTC day, at most once an hour for a site', async () => {
    const id = addSite(t0);
    check(id, t0 - 60e3, 1);
    check(id, t0, 0);
    expect(await run(t0 + 1)).toEqual({ requests: 0, alerts: [] });
    expect(rows()).toEqual([[id, '2026-06-10', 2, 1]]);
    check(id, t0 + 10, 1);
    await run(t0 + 20);
    expect(rows()[0][2]).toBe(2);
    check(id, t0 + HOUR, 1);
    await run(t0 + HOUR + 1);
    expect(rows()).toEqual([[id, '2026-06-10', 4, 1]]);
  });

  it('completes the days since the last run after the worker was stopped', async () => {
    const id = addSite(t0);
    check(id, t0, 1);
    await run(t0);
    check(id, t0 + 11 * HOUR, 0);
    check(id, t0 + DAY, 1);
    check(id, t0 + 2 * DAY, 1);
    await run(t0 + 2 * DAY + 1);
    expect(rows()).toEqual([[id, '2026-06-10', 2, 1], [id, '2026-06-11', 1, 0], [id, '2026-06-12', 1, 0]]);
  });

  it('keeps the counts after the checks are deleted, for a little over a year', async () => {
    const id = addSite(t0);
    check(id, t0, 1);
    check(id, t0 + 1, 0);
    await run(t0 + 2);
    await pruneChecks(db, t0 + 40 * DAY);
    check(id, t0 + 40 * DAY, 1);
    await run(t0 + 40 * DAY);
    expect(rows()).toEqual([[id, '2026-06-10', 2, 1], [id, '2026-07-20', 1, 0]]);
    check(id, t0 + (KEEP_DAYS + 1) * DAY, 1);
    await run(t0 + (KEEP_DAYS + 1) * DAY);
    expect(rows().map((r) => r[1])).not.toContain('2026-06-10');
  });

  it('never lets a partly deleted day replace a complete one', async () => {
    const id = addSite(t0);
    check(id, t0, 0);
    check(id, t0 + 1, 1);
    await run(t0 + 2);
    db.raw.prepare('DELETE FROM checks WHERE ok = 0').run();
    db.raw.prepare('UPDATE site_state SET last_check_at = ?').run(t0 + HOUR + 1);
    await run(t0 + 2 * HOUR);
    expect(rows()).toEqual([[id, '2026-06-10', 2, 1]]);
  });

  it('takes the site that waited longest first', async () => {
    const [a, b] = [addSite(t0), addSite(t0)];
    check(a, t0, 1);
    check(b, t0, 1);
    await run(t0);
    await run(t0);
    expect(rows().map((r) => r[0])).toEqual([a, b]);
  });

  it('starts with the days the existing checks cover', () => {
    const id = addSite(t0);
    check(id, t0 - DAY, 0);
    check(id, t0, 1);
    check(id, t0 + 1, 1);
    const sql = readFileSync(new URL('../../migrations/0036_public_status.sql', import.meta.url), 'utf8');
    const backfill = /INSERT INTO uptime_daily[^;]*;/.exec(sql);
    db.raw.exec(String(backfill?.[0]));
    expect(rows()).toEqual([[id, '2026-06-09', 1, 1], [id, '2026-06-10', 2, 0]]);
  });
});
