import { describe, expect, it, vi } from 'vitest';
import { check, errorCode, USER_AGENT } from './uptime.js';

const site = { url: 'https://example.com/' };

/** A clock that advances by the given steps on each call. */
function clock(...times) {
  let i = 0;
  return () => times[Math.min(i++, times.length - 1)];
}

describe('uptime check', () => {
  it('reports an up site with its status and response time', async () => {
    const fetchMock = vi.fn(async () => new Response('hello', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await check(site, {}, { now: clock(1000, 1234) });

    expect(result).toEqual({ ok: true, metrics: { status_code: 200, response_ms: 234, error: null }, findings: [] });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://example.com/');
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', headers: { 'User-Agent': USER_AGENT } });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('treats 3xx final responses as up', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 304 }));
    expect((await check(site)).ok).toBe(true);
  });

  it.each([404, 500, 503])('treats HTTP %i as down', async (status) => {
    vi.stubGlobal('fetch', async () => new Response('error', { status }));
    const result = await check(site, {}, { now: clock(0, 50) });
    expect(result.ok).toBe(false);
    expect(result.metrics).toEqual({ status_code: status, response_ms: 50, error: `http_${status}` });
  });

  it('reports a network failure without a status code', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    const result = await check(site, {}, { now: clock(0, 12) });
    expect(result).toEqual({ ok: false, metrics: { status_code: null, response_ms: 12, error: 'network' }, findings: [] });
  });

  it('times out a slow site', async () => {
    vi.stubGlobal('fetch', (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason));
    }));
    const result = await check(site, {}, { timeoutMs: 20 });
    expect(result.ok).toBe(false);
    expect(result.metrics.error).toBe('timeout');
  });

  it('never reports a negative response time', async () => {
    vi.stubGlobal('fetch', async () => new Response('ok'));
    expect((await check(site, {}, { now: clock(100, 90) })).metrics.response_ms).toBe(0);
  });
});

describe('errorCode', () => {
  it('maps abort and timeout errors to "timeout" and everything else to "network"', () => {
    expect(errorCode(new DOMException('t', 'TimeoutError'))).toBe('timeout');
    expect(errorCode(new DOMException('a', 'AbortError'))).toBe('timeout');
    expect(errorCode(new TypeError('fetch failed'))).toBe('network');
    expect(errorCode('weird')).toBe('network');
  });
});
