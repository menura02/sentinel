import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../../test/d1.js';
import { check, interpret, listsFor, publicIPv4, queryName, REQUESTS } from './dnsbl.js';
import { listingsFromSubjects, runDnsblJob } from '../dnsbl.js';
import { renderAlert } from '../alerts/messages.js';

const DAY = 864e5;
const t0 = Date.UTC(2026, 4, 1);
const KEY = 'abcdefghijklmnopqrstuvwxyz';

/**
 * A DNS-over-HTTPS mock. Names not in the zone are NXDOMAIN.
 * @param {Record<string, { status?: number, a?: string[] }>} zone
 */
function net(zone) {
  return vi.fn(async (url) => {
    const u = new URL(url);
    if (u.hostname !== 'cloudflare-dns.com') throw new TypeError('unexpected request');
    const z = zone[u.searchParams.get('name') ?? ''] ?? { status: 3 };
    return Response.json({ Status: z.status ?? 0, Answer: (z.a ?? []).map((data) => ({ type: 1, data })) });
  });
}

describe('helpers', () => {
  it('accepts only public IPv4 addresses', () => {
    expect(publicIPv4('203.0.113.7')).toBe('203.0.113.7');
    for (const ip of ['10.0.0.1', '127.0.0.1', '192.168.1.1', '172.20.0.1', '169.254.1.1', '100.64.0.1', '0.1.2.3', '224.0.0.1', '1.2.3.256', 'x']) {
      expect(publicIPv4(ip), ip).toBeNull();
    }
  });

  it('builds reversed IP and domain query names', () => {
    const [spamcop] = listsFor({});
    expect(queryName('203.0.113.7', spamcop)).toBe('7.113.0.203.bl.spamcop.net');
    const dbl = listsFor({ SPAMHAUS_DQS_KEY: KEY }).find((l) => l.id === 'spamhaus_dbl');
    expect(queryName('shop.example', /** @type {any} */ (dbl))).toBe(`shop.example.${KEY}.dbl.dq.spamhaus.net`);
  });

  it('adds Spamhaus only with a well-formed key', () => {
    expect(listsFor({}).map((l) => l.id)).toEqual(['spamcop', 'psbl', 'mailspike']);
    expect(listsFor({ SPAMHAUS_DQS_KEY: 'short' }).map((l) => l.id)).toEqual(['spamcop', 'psbl', 'mailspike']);
    expect(listsFor({ SPAMHAUS_DQS_KEY: KEY.toUpperCase() }).map((l) => l.id)).toEqual(['spamcop', 'psbl', 'mailspike', 'spamhaus_zen', 'spamhaus_dbl']);
  });

  it('counts only listing codes as listed', () => {
    expect(interpret({ nxdomain: false, answers: [{ type: 1, data: '127.0.1.2' }] })).toBe('listed');
    expect(interpret({ nxdomain: false, answers: [{ type: 1, data: '127.0.1.255' }] })).toBe('unknown');
    expect(interpret({ nxdomain: false, answers: [{ type: 1, data: '127.0.0.1' }] })).toBe('unknown');
    expect(interpret({ nxdomain: true, answers: [] })).toBe('clean');
    expect(interpret({ nxdomain: false, answers: [] })).toBe('clean');
    expect(interpret({ nxdomain: false, answers: [{ type: 1, data: '127.0.0.2' }] })).toBe('listed');
    expect(interpret({ nxdomain: false, answers: [{ type: 1, data: '127.255.255.254' }] })).toBe('unknown');
    expect(interpret({ nxdomain: false, answers: [{ type: 1, data: '198.51.100.1' }] })).toBe('unknown');
  });
});

