import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHTMLRewriter } from '../../../test/htmlrewriter.js';
import { check, extractScriptDomains, hostOf } from './scripts.js';

const site = { url: 'https://shop.example/' };
const page = (body, { status = 200, type = 'text/html; charset=utf-8', finalUrl = null } = {}) => ({
  status, responseMs: 10, fetchError: null, headers: new Headers(type ? { 'content-type': type } : {}), body, finalUrl,
});
const html = `
  <script src="/app.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/x.js" defer></script>
  <script>inline()</script>
  <SCRIPT SRC='//www.googletagmanager.com/gtag/js?id=G-1'></SCRIPT>
  <iframe src="https://www.youtube.com/embed/abc"></iframe>
  <img src="https://images.example/a.png">
  <script src="data:text/javascript,alert(1)"></script>
`;

beforeEach(() => {
  vi.stubGlobal('HTMLRewriter', FakeHTMLRewriter);
});

describe('hostOf', () => {
  it('resolves sources and keeps only http(s) hosts', () => {
    expect(hostOf('/a.js', 'https://Shop.example/x')).toBe('shop.example');
    expect(hostOf('//CDN.example./a.js', 'https://shop.example/')).toBe('cdn.example');
    expect(hostOf('javascript:alert(1)', 'https://shop.example/')).toBeNull();
    expect(hostOf('', 'https://shop.example/')).toBeNull();
    expect(hostOf('http://[bad', 'https://shop.example/')).toBeNull();
  });
});

describe('extractScriptDomains', () => {
  it('collects script and iframe domains, sorted and unique', async () => {
    expect(await extractScriptDomains(html, 'https://shop.example/')).toEqual([
      'cdn.jsdelivr.net', 'shop.example', 'www.googletagmanager.com', 'www.youtube.com',
    ]);
  });

  it('returns null outside the Workers runtime', async () => {
    vi.stubGlobal('HTMLRewriter', undefined);
    expect(await extractScriptDomains(html, 'https://shop.example/')).toBeNull();
  });
});

describe('script check', () => {
  it('approves everything on the first scan', async () => {
    const result = await check(site, {}, { page: page(html), baseline: null });
    expect(result).toEqual({
      ok: true,
      metrics: { domains: ['cdn.jsdelivr.net', 'shop.example', 'www.googletagmanager.com', 'www.youtube.com'], first_scan: true },
      findings: [],
    });
  });

  it('reports domains that are not in the baseline', async () => {
    const injected = `${html}<script src="https://evil-cdn.example/miner.js"></script>`;
    const baseline = ['cdn.jsdelivr.net', 'shop.example', 'www.googletagmanager.com', 'www.youtube.com'];
    const result = await check(site, {}, { page: page(injected), baseline });
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([{ type: 'new_script', domain: 'evil-cdn.example' }]);
  });

  it('resolves relative sources against the final URL after redirects', async () => {
    const result = await check(site, {}, { page: page('<script src="/a.js"></script>', { finalUrl: 'https://www.shop.example/' }), baseline: [] });
    expect(result.findings).toEqual([{ type: 'new_script', domain: 'www.shop.example' }]);
  });

  it.each([
    ['an error page', page(html, { status: 500 })],
    ['a non-HTML response', page('{"a":1}', { type: 'application/json' })],
    ['an unread body', page(null)],
  ])('is not evaluated on %s', async (_label, p) => {
    expect(await check(site, {}, { page: p, baseline: [] })).toEqual({ ok: true, metrics: { domains: null, first_scan: false }, findings: [] });
  });
});
