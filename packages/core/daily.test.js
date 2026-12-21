import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { runBrokenLinksJob, runExposedFilesJob, runHttpsRedirectJob, runSeoSpamJob, runSslJob } from './daily.js';
import { FakeHTMLRewriter } from '../../test/htmlrewriter.js';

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

    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 301, headers: { location: 'https://a.example/' } })));
    expect((await runHttpsRedirectJob({ DB: db }, t0 + 2 * DAY, 10)).alerts).toMatchObject([{ type: 'resolved', siteId: id, payload: { items: [{ kind: 'no_https_redirect' }] } }]);
    expect((await runHttpsRedirectJob({ DB: db }, t0 + 3 * DAY, 10)).alerts).toEqual([]);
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

describe('runSslJob', () => {
  const now = Date.UTC(2026, 5, 1);
  const iso = (ms) => new Date(ms).toISOString().slice(0, 19);
  const ct = (notAfter) => new Response(JSON.stringify([{ issuer_name: 'CA', not_before: iso(now - 30 * DAY), not_after: iso(notAfter) }]));
  const ssl = (id) => db.raw.prepare('SELECT ssl_checked_at AS at, ssl_not_after AS notAfter, ssl_issuer AS issuer, ssl_error AS error FROM site_state WHERE site_id = ?').get(id);

  it('stores the expiry and checks each site at most once a day', async () => {
    const id = addSite('https://example.com/');
    const fetchMock = vi.fn(async () => ct(now + 60 * DAY));
    vi.stubGlobal('fetch', fetchMock);
    expect(await runSslJob({ DB: db }, now, 10)).toEqual({ requests: 1, alerts: [] });
    expect(ssl(id)).toEqual({ at: now, notAfter: now + 60 * DAY, issuer: 'CA', error: null });
    expect(await runSslJob({ DB: db }, now + DAY - 1, 10)).toEqual({ requests: 0, alerts: [] });
    expect((await runSslJob({ DB: db }, now + DAY, 10)).requests).toBe(1);
  });

  it('alerts at 14 and at 3 days left, and reports the renewal', async () => {
    const id = addSite('https://example.com/');
    const end = now + 14 * DAY;
    vi.stubGlobal('fetch', vi.fn(async () => ct(end)));
    const { alerts } = await runSslJob({ DB: db }, now, 10);
    expect(alerts).toEqual([{ dedupKey: `ssl_expiring:${id}:${end}:soon`, type: 'ssl_expiring', siteId: id, payload: { days_left: 14, not_after: end } }]);
    // The outbox drops a key it has seen, so only a new key is a new message.
    const keys = [];
    for (let d = 1; d <= 13; d++) keys.push(...(await runSslJob({ DB: db }, now + d * DAY, 10)).alerts.map((a) => a.dedupKey));
    expect([...new Set(keys)]).toEqual([`ssl_expiring:${id}:${end}:soon`, `ssl_expiring:${id}:${end}:urgent`]);

    // An answer without a date says nothing about the renewal.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('busy', { status: 502 })));
    expect((await runSslJob({ DB: db }, now + 14 * DAY, 10)).alerts).toEqual([]);
    vi.stubGlobal('fetch', vi.fn(async () => ct(now + 100 * DAY)));
    expect((await runSslJob({ DB: db }, now + 15 * DAY, 10)).alerts).toMatchObject([{ type: 'resolved', payload: { items: [{ kind: 'ssl_expiring' }] } }]);
    expect((await runSslJob({ DB: db }, now + 16 * DAY, 10)).alerts).toEqual([]);
  });

  it('keeps the last known expiry when crt.sh fails, and retries after 6 hours', async () => {
    const id = addSite('https://example.com/');
    vi.stubGlobal('fetch', vi.fn(async () => ct(now + 60 * DAY)));
    await runSslJob({ DB: db }, now - 2 * DAY, 10);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('busy', { status: 502 })));
    await runSslJob({ DB: db }, now, 10);
    expect(ssl(id)).toEqual({ at: now, notAfter: now + 60 * DAY, issuer: 'CA', error: 'ct_unavailable' });
    expect((await runSslJob({ DB: db }, now + 6 * 36e5 - 1, 10)).requests).toBe(0);
    vi.stubGlobal('fetch', vi.fn(async () => ct(now + 59 * DAY)));
    expect((await runSslJob({ DB: db }, now + 6 * 36e5, 10)).requests).toBe(1);
    expect(ssl(id).error).toBeNull();
  });

  it('marks http sites as checked without a request', async () => {
    const id = addSite('http://example.com/');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await runSslJob({ DB: db }, now, 10)).toEqual({ requests: 0, alerts: [] });
    expect(ssl(id)).toEqual({ at: now, notAfter: null, issuer: null, error: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('waits when the budget cannot cover two lookups', async () => {
    addSite('https://www.example.com/');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await runSslJob({ DB: db }, now, 1)).toEqual({ requests: 0, alerts: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('runBrokenLinksJob', () => {
  const linkState = (id) => db.raw.prepare('SELECT links_checked_at AS at, links_checked AS checked, broken_links AS broken FROM site_state WHERE site_id = ?').get(id);
  const html = '<a href="/ok">ok</a><a href="/missing">missing</a>';

  beforeEach(() => vi.stubGlobal('HTMLRewriter', FakeHTMLRewriter));

  it('stores the scan result for one site per day and sends no alert', async () => {
    const id = addSite('https://example.com/');
    const fetchMock = vi.fn(async (url) => {
      if (url === 'https://example.com/') return new Response(html);
      return new Response(null, { status: url.endsWith('/missing') ? 404 : 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    expect(await runBrokenLinksJob({ DB: db }, t0, 30)).toEqual({ requests: 3, alerts: [] });
    expect(linkState(id)).toEqual({ at: t0, checked: 2, broken: JSON.stringify([{ url: 'https://example.com/missing', status: 404 }]) });
    expect(await runBrokenLinksJob({ DB: db }, t0 + DAY - 1, 30)).toEqual({ requests: 0, alerts: [] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('keeps the previous result when the homepage cannot be read', async () => {
    const id = addSite('https://example.com/');
    vi.stubGlobal('fetch', vi.fn(async (url) => (url === 'https://example.com/' ? new Response(html) : new Response(null, { status: 404 }))));
    await runBrokenLinksJob({ DB: db }, t0 - 2 * DAY, 30);
    const before = linkState(id);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('down'); }));
    await runBrokenLinksJob({ DB: db }, t0, 30);
    expect(linkState(id)).toEqual({ ...before, at: t0 });
  });

  it('waits when the budget cannot cover the page and one link', async () => {
    addSite('https://example.com/');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await runBrokenLinksJob({ DB: db }, t0, 2)).toEqual({ requests: 0, alerts: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('conclusive runs', () => {
  it('are noted only when the check could measure something', async () => {
    const db = createTestD1();
    const id = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('A', 'https://a.example/', 0, 0)").run().lastInsertRowid);
    db.raw.prepare('INSERT INTO site_state (site_id, updated_at) VALUES (?, 0)').run(id);
    const measured = () => db.raw.prepare('SELECT measured FROM site_state').get().measured;
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('x'); }));
    await runExposedFilesJob({ DB: db }, 1000, 50);
    await runSeoSpamJob({ DB: db }, 1000, 50);
    expect(measured()).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 404 })));
    await runExposedFilesJob({ DB: db }, 1000 + 864e5, 50);
    expect(JSON.parse(String(measured()))).toEqual({ exposed: 1000 + 864e5 });
  });
});
