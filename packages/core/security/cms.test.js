import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../../test/d1.js';
import { check, compareVersions, LATEST_URL, wordpressVersion } from './cms.js';
import { runCmsJob } from '../cms.js';
import { renderAlert } from '../alerts/messages.js';
import { listSites } from '../sites.js';

const DAY = 864e5;
const t0 = Date.UTC(2026, 6, 1);
const wp = (v) => `<!doctype html><html><head><meta name="generator" content="WordPress ${v}" /></head><body>Hi</body></html>`;

/** @param {{ page?: string | number, latest?: string | number }} answers */
function net(answers) {
  return vi.fn(async (url) => {
    if (url === LATEST_URL) {
      if (typeof answers.latest === 'number') return new Response('', { status: answers.latest });
      return Response.json({ offers: [{ response: 'upgrade', current: answers.latest, version: answers.latest }] });
    }
    if (typeof answers.page === 'number') return new Response('', { status: answers.page });
    return new Response(answers.page ?? '<html></html>', { headers: { 'Content-Type': 'text/html' } });
  });
}

describe('version helpers', () => {
  it('reads the generator meta tag in either attribute order', () => {
    expect(wordpressVersion(wp('6.4.2'))).toBe('6.4.2');
    expect(wordpressVersion("<meta content='WordPress 6.5' name='generator'>")).toBe('6.5');
    expect(wordpressVersion('<meta name="generator" content="Hugo 0.120">')).toBeNull();
    expect(wordpressVersion('<p>WordPress 6.1</p>')).toBeNull();
  });
  it('compares versions numerically', () => {
    expect(compareVersions('6.4.2', '6.10')).toBeLessThan(0);
    expect(compareVersions('6.7', '6.7.0')).toBe(0);
    expect(compareVersions('6.8', '6.7.1')).toBeGreaterThan(0);
  });
});

describe('cms check', () => {
  it('flags a WordPress site behind the latest release', async () => {
    vi.stubGlobal('fetch', net({ page: wp('6.4.2'), latest: '6.7.1' }));
    expect(await check({ url: 'https://shop.example/' })).toEqual({
      ok: false,
      metrics: { checked: true, cms: 'WordPress', version: '6.4.2', latest: '6.7.1', requests: 2 },
      findings: [{ kind: 'outdated_cms', subject: 'WordPress', severity: 'high' }],
    });
  });
  it('does not judge a site that hides its version', async () => {
    const fetchMock = net({ page: '<html><body>Shop</body></html>', latest: '6.7.1' });
    vi.stubGlobal('fetch', fetchMock);
    expect((await check({ url: 'https://shop.example/' })).findings).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('runCmsJob', () => {
  /** @type {ReturnType<typeof createTestD1>} */
  let db;
  let ids;
  beforeEach(() => {
    db = createTestD1();
    ids = ['https://a.example/', 'https://b.example/'].map((url) => {
      const id = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('S', ?, 0, 0)").run(url).lastInsertRowid);
      db.raw.prepare('INSERT INTO site_state (site_id, updated_at) VALUES (?, 0)').run(id);
      return id;
    });
  });
  const open = () => db.raw.prepare("SELECT site_id FROM findings WHERE kind = 'outdated_cms' AND resolved_at IS NULL").all().map((r) => r.site_id);

  it('alerts once, caches the latest release for a day and resolves after an update', async () => {
    let fetchMock = net({ page: wp('6.4.2'), latest: '6.7.1' });
    vi.stubGlobal('fetch', fetchMock);
    const first = await runCmsJob({ DB: db }, t0, 10);
    expect(first).toEqual({ requests: 2, alerts: [{ dedupKey: `outdated_cms:${ids[0]}:${t0}`, type: 'outdated_cms', siteId: ids[0], payload: { cms: 'WordPress', version: '6.4.2', latest: '6.7.1' } }] });
    // the second site uses the cached release
    expect((await runCmsJob({ DB: db }, t0 + 60_000, 10)).requests).toBe(1);
    expect(fetchMock.mock.calls.filter((c) => c[0] === LATEST_URL)).toHaveLength(1);
    expect(open()).toEqual(ids);
    const sites = await listSites(db);
    expect(sites[0].cms).toEqual({ name: 'WordPress', version: '6.4.2', latest: '6.7.1', outdated: true });

    vi.stubGlobal('fetch', net({ page: wp('6.7.1'), latest: '6.7.1' }));
    expect((await runCmsJob({ DB: db }, t0 + DAY, 10)).alerts).toMatchObject([{ type: 'resolved', siteId: ids[0], payload: { items: [{ kind: 'outdated_cms', subject: 'WordPress' }] } }]);
    expect(open()).toEqual([ids[1]]);
  });

  it('keeps the state when the page or the API fails', async () => {
    vi.stubGlobal('fetch', net({ page: wp('6.4.2'), latest: 503 }));
    await runCmsJob({ DB: db }, t0, 10);
    expect(open()).toEqual([]);
    vi.stubGlobal('fetch', net({ page: 500, latest: '6.7.1' }));
    expect((await runCmsJob({ DB: db }, t0, 10)).alerts).toEqual([]);
    expect(await runCmsJob({ DB: db }, t0, 2)).toEqual({ requests: 0, alerts: [] });
  });
});

describe('outdated_cms message', () => {
  it('names both versions in both languages', () => {
    expect(renderAlert('outdated_cms', { site_name: 'S', cms: 'WordPress', version: '6.4.2', latest: '6.7.1' }, 'tr').text).toContain('WordPress 6.4.2 kullanılıyor, son sürüm 6.7.1.');
    expect(renderAlert('outdated_cms', { site_name: 'S', cms: 'WordPress', version: '6.4.2', latest: '6.7.1' }, 'en').text).toContain('latest release is 6.7.1');
  });
});
