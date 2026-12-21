import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeHTMLRewriter } from '../../../test/htmlrewriter.js';
import { check, headerBlocks, metaBlocks, robotsBlocks } from './search-visibility.js';

beforeEach(() => vi.stubGlobal('HTMLRewriter', FakeHTMLRewriter));

describe('headerBlocks', () => {
  it.each([
    [null, false],
    ['noindex', true],
    ['NoIndex, nofollow', true],
    ['none', true],
    ['nofollow, max-snippet: 20', false],
    ['max-snippet: 20, noindex', true],
    ['unavailable_after: 25 Jun 2030 15:00:00 PST', false],
    ['googlebot: noindex', true],
    ['otherbot: noindex, nofollow', false],
    ['otherbot: noindex, googlebot: nofollow', false],
  ])('%j → %s', (value, expected) => expect(headerBlocks(value)).toBe(expected));
});

describe('metaBlocks', () => {
  it.each([
    ['<meta name="robots" content="noindex, follow">', true],
    ['<meta name="Googlebot" content="NONE">', true],
    ['<meta name="robots" content="index, follow">', false],
    ['<meta name="bingbot" content="noindex">', false],
    ['<meta name="description" content="noindex">', false],
    ['<meta name="robots">', false],
  ])('%s → %s', async (html, expected) => expect(await metaBlocks(html)).toBe(expected));

  it('does not judge outside the Workers runtime', async () => {
    vi.stubGlobal('HTMLRewriter', undefined);
    expect(await metaBlocks('<meta name="robots" content="noindex">')).toBeNull();
  });
});

describe('robotsBlocks', () => {
  it.each([
    ['', '/', false],
    ['User-agent: *\nDisallow: /', '/', true],
    ['\uFEFFuser-agent: *\r\ndisallow: / # all', '/', true],
    ['User-agent: *\nDisallow:', '/', false],
    ['User-agent: *\nDisallow: /admin', '/', false],
    ['User-agent: *\nDisallow: /\nAllow: /$', '/', false],
    ['User-agent: *\nDisallow: /\nAllow: /$', '/shop', true],
    ['User-agent: *\nDisallow: /shop\nAllow: /shop', '/shop', false],
    ['User-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nDisallow: /tmp', '/', false],
    ['User-agent: BadBot\nDisallow: /', '/', false],
    ['User-agent: BadBot\nUser-agent: *\nCrawl-delay: 5\nDisallow: /', '/', true],
    ['User-agent: googlebot\nDisallow: /\nUser-agent: *\nAllow: /', '/', true],
    ['User-agent: *\nDisallow: /*.php$', '/a/index.php', true],
    ['User-agent: *\nDisallow: /*.php$', '/a/index.php5', false],
    ['User-agent: *\nDisallow: /a*b*c', '/a1b2c3', true],
    ['User-agent: *\nDisallow: /a*b*c', '/a1c2b', false],
    ['User-agent: *\nDisallow: /a*x*c', '/abc', false],
    ['Disallow: /', '/', false],
    ['User-agent: *\nDisallow: *', '/', true],
  ])('%j for %s → %s', (text, path, expected) => expect(robotsBlocks(text, path)).toBe(expected));
});

describe('check', () => {
  const site = { url: 'https://shop.example/' };
  /** @param {Response | (() => Response)} page @param {() => Response} robots */
  const serve = (page, robots) => vi.stubGlobal('fetch', vi.fn(async (url) => (String(url).endsWith('/robots.txt') ? robots() : /** @type {any} */ (page)())));

  it('reports every reason', async () => {
    serve(() => new Response('<meta name="robots" content="noindex">', { headers: { 'x-robots-tag': 'noindex' } }), () => new Response('User-agent: *\nDisallow: /'));
    const result = await check(site);
    expect(result.ok).toBe(false);
    expect(result.findings.map((f) => f.reason)).toEqual(['noindex_meta', 'noindex_header', 'robots_txt']);
  });

  it.each([[404, false], [403, false], [429, null], [500, null]])('reads robots.txt status %i as %s', async (status, expected) => {
    serve(() => new Response('<p>ok</p>'), () => new Response('', { status }));
    expect((await check(site)).metrics.reasons).toEqual({ noindex_meta: false, noindex_header: false, robots_txt: expected });
  });

  it('does not judge an unreachable page or robots.txt', async () => {
    serve(() => new Response('', { status: 503 }), () => new Response('User-agent: *\nDisallow: /'));
    expect(await check(site)).toEqual({ ok: true, metrics: { reasons: { noindex_meta: null, noindex_header: null, robots_txt: null }, requests: 1 }, findings: [] });
    serve(() => new Response('ok'), () => { throw new TypeError('failed'); });
    expect((await check(site)).metrics.reasons.robots_txt).toBeNull();
  });
});
