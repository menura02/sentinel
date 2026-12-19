import { afterEach, describe, expect, it, vi } from 'vitest';
import { check, lookupNames, newestCertificate, parseCtTime } from './tls.js';

const DAY = 864e5;
const now = Date.UTC(2026, 5, 1);
const iso = (ms) => new Date(ms).toISOString().slice(0, 19);
const entry = (notBefore, notAfter, issuer = 'C=US, O=Example CA, CN=R1') => ({
  issuer_name: issuer,
  name_value: 'example.com',
  not_before: iso(notBefore),
  not_after: iso(notAfter),
});
const jsonResponse = (data) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('lookupNames', () => {
  it('returns the host and its wildcard parent', () => {
    expect(lookupNames('https://www.example.com/path')).toEqual(['www.example.com', '*.example.com']);
    expect(lookupNames('https://example.com')).toEqual(['example.com']);
  });

  it('skips http, pages.dev, IP addresses and bad URLs', () => {
    expect(lookupNames('http://example.com')).toBeNull();
    expect(lookupNames('https://demo.pages.dev')).toBeNull();
    expect(lookupNames('https://192.0.2.1/')).toBeNull();
    expect(lookupNames('https://[::1]/')).toBeNull();
    expect(lookupNames('not a url')).toBeNull();
  });
});

describe('parseCtTime', () => {
  it('reads zone-less times as UTC', () => {
    expect(parseCtTime('2026-06-01T00:00:00')).toBe(now);
    expect(parseCtTime('2026-06-01T00:00:00Z')).toBe(now);
    expect(parseCtTime('garbage')).toBeNull();
    expect(parseCtTime(null)).toBeNull();
  });
});

describe('newestCertificate', () => {
  it('picks the most recently issued certificate that is still valid', () => {
    const cert = newestCertificate([
      entry(now - 80 * DAY, now + 10 * DAY, 'old'),
      entry(now - 5 * DAY, now + 85 * DAY, 'new'),
      entry(now - 1 * DAY, now - 1, 'expired'),
      { not_before: 'x' },
    ], now);
    expect(cert).toEqual({ notBefore: now - 5 * DAY, notAfter: now + 85 * DAY, issuer: 'new' });
    expect(newestCertificate([], now)).toBeNull();
  });
});

describe('check', () => {
  it('queries crt.sh for the host and its wildcard and reports the newest expiry', async () => {
    const fetchMock = vi.fn(async (url) => (String(url).includes('q=*.')
      ? jsonResponse([entry(now - 2 * DAY, now + 88 * DAY, 'wildcard')])
      : jsonResponse([entry(now - 60 * DAY, now + 30 * DAY, 'exact')])));
    vi.stubGlobal('fetch', fetchMock);
    const result = await check({ url: 'https://www.example.com/' }, {}, { now });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://crt.sh/?q=www.example.com&match==&exclude=expired&deduplicate=Y&output=json');
    expect(String(fetchMock.mock.calls[1][0])).toContain('q=*.example.com&');
    expect(result).toEqual({
      ok: true,
      metrics: { not_after: now + 88 * DAY, issuer: 'wildcard', days_left: 88, requests: 2, error: null, skipped: false },
      findings: [],
    });
  });

  it('warns when the certificate expires within 14 days', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse([entry(now - 76 * DAY, now + 14 * DAY)])));
    const result = await check({ url: 'https://example.com/' }, {}, { now });
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([{ type: 'ssl_expiring', days_left: 14 }]);
    expect(result.metrics.requests).toBe(1);
  });

  it('does not warn at 15 days', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse([entry(now - 75 * DAY, now + 15 * DAY)])));
    expect((await check({ url: 'https://example.com/' }, {}, { now })).findings).toEqual([]);
  });

  it('reports no_certificate when nothing valid is logged', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse([])));
    const result = await check({ url: 'https://example.com/' }, {}, { now });
    expect(result.metrics.error).toBe('no_certificate');
    expect(result.findings).toEqual([]);
  });

  it('reports ct_unavailable on errors and bad status, ct_unreadable on bad JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('net'); }));
    expect((await check({ url: 'https://example.com/' }, {}, { now })).metrics.error).toBe('ct_unavailable');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('busy', { status: 502 })));
    expect((await check({ url: 'https://example.com/' }, {}, { now })).metrics.error).toBe('ct_unavailable');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>')));
    expect((await check({ url: 'https://example.com/' }, {}, { now })).metrics.error).toBe('ct_unreadable');
  });

  it('stops after the first failed query', async () => {
    const fetchMock = vi.fn(async () => new Response('busy', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await check({ url: 'https://www.example.com/' }, {}, { now });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.metrics.requests).toBe(1);
  });

  it('makes no request for skipped sites', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const result = await check({ url: 'http://example.com/' }, {}, { now });
    expect(result.metrics.skipped).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
