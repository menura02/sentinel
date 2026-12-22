import { beforeEach, describe, expect, it } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { getPublicSite, MAX_PUBLIC_SITES, PUBLIC_DAYS, readPublicStatus, REFRESH_MS, runPublicStatusJob, setPublicSite, STALE_MS, validatePublicInput } from './public-status.js';
import { deleteSite, updateSite } from './sites.js';

const DAY = 864e5;
const t0 = Date.UTC(2026, 5, 10, 12);
let db;

const addSite = (name, status = 'UP') => {
  const id = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES (?, 'https://secret-host.example/path', 0, 0)").run(name).lastInsertRowid);
  db.raw.prepare('INSERT INTO site_state (site_id, status, last_check_at, updated_at) VALUES (?, ?, ?, 0)').run(id, status, t0);
  return id;
};
const show = (id, over = {}, now = t0) => setPublicSite(db, id, { enabled: true, label: null, position: 0, ...over }, now);
const read = (now = t0) => readPublicStatus(db, now);
const tick = (now) => runPublicStatusJob({ DB: db }, now);
const updatedAt = () => db.raw.prepare('SELECT updated_at FROM public_snapshot').get()?.updated_at;

beforeEach(() => {
  db = createTestD1();
});

describe('public status summary', () => {
  it('shows no site until one is switched on', async () => {
    addSite('Shop');
    await tick(t0);
    expect(await read()).toEqual({ updated_at: null, stale: false, from: null, sites: [] });
  });

  it('holds only names, states, uptime and outage times', async () => {
    const id = addSite('Shop', 'DOWN');
    const other = addSite('Private site');
    db.raw.prepare("INSERT INTO uptime_daily VALUES (?, '2026-06-10', 200, 1), (?, '2026-06-09', 100, 0), (?, '2026-03-12', 100, 100)").run(id, id, id);
    db.raw.prepare("INSERT INTO incidents (site_id, kind, cause, opened_at, closed_at) VALUES (?, 'down', 'http_503', ?, ?), (?, 'down', 'private_address', ?, NULL), (?, 'keyword', 'missing', ?, NULL), (?, 'down', 'old', ?, ?)")
      .run(id, t0 - 5 * DAY, t0 - 4 * DAY, id, t0 - 1000, id, t0 - 1000, id, t0 - 200 * DAY, t0 - 199 * DAY);
    db.raw.prepare("INSERT INTO incidents (site_id, kind, cause, opened_at) VALUES (?, 'down', 'timeout', ?)").run(other, t0);
    db.raw.prepare("INSERT INTO findings (site_id, kind, subject, severity, first_seen, last_seen) VALUES (?, 'exposed_file', '/.env', 'critical', 0, 0)").run(id);
    db.raw.prepare("INSERT INTO security_incidents (site_id, kind, subject, severity, opened_at) VALUES (?, 'exposed_file', '/.env', 'critical', ?)").run(id, t0);
    db.raw.prepare("INSERT INTO scores (site_id, day, grade, points, issues) VALUES (?, '2026-06-10', 'F', 10, '[]')").run(id);
    await show(id);

    const status = await read();
    expect(status).toMatchObject({ updated_at: t0, stale: false, from: '2026-03-13' });
    expect(status.sites).toHaveLength(1);
    const { days, ...site } = status.sites[0];
    // Exact: a new field in the public answer has to be added here on purpose.
    expect(site).toEqual({
      name: 'Shop', status: 'DOWN', uptime: 99.66,
      outages: [{ opened_at: t0 - 1000, closed_at: null }, { opened_at: t0 - 5 * DAY, closed_at: t0 - 4 * DAY }],
    });
    expect(days).toHaveLength(PUBLIC_DAYS);
    expect(days.slice(-3)).toEqual([null, 100, 99.5]);
    expect(days[0]).toBeNull();
    const stored = String(db.raw.prepare('SELECT data FROM public_snapshot').get().data);
    expect(stored).not.toMatch(/secret-host|http_503|private_address|timeout|\.env|exposed|grade|critical|Private site/);
  });

  it('uses the chosen name and order, and shows maintenance and pause', async () => {
    const [a, b, c] = [addSite('Internal name'), addSite('B'), addSite('C')];
    db.raw.prepare('UPDATE sites SET maintenance = 1 WHERE id = ?').run(b);
    db.raw.prepare('UPDATE sites SET active = 0 WHERE id = ?').run(c);
    await show(a, { label: 'Shop', position: 2 });
    await show(b, { position: 1 });
    await show(c, { position: 0 });
    expect((await read()).sites.map((s) => [s.name, s.status])).toEqual([['C', 'PAUSED'], ['B', 'MAINTENANCE'], ['Shop', 'UP']]);
    expect(await getPublicSite(db, a)).toEqual({ enabled: true, label: 'Shop', position: 2 });
  });

  it('takes a site off the page at once', async () => {
    const id = addSite('Shop');
    await show(id);
    expect(await show(id, { enabled: false }, t0 + 1)).toBe('ok');
    expect((await read()).sites).toEqual([]);
    expect(await getPublicSite(db, id)).toEqual({ enabled: false, label: null, position: 0 });
    await tick(t0 + REFRESH_MS * 3);
    expect(updatedAt()).toBe(t0 + 1);
    expect((await read(t0 + DAY)).stale).toBe(false);
  });

  it('is written every five minutes, and at once after an outage, a change or a deletion', async () => {
    const id = addSite('Shop');
    await show(id);
    await tick(t0 + 60e3);
    expect(updatedAt()).toBe(t0);
    await tick(t0 + REFRESH_MS);
    expect(updatedAt()).toBe(t0 + REFRESH_MS);

    let now = t0 + REFRESH_MS + 60e3;
    db.raw.prepare("INSERT INTO incidents (site_id, kind, opened_at) VALUES (?, 'down', ?)").run(id, now - 5);
    db.raw.prepare("UPDATE site_state SET status = 'DOWN'").run();
    await tick(now);
    expect((await read(now)).sites[0]).toMatchObject({ status: 'DOWN', outages: [{ closed_at: null }] });

    now += 60e3;
    db.raw.prepare('UPDATE incidents SET closed_at = ?').run(now - 5);
    await tick(now);
    expect((await read(now)).sites[0].outages[0].closed_at).toBe(now - 5);

    now += 60e3;
    await updateSite(db, id, { name: 'Shop 2' }, now - 5);
    await tick(now);
    expect((await read(now)).sites[0].name).toBe('Shop 2');

    now += 60e3;
    await deleteSite(db, id);
    await tick(now);
    expect((await read(now)).sites).toEqual([]);
  });

  it('says so when the worker has stopped', async () => {
    await show(addSite('Shop'));
    expect((await read(t0 + STALE_MS)).stale).toBe(false);
    expect((await read(t0 + STALE_MS + 1)).stale).toBe(true);
  });

  it('refuses unknown sites, too many sites and invalid input', async () => {
    expect(await show(99)).toBe('not_found');
    expect(await getPublicSite(db, 99)).toBeNull();
    const ids = Array.from({ length: MAX_PUBLIC_SITES + 1 }, (_, i) => addSite(`S${i}`));
    for (const id of ids.slice(0, -1)) expect(await show(id)).toBe('ok');
    expect(await show(ids.at(-1))).toBe('too_many');
    expect(await show(ids[0], { label: 'Again' })).toBe('ok');

    expect(validatePublicInput({ enabled: true, label: ' Shop ', position: 3 })).toEqual({ ok: true, value: { enabled: true, label: 'Shop', position: 3 } });
    expect(validatePublicInput({ enabled: false })).toEqual({ ok: true, value: { enabled: false, label: null, position: 0 } });
    expect(validatePublicInput({ enabled: 'yes', label: 'x'.repeat(101), position: 1000 })).toEqual({
      ok: false, errors: { enabled: 'invalid', public_label: 'too_long', public_position: 'invalid' },
    });
    expect(validatePublicInput({ enabled: true, label: 5, position: 1.5 })).toMatchObject({ ok: false, errors: { public_label: 'invalid' } });
  });
});
