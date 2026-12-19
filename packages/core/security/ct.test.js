import { afterEach, describe, expect, it, vi } from 'vitest';
import { check, issuerOrg, MAX_SUBDOMAINS, parseRows, registeredDomain, subdomainsOf } from './ct.js';

afterEach(() => vi.unstubAllGlobals());

describe('registeredDomain', () => {
  it('finds the registered domain, including second-level suffixes', () => {
    expect(registeredDomain('https://www.shop.example.com/')).toBe('example.com');
    expect(registeredDomain('https://www.shop.example.com.tr/')).toBe('example.com.tr');
    expect(registeredDomain('https://example.co.uk.')).toBe('example.co.uk');
  });

  it('skips IP addresses, single labels, shared hosting and bad URLs', () => {
    for (const url of ['https://203.0.113.7/', 'https://[2001:db8::1]/', 'http://localhost/', 'https://me.pages.dev/', 'https://me.github.io/', 'not a url']) {
      expect(registeredDomain(url), url).toBeNull();
    }
  });
});

describe('issuerOrg', () => {
  it('keeps the organization, falling back to the common name', () => {
    expect(issuerOrg("C=US, O=Let's Encrypt, CN=R11")).toBe("Let's Encrypt");
    expect(issuerOrg('C=US, O="DigiCert, Inc.", CN=X')).toBe('DigiCert');
    expect(issuerOrg('CN=Some CA')).toBe('Some CA');
    expect(issuerOrg(null)).toBeNull();
  });
});

describe('subdomainsOf', () => {
  it('keeps valid names under the domain, without wildcards or the apex', () => {
    expect(subdomainsOf('*.example.com\nexample.com\nShop.Example.com.\nevil.com\nbad..example.com\n_dmarc.example.com\nnotexample.com', 'example.com'))
      .toEqual(['shop.example.com', '_dmarc.example.com']);
  });
});

describe('parseRows', () => {
  it('parses whole and cut-off answers', () => {
    expect(parseRows('')).toEqual([]);
    expect(parseRows('[{"a":1},{"a":2}]')).toEqual([{ a: 1 }, { a: 2 }]);
    expect(parseRows('[{"a":1},{"a":2},{"a":')).toEqual([{ a: 1 }, { a: 2 }]);
    expect(parseRows('{"a":1}')).toBeNull();
    expect(parseRows('<html>')).toBeNull();
  });
});

describe('check', () => {
  it('collects issuers and subdomains from crt.sh with one request', async () => {
    const fetchMock = vi.fn(async () => Response.json([
      { issuer_name: "C=US, O=Let's Encrypt, CN=R11", name_value: 'www.example.com\nexample.com' },
      { issuer_name: 'C=US, O=Google Trust Services, CN=WE1', name_value: '*.api.example.com' },
    ]));
    vi.stubGlobal('fetch', fetchMock);
    const result = await check({ url: 'https://www.example.com/' });
    expect(result).toEqual({
      ok: true,
      metrics: { domain: 'example.com', issuers: ['Google Trust Services', "Let's Encrypt"], subdomains: ['api.example.com', 'www.example.com'], requests: 1, error: null },
      findings: [],
    });
    expect(String(fetchMock.mock.calls[0][0])).toContain(`q=${encodeURIComponent('%.example.com')}`);
  });

  it('caps the subdomains kept', async () => {
    const names = Array.from({ length: MAX_SUBDOMAINS + 20 }, (_, i) => `h${i}.example.com`).join('\n');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json([{ issuer_name: 'O=CA', name_value: names }])));
    expect((await check({ url: 'https://example.com/' })).metrics.subdomains).toHaveLength(MAX_SUBDOMAINS);
  });

  it('skips plain HTTP sites and reports crt.sh failures', async () => {
    const fetchMock = vi.fn(async () => new Response('busy', { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);
    expect((await check({ url: 'http://example.com/' })).metrics).toMatchObject({ domain: null, requests: 0 });
    expect((await check({ url: 'https://example.com/' })).metrics).toMatchObject({ requests: 1, error: 'ct_unavailable', issuers: null });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    expect((await check({ url: 'https://example.com/' })).metrics.error).toBe('ct_unavailable');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>oops</html>')));
    expect((await check({ url: 'https://example.com/' })).metrics.error).toBe('ct_unreadable');
  });
});
