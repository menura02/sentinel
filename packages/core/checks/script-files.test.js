import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHTMLRewriter } from '../../../test/htmlrewriter.js';
import { check, extractScriptUrls, hashScript, MAX_FILE_BYTES, MAX_FILES, REQUESTS } from './script-files.js';

const site = { url: 'https://shop.example/' };
const js = (body, init = {}) => new Response(body, { headers: { 'content-type': 'text/javascript' }, ...init });
/** Serves the page at / and every other URL from `files`. */
function serve(html, files) {
  const mock = vi.fn(async (url) => {
    if (String(url) === site.url) return new Response(html, { headers: { 'content-type': 'text/html' } });
    const answer = files[String(url)];
    if (answer === undefined) return new Response('', { status: 404 });
    return typeof answer === 'string' ? js(answer) : answer();
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

beforeEach(() => vi.stubGlobal('HTMLRewriter', FakeHTMLRewriter));

describe('extractScriptUrls', () => {
  it('resolves, de-duplicates and keeps only http(s) addresses', async () => {
    const html = '<script src="/a.js?ver=1#x"></script><script src="//cdn.example/b.js"></script><script src="/a.js?ver=1"></script><script src="data:text/javascript,1"></script><script src="http://["></script><iframe src="/frame"></iframe>';
    expect(await extractScriptUrls(html, site.url)).toEqual(['https://shop.example/a.js?ver=1', 'https://cdn.example/b.js']);
  });

  it('returns null outside the Workers runtime', async () => {
    vi.stubGlobal('HTMLRewriter', undefined);
    expect(await extractScriptUrls('<script src="/a.js"></script>', site.url)).toBeNull();
  });
});

describe('hashScript', () => {
  it('returns the SHA-256 of the file', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => js('abc')));
    expect(await hashScript('https://shop.example/a.js')).toEqual({ hash: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', bytes: 3, libraries: [] });
  });

  it.each([
    ['an error', () => new Response('x', { status: 500 })],
    ['a redirect', () => new Response(null, { status: 302, headers: { location: '/b.js' } })],
    ['an HTML page', () => new Response('<html>', { headers: { 'content-type': 'text/html' } })],
    ['an empty file', () => js('')],
    ['a network failure', () => { throw new TypeError('failed'); }],
  ])('skips %s', async (_name, answer) => {
    vi.stubGlobal('fetch', vi.fn(async () => answer()));
    expect(await hashScript('https://shop.example/a.js')).toBeNull();
  });

  it('hashes only the first part of a very large file', async () => {
    const big = 'a'.repeat(MAX_FILE_BYTES);
    vi.stubGlobal('fetch', vi.fn(async () => js(`${big}tail`)));
    const first = await hashScript('https://shop.example/a.js');
    expect(first?.bytes).toBe(MAX_FILE_BYTES);
    vi.stubGlobal('fetch', vi.fn(async () => js(big)));
    expect((await hashScript('https://shop.example/a.js'))?.hash).toBe(first?.hash);
  });
});

describe('check', () => {
  it('reports a known file whose content differs, and never returns content', async () => {
    serve('<script src="/a.js"></script><script src="/new.js"></script>', { 'https://shop.example/a.js': 'evil()', 'https://shop.example/new.js': 'new()' });
    const result = await check(site, {}, { known: new Map([['https://shop.example/a.js', { hash: 'f'.repeat(64), last_seen: 1 }]]) });
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([{ type: 'script_changed', url: 'https://shop.example/a.js' }]);
    expect(result.metrics.requests).toBe(3);
    expect(JSON.stringify(result)).not.toContain('evil()');
  });

  it('stays within its request budget and starts with the files scanned longest ago', async () => {
    const names = Array.from({ length: MAX_FILES + 4 }, (_, i) => `https://shop.example/${i}.js`);
    const mock = serve(names.map((n) => `<script src="${n}"></script>`).join(''), Object.fromEntries(names.map((n) => [n, n])));
    const known = new Map(names.slice(0, 6).map((n, i) => [n, { hash: 'x', last_seen: 100 - i }]));
    const { metrics } = await check(site, {}, { known });
    expect(metrics.files?.map((f) => f.url)).toEqual([...names.slice(6), names[5], names[4]]);
    expect(metrics.requests).toBe(1 + MAX_FILES);
    expect(mock).toHaveBeenCalledTimes(1 + MAX_FILES);
    expect(REQUESTS).toBeGreaterThanOrEqual(1 + MAX_FILES);
  });

  it('starts no further file once enough has been downloaded', async () => {
    const names = [1, 2, 3, 4, 5].map((i) => `https://shop.example/${i}.js`);
    serve(names.map((n) => `<script src="${n}"></script>`).join(''), Object.fromEntries(names.map((n) => [n, 'a'.repeat(MAX_FILE_BYTES)])));
    expect((await check(site)).metrics.files).toHaveLength(3);
  });

  it('does not judge a page that failed or is not HTML', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    expect((await check(site)).metrics.files).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true })));
    expect((await check(site)).metrics.files).toBeNull();
  });
});
