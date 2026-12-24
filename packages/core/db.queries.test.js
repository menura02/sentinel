import { beforeEach, describe, expect, it } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { listDueSites, nextCheckAt, PRUNE_EXTRA, pruneChecks, saveCheckResults } from './db.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const t0 = Date.UTC(2026, 0, 1, 12, 0, 0);

/** @type {ReturnType<typeof createTestD1>} */
let db;

function addSite({ name = 'Example', url = 'https://example.com', interval = 5, active = 1, maintenance = 0 } = {}) {
  return Number(
    db.raw
      .prepare('INSERT INTO sites (name, url, interval_min, active, maintenance, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(name, url, interval, active, maintenance, t0, t0).lastInsertRowid,
  );
}

function setNext(siteId, next) {
  db.raw.prepare('INSERT INTO site_state (site_id, next_check_at, updated_at) VALUES (?, ?, ?)').run(siteId, next, t0);
}

const row = (siteId, overrides = {}) => ({
  siteId, intervalMin: 5, ok: true, statusCode: 200, responseMs: 120, retried: false, error: null, ...overrides,
});

beforeEach(() => {
  db = createTestD1();
});

describe('nextCheckAt', () => {
  it('adds the interval to the start of the tick minute', () => {
    expect(nextCheckAt(5, t0 + 42_000)).toBe(t0 + 5 * MINUTE);
    expect(nextCheckAt(1, t0)).toBe(t0 + MINUTE);
    expect(nextCheckAt(60, t0 + 59_999)).toBe(t0 + 60 * MINUTE);
  });
});

describe('listDueSites', () => {
  it('returns never-checked and overdue sites, but not future ones', async () => {
    const fresh = addSite({ name: 'fresh' });
    const overdue = addSite({ name: 'overdue' });
    const exact = addSite({ name: 'exact' });
    const later = addSite({ name: 'later' });
    setNext(overdue, t0 - MINUTE);
    setNext(exact, t0);
    setNext(later, t0 + MINUTE);

    const ids = (await listDueSites(db, t0, 10)).map((s) => s.id);
    expect(ids).toEqual([fresh, overdue, exact]);
  });

  it('skips paused sites and keeps sites in maintenance', async () => {
    addSite({ active: 0 });
    const maint = addSite({ maintenance: 1 });
    expect((await listDueSites(db, t0, 10)).map((s) => s.id)).toEqual([maint]);
  });

  it('caps the number of sites and serves the most overdue first', async () => {
    const a = addSite();
    const b = addSite();
    const c = addSite();
    setNext(a, t0 - MINUTE);
    setNext(b, t0 - 10 * MINUTE);
    setNext(c, t0 - 5 * MINUTE);
    expect((await listDueSites(db, t0, 2)).map((s) => s.id)).toEqual([b, c]);
  });

  it('returns the fields a check needs', async () => {
    addSite({ url: 'https://a.example', interval: 15 });
    const [site] = await listDueSites(db, t0, 1);
    expect(site).toMatchObject({ url: 'https://a.example', interval_min: 15, keyword: null, maintenance: 0 });
  });
});

describe('saveCheckResults', () => {
  it('stores a check row and creates the state row', async () => {
    const id = addSite();
    await saveCheckResults(db, [row(id)], t0, t0 + 900);

    expect(db.raw.prepare('SELECT site_id, ts, ok, status_code, response_ms, retried, error FROM checks').all()).toEqual([
      { site_id: id, ts: t0 + 900, ok: 1, status_code: 200, response_ms: 120, retried: 0, error: null },
    ]);
    const state = db.raw.prepare('SELECT * FROM site_state WHERE site_id = ?').get(id);
    expect(state).toMatchObject({
      status: 'UNKNOWN', last_check_at: t0 + 900, next_check_at: t0 + 5 * MINUTE,
      last_status_code: 200, last_response_ms: 120, last_error: null,
    });
  });

  it('updates an existing state row with the latest result', async () => {
    const id = addSite();
    await saveCheckResults(db, [row(id)], t0, t0);
    await saveCheckResults(db, [row(id, { ok: false, statusCode: null, responseMs: 10_000, error: 'timeout', intervalMin: 1 })], t0 + 5 * MINUTE, t0 + 5 * MINUTE + 10_000);

    const state = db.raw.prepare('SELECT * FROM site_state WHERE site_id = ?').get(id);
    expect(state).toMatchObject({ last_status_code: null, last_error: 'timeout', next_check_at: t0 + 6 * MINUTE });
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM checks').get().n).toBe(2);
  });

  it('makes a checked site not due again until its interval passes', async () => {
    const id = addSite({ interval: 15 });
    await saveCheckResults(db, [row(id, { intervalMin: 15 })], t0, t0);
    expect(await listDueSites(db, t0 + 14 * MINUTE, 10)).toEqual([]);
    expect((await listDueSites(db, t0 + 15 * MINUTE, 10)).map((s) => s.id)).toEqual([id]);
  });

  it('does nothing for an empty list', async () => {
    await expect(saveCheckResults(db, [], t0, t0)).resolves.toBeUndefined();
  });
});

describe('pruneChecks', () => {
  it('deletes checks older than the retention setting', async () => {
    const id = addSite();
    const insert = db.raw.prepare('INSERT INTO checks (site_id, ts, ok) VALUES (?, ?, 1)');
    insert.run(id, t0 - 31 * DAY);
    insert.run(id, t0 - 29 * DAY);
    expect(await pruneChecks(db, t0)).toBe(1);

    db.raw.prepare("UPDATE settings SET value = '7' WHERE key = 'checks_retention_days'").run();
    expect(await pruneChecks(db, t0)).toBe(1);
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM checks').get().n).toBe(0);
  });

  it('deletes a large backlog in portions, oldest first, and faster than new rows arrive', async () => {
    const id = addSite();
    const insert = db.raw.prepare('INSERT INTO checks (site_id, ts, ok) VALUES (?, ?, 1)');
    for (let i = 0; i < PRUNE_EXTRA + 100; i++) insert.run(id, t0 - 40 * DAY + i);
    for (let i = 0; i < 20; i++) insert.run(id, t0 - i * MINUTE);
    expect(await pruneChecks(db, t0)).toBe(PRUNE_EXTRA + 40);
    expect(db.raw.prepare('SELECT MIN(ts) AS ts FROM checks').get().ts).toBe(t0 - 40 * DAY + PRUNE_EXTRA + 40);
    expect(await pruneChecks(db, t0)).toBe(60);
    expect(await pruneChecks(db, t0)).toBe(0);
  });

  it('falls back to 30 days when the setting is invalid', async () => {
    const id = addSite();
    db.raw.prepare('INSERT INTO checks (site_id, ts, ok) VALUES (?, ?, 1)').run(id, t0 - 29 * DAY);
    db.raw.prepare("UPDATE settings SET value = 'abc' WHERE key = 'checks_retention_days'").run();
    expect(await pruneChecks(db, t0)).toBe(0);
  });
});
