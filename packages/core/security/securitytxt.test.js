import { afterEach, describe, expect, it, vi } from 'vitest';
import { check, evaluate } from './securitytxt.js';

afterEach(() => vi.unstubAllGlobals());

const now = Date.UTC(2026, 5, 1);
const FILE = 'Contact: mailto:security@example.com\nExpires: 2027-01-01T00:00:00Z\n';

describe('evaluate', () => {
  it('needs a Contact line and checks Expires', () => {
    expect(evaluate(FILE, now)).toBe('ok');
    expect(evaluate('contact: https://example.com/report', now)).toBe('ok');
    expect(evaluate('Contact: mailto:a@example.com\nExpires: 2026-01-01T00:00:00Z', now)).toBe('expired');
    expect(evaluate('Contact: mailto:a@example.com\nExpires: someday', now)).toBe('ok');
    expect(evaluate('Policy: https://example.com/policy', now)).toBeNull();
    expect(evaluate('<!doctype html><p>Contact: us</p>', now)).toBeNull();
  });
});

describe('check', () => {
  it('finds the file at the well-known path with one request', async () => {
    const fetchMock = vi.fn(async () => new Response(FILE));
    vi.stubGlobal('fetch', fetchMock);
    expect(await check({ url: 'https://example.com/shop?x=1' }, {}, { now })).toEqual({ ok: true, metrics: { security_txt: 'ok', requests: 1 }, findings: [] });
    expect(fetchMock.mock.calls[0][0]).toBe('https://example.com/.well-known/security.txt');
  });

  it('falls back to /security.txt and reports an expired file', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) =>
      String(url).endsWith('/.well-known/security.txt') ? new Response('nope', { status: 404 }) : new Response('Contact: mailto:a@example.com\nExpires: 2020-01-01T00:00:00Z')));
    expect(await check({ url: 'https://example.com/' }, {}, { now })).toEqual({ ok: false, metrics: { security_txt: 'expired', requests: 2 }, findings: [] });
  });

  it('treats an HTML page served for every path as missing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html><body>Not found</body></html>')));
    expect((await check({ url: 'https://example.com/' }, {}, { now })).metrics).toEqual({ security_txt: 'missing', requests: 2 });
  });

  it('gives no answer when the site cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    expect(await check({ url: 'https://example.com/' }, {}, { now })).toEqual({ ok: true, metrics: { security_txt: null, requests: 2 }, findings: [] });
  });
});
