import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { runHttpsRedirectJob } from './daily.js';

const DAY = 864e5;
const t0 = Date.UTC(2026, 0, 2);
/** @type {ReturnType<typeof createTestD1>} */
let db;

function addSite(url, checkedAt = null, ok = null, active = 1) {
  const id = Number(db.raw.prepare('INSERT INTO sites (name, url, active, created_at, updated_at) VALUES (?, ?, ?, 0, 0)').run(url, url, active).lastInsertRowid);
  db.raw.prepare('INSERT INTO site_state (site_id, https_checked_at, https_redirect_ok, updated_at) VALUES (?, ?, ?, 0)').run(id, checkedAt, ok);
  return id;
}
const state = (id) => db.raw.prepare('SELECT https_checked_at AS at, https_redirect_ok AS ok FROM site_state WHERE site_id = ?').get(id);

beforeEach(() => {
  db = createTestD1();
});

describe('runHttpsRedirectJob', () => {
  it('checks one site per run, the one that waited longest, at most once a day', async () => {
    const recent = addSite('https://recent.example/', t0 - DAY / 2, 1);
    const old = addSite('https://old.example/', t0 - 3 * DAY, 1);
    const never = addSite('https://never.example/');
    const fetchMock = vi.fn(async () => new Response(null, { status: 301, headers: { location: 'https://x.example/' } }));
    vi.stubGlobal('fetch', fetchMock);

    expect(await runHttpsRedirectJob({ DB: db }, t0, 10)).toEqual({ requests: 1, alerts: [] });
    expect(state(never)).toEqual({ at: t0, ok: 1 });
    await runHttpsRedirectJob({ DB: db }, t0, 10);
    expect(state(old)).toEqual({ at: t0, ok: 1 });
    expect(await runHttpsRedirectJob({ DB: db }, t0, 10)).toEqual({ requests: 0, alerts: [] });
    expect(state(recent).at).toBe(t0 - DAY / 2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('alerts when the redirect goes missing, but not every day after', async () => {
    const id = addSite('https://a.example/', null, 1);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('plain http')));
    const first = await runHttpsRedirectJob({ DB: db }, t0, 10);
    expect(first.alerts).toEqual([{ dedupKey: `no_https_redirect:${id}:${t0}`, type: 'no_https_redirect', siteId: id, payload: { error: 'no_redirect_200' } }]);
    expect(state(id).ok).toBe(0);
    expect((await runHttpsRedirectJob({ DB: db }, t0 + DAY, 10)).alerts).toEqual([]);
  });

  it('keeps the last result when the request fails', async () => {
    const id = addSite('https://a.example/', null, 1);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('x'); }));
    await runHttpsRedirectJob({ DB: db }, t0, 10);
    expect(state(id)).toEqual({ at: t0, ok: 1 });
  });

  it('does nothing without enough budget or for paused sites', async () => {
    addSite('https://paused.example/', null, null, 0);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await runHttpsRedirectJob({ DB: db }, t0, 2)).toEqual({ requests: 0, alerts: [] });
    expect(await runHttpsRedirectJob({ DB: db }, t0, 10)).toEqual({ requests: 0, alerts: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
