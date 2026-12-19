import { describe, expect, it, vi } from 'vitest';
import { check, MAX_HOPS, toHttp } from './redirect.js';

/** Serves the given responses in order and records the requested URLs. */
function serve(...responses) {
  const fetchMock = vi.fn(async () => {
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return r;
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const redirect = (location, status = 301) => new Response(null, { status, headers: { location } });

describe('toHttp', () => {
  it('turns an https URL into http and keeps http URLs', () => {
    expect(toHttp('https://shop.example:8443/a?b=1')).toBe('http://shop.example/a?b=1');
    expect(toHttp('http://shop.example/')).toBe('http://shop.example/');
    expect(toHttp('nope')).toBeNull();
  });
});

describe('HTTPS redirect check', () => {
  it('passes when http redirects to https', async () => {
    const fetchMock = serve(redirect('https://shop.example/'));
    expect(await check({ url: 'https://shop.example/' })).toEqual({ ok: true, metrics: { https_redirect_ok: true, requests: 1, error: null }, findings: [] });
    expect(fetchMock.mock.calls[0][0]).toBe('http://shop.example/');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'manual' });
  });

  it('follows an http chain that ends on https', async () => {
    serve(redirect('http://www.shop.example/'), redirect('https://www.shop.example/', 308));
    expect((await check({ url: 'https://shop.example/' })).metrics).toEqual({ https_redirect_ok: true, requests: 2, error: null });
  });

  it('fails when http is served without a redirect', async () => {
    serve(new Response('hello'));
    expect(await check({ url: 'https://shop.example/' })).toEqual({
      ok: false, metrics: { https_redirect_ok: false, requests: 1, error: 'no_redirect_200' }, findings: [{ type: 'no_https_redirect' }],
    });
  });

  it(`gives up after ${MAX_HOPS} http hops`, async () => {
    const fetchMock = serve(redirect('/a'), redirect('/b'), redirect('/c'), redirect('/d'));
    expect((await check({ url: 'https://shop.example/' })).metrics).toEqual({ https_redirect_ok: false, requests: MAX_HOPS, error: 'too_many_redirects' });
    expect(fetchMock).toHaveBeenCalledTimes(MAX_HOPS);
  });

  it('leaves the result unknown on network errors', async () => {
    serve(new TypeError('fetch failed'));
    expect(await check({ url: 'https://shop.example/' })).toEqual({ ok: true, metrics: { https_redirect_ok: null, requests: 1, error: 'network' }, findings: [] });
  });
});