describe('check', () => {
  it('reports listed IPs and the domain, and which lookups were clean', async () => {
    vi.stubGlobal('fetch', net({
      'www.shop.example': { a: ['203.0.113.7', '10.0.0.1'] },
      '7.113.0.203.bl.spamcop.net': { a: ['127.0.0.2'] },
      '7.113.0.203.bl.mailspike.net': { a: ['127.255.255.254'] },
      [`7.113.0.203.${KEY}.zen.dq.spamhaus.net`]: { status: 2 },
      [`shop.example.${KEY}.dbl.dq.spamhaus.net`]: { a: ['127.0.1.255'] },
    }));
    const result = await check({ url: 'https://www.shop.example/' }, { SPAMHAUS_DQS_KEY: KEY });
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([{ kind: 'dnsbl', subject: '203.0.113.7 spamcop', severity: 'high', target: '203.0.113.7', list: 'spamcop' }]);
    expect(result.metrics.clean).not.toContain('shop.example spamhaus_dbl');
    // www. is dropped for the domain lookup; Spamhaus error codes count neither way.
    expect(result.metrics).toEqual({ checked: true, requests: 6, ips: ['203.0.113.7'], clean: ['203.0.113.7 psbl'] });
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it('reports a domain listed in Spamhaus DBL', async () => {
    vi.stubGlobal('fetch', net({ 'shop.example': { a: ['203.0.113.7'] }, [`shop.example.${KEY}.dbl.dq.spamhaus.net`]: { a: ['127.0.1.2'] } }));
    const result = await check({ url: 'https://shop.example/' }, { SPAMHAUS_DQS_KEY: KEY });
    expect(result.findings.map((f) => f.subject)).toEqual(['shop.example spamhaus_dbl']);
  });

  it('stays within its request budget', async () => {
    const zone = { 'shop.example': { a: ['203.0.113.7', '203.0.113.8', '203.0.113.9'] } };
    const fetchMock = net(zone);
    vi.stubGlobal('fetch', fetchMock);
    const result = await check({ url: 'https://shop.example/' }, { SPAMHAUS_DQS_KEY: KEY });
    expect(result.metrics.ips).toEqual(['203.0.113.7', '203.0.113.8']);
    expect(fetchMock).toHaveBeenCalledTimes(REQUESTS);
    expect(result.metrics.requests).toBe(REQUESTS);
    expect(result.ok).toBe(true);
  });

  it('checks an IP literal without an address lookup, and skips private hosts', async () => {
    const fetchMock = net({});
    vi.stubGlobal('fetch', fetchMock);
    expect((await check({ url: 'http://203.0.113.7/' }, {})).metrics).toMatchObject({ requests: 3, ips: ['203.0.113.7'] });
    expect((await check({ url: 'http://192.168.1.5/' }, {})).metrics).toMatchObject({ requests: 0, ips: [] });
  });

  it('marks the site unchecked when the address lookup fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    expect((await check({ url: 'https://shop.example/' }, {})).metrics).toEqual({ checked: false, requests: 1, ips: [], clean: [] });
  });
});

describe('runDnsblJob', () => {
  /** @type {ReturnType<typeof createTestD1>} */
  let db;
  let siteId;
  const findings = () => db.raw.prepare('SELECT subject, severity, resolved_at FROM findings WHERE kind = ?').all('dnsbl');

  beforeEach(() => {
    db = createTestD1();
    siteId = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Shop', 'https://shop.example', 0, 0)").run().lastInsertRowid);
    db.raw.prepare('INSERT INTO site_state (site_id, updated_at) VALUES (?, 0)').run(siteId);
  });

  it('alerts once on a new listing, waits a day, and resolves it when the list is clean again', async () => {
    vi.stubGlobal('fetch', net({ 'shop.example': { a: ['203.0.113.7'] }, '7.113.0.203.psbl.surriel.com': { a: ['127.0.0.2'] } }));
    const first = await runDnsblJob({ DB: db }, t0, 50);
    expect(first.requests).toBe(4);
    expect(first.alerts).toEqual([{ dedupKey: `dnsbl:${siteId}:${t0}`, type: 'dnsbl', siteId, payload: { listings: [{ target: '203.0.113.7', list: 'PSBL' }] } }]);
    expect(findings()).toEqual([{ subject: '203.0.113.7 psbl', severity: 'high', resolved_at: null }]);

    expect(await runDnsblJob({ DB: db }, t0 + DAY / 2, 50)).toEqual({ requests: 0, alerts: [] });
    expect((await runDnsblJob({ DB: db }, t0 + DAY, 50)).alerts).toEqual([]);

    vi.stubGlobal('fetch', net({ 'shop.example': { a: ['203.0.113.7'] } }));
    await runDnsblJob({ DB: db }, t0 + 2 * DAY, 50);
    expect(findings()).toEqual([{ subject: '203.0.113.7 psbl', severity: 'high', resolved_at: t0 + 2 * DAY }]);
  });

  it('does not resolve a listing when the list could not be read', async () => {
    vi.stubGlobal('fetch', net({ 'shop.example': { a: ['203.0.113.7'] }, '7.113.0.203.psbl.surriel.com': { a: ['127.0.0.2'] } }));
    await runDnsblJob({ DB: db }, t0, 50);
    vi.stubGlobal('fetch', net({ 'shop.example': { a: ['203.0.113.7'] }, '7.113.0.203.psbl.surriel.com': { status: 2 } }));
    await runDnsblJob({ DB: db }, t0 + DAY, 50);
    expect(findings()[0].resolved_at).toBeNull();
  });

  it('waits when the budget is too small', async () => {
    const fetchMock = net({});
    vi.stubGlobal('fetch', fetchMock);
    expect(await runDnsblJob({ DB: db }, t0, REQUESTS - 1)).toEqual({ requests: 0, alerts: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('dnsbl alert and listings', () => {
  it('renders the alert in both languages and names lists in the API', () => {
    const payload = { site_name: 'Shop', site_url: 'https://shop.example', listings: [{ target: '203.0.113.7', list: 'SpamCop' }] };
    expect(renderAlert('dnsbl', payload, 'tr').text).toContain('KARA LİSTEDE: Shop');
    expect(renderAlert('dnsbl', payload, 'en').text).toContain('- 203.0.113.7: SpamCop');
    expect(listingsFromSubjects(['shop.example spamhaus_dbl', '203.0.113.7 psbl'])).toEqual([
      { target: '203.0.113.7', list: 'PSBL' },
      { target: 'shop.example', list: 'Spamhaus DBL' },
    ]);
  });
});
