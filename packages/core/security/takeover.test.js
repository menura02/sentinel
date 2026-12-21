import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../../test/d1.js';
import { check, matchService } from './takeover.js';
import { SERVICES } from './takeover-fingerprints.js';
import { runTakeoverJob } from '../takeover.js';
import { reviewCertEntry } from '../certs.js';
import { renderAlert } from '../alerts/messages.js';

const DAY = 864e5;
const t0 = Date.UTC(2026, 4, 1);

/**
 * @param {Record<string, { status?: number, cname?: string[], a?: string[] }>} zone  A lookups by name
 * @param {Record<string, { status?: number, body?: string }>} [pages]  by host
 */
function net(zone, pages = {}) {
  return vi.fn(async (url) => {
    const u = new URL(url);
    if (u.hostname === 'cloudflare-dns.com') {
      const z = zone[u.searchParams.get('name')] ?? { status: 3 };
      const answers = [...(z.cname ?? []).map((data) => ({ type: 5, data: `${data}.` })), ...(z.a ?? []).map((data) => ({ type: 1, data }))];
      return Response.json({ Status: z.status ?? 0, Answer: answers });
    }
    const p = pages[u.hostname];
    if (!p) throw new TypeError('fetch failed');
    return new Response(p.body ?? '', { status: p.status ?? 200 });
  });
}

describe('fingerprints', () => {
  it('compile and carry CNAME patterns', () => {
    for (const s of SERVICES) {
      expect(s.cname.length).toBeGreaterThan(0);
      if (!/^(NXDOMAIN|HTTP_STATUS=\d+)$/.test(s.fingerprint)) expect(() => new RegExp(s.fingerprint, 'i')).not.toThrow();
    }
  });
  it('match a CNAME by suffix', () => {
    expect(matchService(['shop.example.cdn.net', 'files.s3.amazonaws.com'])?.service).toBe('AWS/S3');
    expect(matchService(['nots3.amazonaws.com.evil.example'])).toBeNull();
  });
});

describe('takeover check', () => {
  it('flags a CNAME to a deleted S3 bucket', async () => {
    vi.stubGlobal('fetch', net(
      { 'files.shop.example': { cname: ['files.shop.example.s3.amazonaws.com'], a: ['192.0.2.1'] } },
      { 'files.shop.example': { status: 404, body: '<Error><Code>NoSuchBucket</Code><Message>The specified bucket does not exist</Message></Error>' } },
    ));
    const result = await check('files.shop.example');
    expect(result.findings).toEqual([{ kind: 'takeover', subject: 'files.shop.example', severity: 'critical', service: 'AWS/S3', cname: 'files.shop.example.s3.amazonaws.com' }]);
    expect(result.metrics.requests).toBe(2);
  });

  it('flags an Azure CNAME whose target no longer resolves', async () => {
    vi.stubGlobal('fetch', net({ 'app.shop.example': { status: 3, cname: ['shop-app.azurewebsites.net'] } }));
    const result = await check('app.shop.example');
    expect(result.findings[0]).toMatchObject({ service: 'Microsoft Azure', cname: 'shop-app.azurewebsites.net' });
    expect(result.metrics.requests).toBe(1);
  });

  it('passes a service that still serves the site and names without a known CNAME', async () => {
    vi.stubGlobal('fetch', net(
      { 'blog.shop.example': { cname: ['shop.wordpress.com'], a: ['192.0.2.2'] }, 'www.shop.example': { a: ['192.0.2.3'] } },
      { 'blog.shop.example': { body: '<html>Our blog</html>' } },
    ));
    expect((await check('blog.shop.example')).findings).toEqual([]);
    expect(await check('www.shop.example')).toEqual({ ok: true, metrics: { checked: true, cname: null, service: null, requests: 1 }, findings: [] });
  });

  it('does not judge when DNS or the page cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 502 })));
    expect((await check('x.shop.example')).metrics.checked).toBe(false);
    vi.stubGlobal('fetch', net({ 'files.shop.example': { cname: ['b.s3.amazonaws.com'] } }));
    expect((await check('files.shop.example')).metrics.checked).toBe(false);
  });
});

describe('runTakeoverJob', () => {
  /** @type {ReturnType<typeof createTestD1>} */
  let db;
  let id;
  beforeEach(() => {
    db = createTestD1();
    id = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Shop', 'https://shop.example/', 0, 0)").run().lastInsertRowid);
    for (const name of ['app.shop.example', 'www.shop.example']) {
      db.raw.prepare("INSERT INTO cert_baseline (site_id, kind, value, status, first_seen, last_seen, checked_at) VALUES (?, 'subdomain', ?, 'known', 0, 0, 0)").run(id, name);
    }
  });
  const open = () => db.raw.prepare("SELECT subject FROM findings WHERE kind = 'takeover' AND resolved_at IS NULL").all().map((r) => r.subject);
  const dangling = { 'app.shop.example': { status: 3, cname: ['shop-app.azurewebsites.net'] }, 'www.shop.example': { a: ['192.0.2.3'] } };

  it('checks each subdomain daily, alerts once and resolves when fixed', async () => {
    vi.stubGlobal('fetch', net(dangling));
    const first = await runTakeoverJob({ DB: db }, t0, 20);
    expect(first).toEqual({
      requests: 2,
      alerts: [{ dedupKey: `takeover:${id}:app.shop.example:${t0}`, type: 'takeover', siteId: id, payload: { subdomain: 'app.shop.example', service: 'Microsoft Azure', cname: 'shop-app.azurewebsites.net' } }],
    });
    expect(open()).toEqual(['app.shop.example']);
    expect(await runTakeoverJob({ DB: db }, t0 + 3600e3, 20)).toEqual({ requests: 0, alerts: [] });
    expect((await runTakeoverJob({ DB: db }, t0 + DAY, 20)).alerts).toEqual([]);

    vi.stubGlobal('fetch', net({ ...dangling, 'app.shop.example': { a: ['192.0.2.9'] } }));
    expect((await runTakeoverJob({ DB: db }, t0 + 2 * DAY, 20)).alerts).toMatchObject([{ type: 'resolved', payload: { items: [{ kind: 'takeover', subject: 'app.shop.example' }] } }]);
    expect(open()).toEqual([]);
  });

  it('spends at most its budget', async () => {
    vi.stubGlobal('fetch', net(dangling));
    expect(await runTakeoverJob({ DB: db }, t0, 3)).toEqual({ requests: 0, alerts: [] });
    expect((await runTakeoverJob({ DB: db }, t0, 4)).requests).toBe(1);
  });

  it('resolves the risk when the subdomain is removed from the list', async () => {
    vi.stubGlobal('fetch', net(dangling));
    await runTakeoverJob({ DB: db }, t0, 20);
    await reviewCertEntry(db, id, 'subdomain', 'app.shop.example', 'remove', t0 + 1);
    expect(open()).toEqual([]);
  });
});

describe('takeover message', () => {
  it('names the record in both languages', () => {
    for (const lang of ['tr', 'en']) {
      expect(renderAlert('takeover', { site_name: 'Shop', subdomain: 'app.shop.example', service: 'Microsoft Azure', cname: 'x.azurewebsites.net' }, lang).text).toContain('app.shop.example → x.azurewebsites.net');
    }
  });
});
