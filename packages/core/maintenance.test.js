import { beforeEach, describe, expect, it } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { createWindow, currentOccurrence, DAY, deleteWindow, listWindows, pruneWindows, validateWindowInput, windowOpenSql } from './maintenance.js';
import { getSite, listSites } from './sites.js';
import { listCustomerSites } from './customer-view.js';

const HOUR = 60 * 60 * 1000;
const t0 = Date.UTC(2026, 5, 7, 3); // a Sunday, 03:00 UTC

describe('validateWindowInput', () => {
  const base = { site_id: 1, starts_at: t0, ends_at: t0 + HOUR };

  it('accepts a one-off, a daily and a weekly window', () => {
    expect(validateWindowInput(base, t0 - DAY)).toEqual({ ok: true, value: { site_id: 1, starts_at: t0, ends_at: t0 + HOUR, repeat_ms: 0, note: null } });
    expect(validateWindowInput({ ...base, repeat: 'daily', note: ' backups ' }, t0)).toMatchObject({ ok: true, value: { repeat_ms: DAY, note: 'backups' } });
    expect(validateWindowInput({ ...base, site_id: null, repeat: 'weekly' }, t0)).toMatchObject({ ok: true, value: { site_id: null, repeat_ms: 7 * DAY } });
  });

  it('rejects bad times, repeats and notes', () => {
    expect(validateWindowInput({ site_id: 'x', repeat: 'hourly', note: 'a'.repeat(201) }, t0)).toEqual({
      ok: false,
      errors: { site_id: 'invalid', starts_at: 'required', ends_at: 'required', repeat: 'invalid', note: 'too_long' },
    });
    expect(validateWindowInput({ ...base, ends_at: t0 }, t0).errors).toEqual({ ends_at: 'before_start' });
    expect(validateWindowInput({ ...base, ends_at: t0 + DAY, repeat: 'daily' }, t0).errors).toEqual({ ends_at: 'too_long_daily' });
    expect(validateWindowInput({ ...base, ends_at: t0 + 7 * DAY, repeat: 'weekly' }, t0).errors).toEqual({ ends_at: 'too_long_weekly' });
    expect(validateWindowInput({ ...base, ends_at: t0 + 31 * DAY }, t0).errors).toEqual({ ends_at: 'too_long' });
    expect(validateWindowInput(base, t0 + 2 * HOUR).errors).toEqual({ ends_at: 'in_past' });
  });

  it('allows a repeating window that started in the past', () => {
    expect(validateWindowInput({ ...base, repeat: 'daily' }, t0 + 10 * DAY).ok).toBe(true);
  });
});

describe('currentOccurrence', () => {
  const once = { starts_at: t0, ends_at: t0 + HOUR, repeat_ms: 0 };
  const weekly = { ...once, repeat_ms: 7 * DAY };

  it('follows a one-off window from upcoming to open to ended', () => {
    expect(currentOccurrence(once, t0 - 1)).toEqual({ start: t0, end: t0 + HOUR, open: false });
    expect(currentOccurrence(once, t0)).toEqual({ start: t0, end: t0 + HOUR, open: true });
    expect(currentOccurrence(once, t0 + HOUR)).toBeNull();
  });

  it('finds the open or next occurrence of a repeating window', () => {
    expect(currentOccurrence(weekly, t0 + 14 * DAY + 30 * 60 * 1000)).toEqual({ start: t0 + 14 * DAY, end: t0 + 14 * DAY + HOUR, open: true });
    expect(currentOccurrence(weekly, t0 + 15 * DAY)).toEqual({ start: t0 + 21 * DAY, end: t0 + 21 * DAY + HOUR, open: false });
  });

  it('agrees with the SQL expression', () => {
    const db = createTestD1();
    const site = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Shop', 'https://shop.example', 0, 0)").run().lastInsertRowid);
    db.raw.prepare('INSERT INTO maintenance_windows (site_id, starts_at, ends_at, repeat_ms, created_at) VALUES (?, ?, ?, ?, 0)').run(site, weekly.starts_at, weekly.ends_at, weekly.repeat_ms);
    const sql = db.raw.prepare(`SELECT ${windowOpenSql('s', '?1')} AS open FROM sites s`);
    for (const now of [t0 - 1, t0, t0 + HOUR - 1, t0 + HOUR, t0 + 3 * DAY, t0 + 7 * DAY, t0 + 7 * DAY + HOUR, t0 + 70 * DAY + 1]) {
      expect(sql.get(now).open === 1, String(now - t0)).toBe(currentOccurrence(weekly, now)?.open ?? false);
    }
  });
});

