import { afterEach, describe, expect, it, vi } from 'vitest';
import { check, hostOf, normalizeRecord, REQUESTS } from './dns.js';

afterEach(() => vi.unstubAllGlobals());

const TYPE = { A: 1, AAAA: 28, NS: 2, MX: 15 };

/** @param {Record<string, Record<string, string[]>>} zone  name → type → values */
function net(zone, fail = new Set()) {
  return vi.fn(async (url) => {
    const u = new URL(url);
    const name = u.searchParams.get('name') ?? '';
    const type = u.searchParams.get('type') ?? '';
    if (fail.has(`${name} ${type}`)) return new Response('', { status: 500 });
    const values = zone[name]?.[type] ?? [];
    return Response.json({ Status: 0, Answer: values.map((data) => ({ type: TYPE[type], data })) });
  });
}

describe('helpers', () => {
  it('returns the host of a site, or null for IP addresses', () => {
    expect(hostOf('https://WWW.Example.com./x')).toBe('www.example.com');
    expect(hostOf('https://203.0.113.7/')).toBeNull();
    expect(hostOf('https://[2001:db8::1]/')).toBeNull();
    expect(hostOf('http://localhost/')).toBeNull();
    expect(hostOf('nope')).toBeNull();
  });

  it('normalizes NS and MX answers', () => {
    expect(normalizeRecord('NS', 'NS1.Example.NET.')).toBe('ns1.example.net');
    expect(normalizeRecord('MX', '10  MX.Example.com.')).toBe('10 mx.example.com');
    expect(normalizeRecord('A', ' 203.0.113.7 ')).toBe('203.0.113.7');
  });
});

describe('check', () => {
  it('reads A and AAAA from the host and NS and MX from the parent when the host has none', async () => {
    vi.stubGlobal('fetch', net({
      'www.example.com': { A: ['203.0.113.8', '203.0.113.7', '203.0.113.7'], AAAA: ['2001:db8::1'] },
      'example.com': { NS: ['b.ns.example.', 'a.ns.example.'], MX: ['10 mx.example.com.'] },
    }));
    const result = await check({ url: 'https://www.example.com/' });
    expect(result).toEqual({
      ok: true,
      metrics: {
        host: 'www.example.com',
        records: { A: ['203.0.113.7', '203.0.113.8'], AAAA: ['2001:db8::1'], NS: ['a.ns.example', 'b.ns.example'], MX: ['10 mx.example.com'] },
        requests: REQUESTS,
        error: null,
      },
      findings: [],
    });
  });

  it('does not ask the parent when the host has its own records', async () => {
    const fetchMock = net({ 'example.com': { A: ['203.0.113.7'], NS: ['ns.example.'], MX: ['0 .'] } });
    vi.stubGlobal('fetch', fetchMock);
    const result = await check({ url: 'https://example.com/' });
    expect(result.metrics.records).toEqual({ A: ['203.0.113.7'], AAAA: [], NS: ['ns.example'], MX: ['0 '] });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('gives no records when a lookup fails, so a resolver outage is not a change', async () => {
    vi.stubGlobal('fetch', net({ 'example.com': { A: ['203.0.113.7'] } }, new Set(['example.com NS'])));
    expect((await check({ url: 'https://example.com/' })).metrics).toEqual({ host: 'example.com', records: null, requests: 3, error: 'dns_unavailable' });
  });

  it('skips sites given by IP address', async () => {
    const fetchMock = net({});
    vi.stubGlobal('fetch', fetchMock);
    expect((await check({ url: 'http://203.0.113.7/' })).metrics).toEqual({ host: null, records: null, requests: 0, error: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
