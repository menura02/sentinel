import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalHost, isPublicAddress, isPublicHost, isPublicUrl } from './address.js';
import { resolvesPrivately } from './dns-guard.js';
import { fetchPublic, MAX_REDIRECTS, RequestError, requestsOf, safeFetch } from './safe-fetch.js';

afterEach(() => vi.unstubAllGlobals());

describe('addresses', () => {
  it.each([
    '127.0.0.1', '127.1', '0x7f.0.0.1', '2130706433', '0', '10.1.2.3', '100.64.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255',
    '192.168.1.1', '192.0.0.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
    '::1', '[::1]', '::', 'fe80::1', 'fc00::1', 'fd12::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '64:ff9b::a00:1', '2002:7f00:1::', '2001:0:1::', '2001::1',
    'localhost', 'localhost.', 'LOCALHOST', 'intranet', 'app.localhost', 'printer.local', 'db.internal', 'nas.lan', 'router.home.arpa', 'wiki.corp',
    '', 'a b.example', 'a.example/x', 'user@a.example',
  ])('refuses %s', (host) => expect(isPublicHost(host)).toBe(false));

  it.each(['example.com', 'www.example.com.tr', 'xn--mnchen-3ya.example', 'localhost.example.com', '8.8.8.8', '100.63.0.1', '172.32.0.1', '192.0.1.1', '198.20.0.1', '2606:4700::1111', '[2a00:1450:4001::200e]'])(
    'accepts %s',
    (host) => expect(isPublicHost(host)).toBe(true),
  );

  it('reads other spellings of an address', () => {
    expect(canonicalHost('0177.0.0.1')).toBe('127.0.0.1');
    expect(canonicalHost('[2606:4700:0:0::1111]')).toBe('2606:4700::1111');
    expect(canonicalHost('300.1.1.1')).toBeNull();
  });

  it('takes only addresses as an address, and only web URLs as a URL', () => {
    expect(isPublicAddress('example.com')).toBe(false);
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    expect(isPublicUrl('https://example.com:8443/x')).toBe(true);
    for (const url of ['ftp://example.com/', 'file:///etc/passwd', 'http://127.1/', 'http://[::ffff:a00:1]/', 'nonsense']) expect(isPublicUrl(url)).toBe(false);
  });
});

/** @param {Record<string, () => Response>} pages  by URL */
const serve = (pages) => {
  const mock = vi.fn(async (/** @type {string} */ url) => {
    if (!pages[url]) throw new TypeError(`no route: ${url}`);
    return pages[url]();
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};
const to = (location, status = 302) => () => new Response(null, { status, headers: { location } });

describe('safeFetch', () => {
  it('follows redirects itself and counts every request', async () => {
    const mock = serve({ 'https://a.example/': to('/next', 301), 'https://a.example/next': to('https://b.example/end'), 'https://b.example/end': () => new Response('ok') });
    const result = await safeFetch('https://a.example/', { headers: { 'User-Agent': 'x' } });
    expect(result).toMatchObject({ url: 'https://b.example/end', requests: 3 });
    expect(await result.response.text()).toBe('ok');
    for (const [, init] of mock.mock.calls) expect(init.redirect).toBe('manual');
  });

  it.each(['http://127.0.0.1/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://db.internal/', 'file:///etc/passwd', '//10.0.0.1/x'])(
    'never requests %s, even when a public page redirects there',
    async (target) => {
      const mock = serve({ 'https://a.example/': to(target) });
      await expect(safeFetch('https://a.example/')).rejects.toMatchObject({ code: 'blocked_address', requests: 1 });
      expect(mock).toHaveBeenCalledTimes(1);
    },
  );

  it('refuses a private start address without a request', async () => {
    const mock = serve({});
    await expect(safeFetch('http://192.168.1.1/')).rejects.toMatchObject({ code: 'blocked_address', requests: 0 });
    await expect(fetchPublic('http://localhost/')).rejects.toBeInstanceOf(RequestError);
    expect(mock).not.toHaveBeenCalled();
  });

  it('gives up on endless or broken redirects', async () => {
    const mock = serve({ 'https://a.example/': to('/') });
    await expect(safeFetch('https://a.example/')).rejects.toMatchObject({ code: 'too_many_redirects', requests: MAX_REDIRECTS + 1 });
    expect(mock).toHaveBeenCalledTimes(MAX_REDIRECTS + 1);
    serve({ 'https://a.example/': to('http://') });
    await expect(safeFetch('https://a.example/')).rejects.toMatchObject({ code: 'bad_redirect' });
  });

  it('keeps credentials on their own origin', async () => {
    const mock = serve({ 'https://a.example/': to('/b'), 'https://a.example/b': to('https://other.example/'), 'https://other.example/': () => new Response('') });
    await safeFetch('https://a.example/', { headers: { Authorization: 'Bearer s', Cookie: 'c', 'User-Agent': 'x' } });
    expect(mock.mock.calls.map(([, init]) => Object.keys(init.headers))).toEqual([['Authorization', 'Cookie', 'User-Agent'], ['Authorization', 'Cookie', 'User-Agent'], ['User-Agent']]);
  });

  it.each([
    [302, 'GET', undefined],
    [303, 'GET', undefined],
    [307, 'POST', '{}'],
  ])('repeats a POST after %i as %s', async (status, method, body) => {
    const mock = serve({ 'https://a.example/': to('/b', status), 'https://a.example/b': () => new Response('') });
    await safeFetch('https://a.example/', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
    expect(mock.mock.calls[1][1]).toMatchObject({ method, headers: body ? { 'Content-Type': 'application/json' } : {} });
    expect(mock.mock.calls[1][1].body).toBe(body);
  });

  it('asks for every request and stops when the budget is used up', async () => {
    const mock = serve({ 'https://a.example/': to('/') });
    const asked = [];
    await expect(safeFetch('https://a.example/', {}, { take: (redirect) => asked.push(redirect) < 3 })).rejects.toMatchObject({ code: 'no_budget', requests: 2 });
    expect(asked).toEqual([false, true, true]);
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('reports the requests sent before a network error', async () => {
    serve({ 'https://a.example/': to('/gone') });
    expect(await safeFetch('https://a.example/').catch(requestsOf)).toBe(2);
    expect(requestsOf('text')).toBe(1);
  });
});

describe('resolvesPrivately', () => {
  const dns = (a, aaaa = []) =>
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const type = new URL(url).searchParams.get('type');
      return Response.json({ Status: 0, Answer: (type === 'A' ? a : aaaa).map((data) => ({ type: type === 'A' ? 1 : 28, data })) });
    }));

  it('looks at every address of the name', async () => {
    dns(['8.8.8.8']);
    expect(await resolvesPrivately('https://shop.example/')).toBe(false);
    dns(['8.8.8.8', '10.0.0.5']);
    expect(await resolvesPrivately('https://shop.example/')).toBe(true);
    dns([], ['fd00::1']);
    expect(await resolvesPrivately('https://shop.example/')).toBe(true);
  });

  it('lets a site through when the lookup fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('x'); }));
    expect(await resolvesPrivately('https://shop.example/')).toBe(false);
  });
});