describe('maintenance windows in the database', () => {
  /** @type {ReturnType<typeof createTestD1>} */
  let db;
  let shop;
  let blog;

  beforeEach(() => {
    db = createTestD1();
    const add = (name) => Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES (?, 'https://x.example', 0, 0)").run(name).lastInsertRowid);
    shop = add('Shop');
    blog = add('Blog');
  });

  it('creates, lists and deletes windows, open ones first', async () => {
    const later = await createWindow(db, { site_id: shop, starts_at: t0 + DAY, ends_at: t0 + DAY + HOUR, repeat_ms: 0, note: null }, t0);
    const open = await createWindow(db, { site_id: null, starts_at: t0 - HOUR, ends_at: t0 + HOUR, repeat_ms: DAY, note: 'backups' }, t0);
    expect(open).toMatchObject({ site_id: null, site_name: null, repeat: 'daily', note: 'backups', open: true, next_start: t0 - HOUR, ended: false });
    expect(later).toMatchObject({ site_name: 'Shop', repeat: 'none', open: false, next_start: t0 + DAY });
    expect((await listWindows(db, t0)).map((w) => w.id)).toEqual([open?.id, later?.id]);
    expect(await createWindow(db, { site_id: 999, starts_at: t0, ends_at: t0 + HOUR, repeat_ms: 0, note: null }, t0)).toBeNull();
    expect(await deleteWindow(db, Number(later?.id))).toBe(true);
    expect(await deleteWindow(db, Number(later?.id))).toBe(false);
  });

  it('shows a site under an open window as in maintenance, in the panel and on the status page', async () => {
    await createWindow(db, { site_id: shop, starts_at: t0, ends_at: t0 + HOUR, repeat_ms: 0, note: null }, t0);
    const sites = await listSites(db, t0 + 1);
    expect(sites.find((s) => s.id === shop)).toMatchObject({ maintenance: false, maintenance_window: true, status: 'MAINTENANCE' });
    expect(sites.find((s) => s.id === blog)).toMatchObject({ maintenance_window: false, status: 'UNKNOWN' });
    expect(await getSite(db, shop, t0 + HOUR)).toMatchObject({ maintenance_window: false, status: 'UNKNOWN' });

    const customer = Number(db.raw.prepare("INSERT INTO customers (label, email_hash, email_hint, created_at) VALUES ('Client', ?, 'a***@x.example', 0)").run('a'.repeat(64)).lastInsertRowid);
    db.raw.prepare('INSERT INTO site_customers (site_id, customer_id) VALUES (?, ?)').run(shop, customer);
    expect((await listCustomerSites(db, customer, t0 + 1))[0].status).toBe('MAINTENANCE');
  });

  it('prunes one-off windows that ended long ago, never repeating ones', async () => {
    await createWindow(db, { site_id: shop, starts_at: t0, ends_at: t0 + HOUR, repeat_ms: 0, note: null }, t0);
    await createWindow(db, { site_id: shop, starts_at: t0, ends_at: t0 + HOUR, repeat_ms: DAY, note: null }, t0);
    expect(await pruneWindows(db, t0 + 10 * DAY)).toBe(0);
    expect(await pruneWindows(db, t0 + 31 * DAY)).toBe(1);
    expect(await listWindows(db, t0 + 31 * DAY)).toHaveLength(1);
  });
});
