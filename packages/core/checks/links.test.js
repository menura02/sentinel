import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHTMLRewriter } from '../../../test/htmlrewriter.js';
import { check, extractLinks, MAX_LINKS } from './links.js';

const page = (html, url = 'https://example.com/') => {
  const response = new Response(html, { headers: { 'content-type': 'text/html' } });
  Object.defineProperty(response, 'url', { value: url });
  return response;
};

beforeEach(() => vi.stubGlobal('HTMLRewriter', FakeHTMLRewriter));
afterEach(() => vi.unstubAllGlobals());

describe('extractLinks', () => {
  it('keeps same-origin links, resolved, without fragments or duplicates', async () => {
    const html = `
      <a href="/about">About</a>
      <a href="/about#team">Team</a>
      <a href="contact">Contact</a>
      <a href="https://example.com/blog?p=1">Blog</a>
      <a href="https://other.example/">Other</a>
      <a href="http://example.com/insecure">Other scheme</a>
      <a href="mailto:a@example.com">Mail</a>
      <a href="javascript:void(0)">JS</a>
      <a href="#top">Top</a>
      <a href="/">Home</a>`;
    expect(await extractLinks(html, 'https://example.com/')).toEqual([
      'https://example.com/about',
      'https://example.com/contact',
      'https://example.com/blog?p=1',
    ]);
  });

  it('returns null without HTMLRewriter', async () => {
    vi.unstubAllGlobals();
    expect(await extractLinks('<a href="/a">', 'https://example.com/')).toBeNull();
  });
});

describe('check', () => {
  it('reports 404, 410, 5xx and unreachable links; redirects and 403 count as working', async () => {
    const statuses = { '/ok': 200, '/moved': 301, '/private': 403, '/gone': 410, '/missing': 404, '/error': 503 };
    const fetchMock = vi.fn(async (url, init) => {
      if (url === 'https://example.com/') return page(Object.keys(statuses).concat('/down').map((p) => `<a href="${p}">x</a>`).join(''));
      expect(init.redirect).toBe('manual');
      const path = new URL(url).pathname;
      if (path === '/down') throw new TypeError('network');
      return new Response(null, { status: statuses[path] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await check({ url: 'https://example.com/' });
    expect(result.ok).toBe(false);
    expect(result.metrics).toEqual({
      checked: 7,
      requests: 9,
      error: null,
      broken: [
        { url: 'https://example.com/gone', status: 410 },
        { url: 'https://example.com/missing', status: 404 },
        { url: 'https://example.com/error', status: 503 },
        { url: 'https://example.com/down', error: 'network' },
      ],
    });
    expect(result.findings[0]).toEqual({ type: 'broken_link', url: 'https://example.com/gone', status: 410 });
    expect(fetchMock).toHaveBeenCalledTimes(8);
  });

  it(`tests at most ${MAX_LINKS} links, fewer when the budget is short`, async () => {
    const html = Array.from({ length: 30 }, (_, i) => `<a href="/p${i}">x</a>`).join('');
    const fetchMock = vi.fn(async (url) => (url === 'https://example.com/' ? page(html) : new Response('ok')));
    vi.stubGlobal('fetch', fetchMock);
    expect((await check({ url: 'https://example.com/' })).metrics.checked).toBe(MAX_LINKS);
    fetchMock.mockClear();
    const short = await check({ url: 'https://example.com/' }, {}, { budget: 7 });
    expect(short.metrics.checked).toBe(5);
    expect(short.metrics.requests).toBe(7);
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it('resolves links against the final URL after a redirect', async () => {
    const fetchMock = vi.fn(async (url) => (url === 'https://example.com/'
      ? page('<a href="/a">a</a><a href="https://example.com/b">b</a>', 'https://www.example.com/')
      : new Response('ok')));
    vi.stubGlobal('fetch', fetchMock);
    const result = await check({ url: 'https://example.com/' });
    expect(fetchMock.mock.calls.slice(1).map((c) => c[0])).toEqual(['https://www.example.com/a']);
    expect(result.metrics.checked).toBe(1);
  });

  it('reports an error without testing links when the homepage fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 502 })));
    expect((await check({ url: 'https://example.com/' })).metrics).toEqual({ checked: null, broken: [], requests: 2, error: 'page_502' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('x'); }));
    expect((await check({ url: 'https://example.com/' })).metrics.error).toBe('network');
  });
});
