import { describe, expect, it, vi } from 'vitest';
import { evaluateAssertions, formatAssertionLines, formatHeaderLines, parseAssertionLines, parseHeaderLines, parseStatusSpec, readPath, requestOptions, statusMatches } from './api.js';
import { check as uptime } from './uptime.js';

describe('request headers', () => {
  it('parses Name: value lines and formats them back', () => {
    const parsed = parseHeaderLines('Accept: application/json\n\n  X-Tenant:  acme ');
    expect(parsed).toEqual({ ok: true, value: { Accept: 'application/json', 'X-Tenant': 'acme' } });
    expect(formatHeaderLines(parsed.ok ? parsed.value : null)).toBe('Accept: application/json\nX-Tenant: acme');
    expect(parseHeaderLines('')).toEqual({ ok: true, value: null });
  });

  it('refuses malformed, too many and credential headers', () => {
    expect(parseHeaderLines('no colon')).toEqual({ ok: false, error: 'invalid_headers' });
    expect(parseHeaderLines('Bad Name: x')).toEqual({ ok: false, error: 'invalid_headers' });
    expect(parseHeaderLines(Array.from({ length: 11 }, (_, i) => `X-${i}: 1`).join('\n'))).toEqual({ ok: false, error: 'invalid_headers' });
    for (const name of ['Authorization', 'cookie', 'Host', 'CF-Connecting-IP', 'User-Agent']) {
      expect(parseHeaderLines(`${name}: x`)).toEqual({ ok: false, error: 'forbidden_header' });
    }
  });
});

describe('expected status', () => {
  it('normalizes codes, ranges and classes', () => {
    expect(parseStatusSpec(' 200, 2XX ,301-308 ')).toEqual({ ok: true, value: '200,2xx,301-308' });
    expect(parseStatusSpec('')).toEqual({ ok: true, value: null });
    for (const bad of ['abc', '99', '600', '300-200', '6xx', '200;201']) expect(parseStatusSpec(bad).ok, bad).toBe(false);
  });

  it('matches statuses', () => {
    expect(statusMatches(302, null)).toBe(true);
    expect(statusMatches(404, null)).toBe(false);
    expect(statusMatches(404, '404')).toBe(true);
    expect(statusMatches(204, '2xx')).toBe(true);
    expect(statusMatches(301, '200,204')).toBe(false);
    expect(statusMatches(305, '301-308')).toBe(true);
  });
});

describe('JSON assertions', () => {
  it('parses lines, drops a leading $. and formats them back', () => {
    const parsed = parseAssertionLines('$.status == ok\ndata.items[0].id exists\nqueue.size < 100\nerror !exists');
    expect(parsed).toEqual({
      ok: true,
      value: [
        { path: 'status', op: '==', value: 'ok' },
        { path: 'data.items[0].id', op: 'exists' },
        { path: 'queue.size', op: '<', value: '100' },
        { path: 'error', op: '!exists' },
      ],
    });
    expect(formatAssertionLines(parsed.ok ? parsed.value : null)).toBe('status == ok\ndata.items[0].id exists\nqueue.size < 100\nerror !exists');
  });

  it('refuses malformed assertions', () => {
    for (const bad of ['status', 'status ~= ok', 'status ==', 'count > many', 'a exists x', 'a..b == 1', 'a[x] == 1']) {
      expect(parseAssertionLines(bad).ok, bad).toBe(false);
    }
  });

  it('reads paths', () => {
    const json = { data: { items: [{ id: 7 }] }, 'x-y': null };
    expect(readPath(json, 'data.items[0].id')).toEqual({ found: true, value: 7 });
    expect(readPath(json, 'data.items[1].id')).toEqual({ found: false });
    expect(readPath(json, 'x-y')).toEqual({ found: true, value: null });
    expect(readPath(json, 'constructor')).toEqual({ found: false });
  });

  it('evaluates each operator', () => {
    const body = JSON.stringify({ status: 'ok', count: 3, ok: true, tags: ['a', 'b'], msg: 'all good', none: null });
    const run = (text) => {
      const parsed = parseAssertionLines(text);
      if (!parsed.ok) throw new Error(text);
      return evaluateAssertions(body, parsed.value ?? []);
    };
    expect(run('status == ok\ncount == 3\nok == true\nnone == null')).toBeNull();
    expect(run('status != down\nmissing != x')).toBeNull();
    expect(run('tags contains b\nmsg contains good')).toBeNull();
    expect(run('count > 2\ncount < 4\nstatus exists\nmissing !exists')).toBeNull();
    expect(run('status == ok\ncount > 5')).toBe('assertion:count');
    expect(run('status < 1')).toBe('assertion:status');
    expect(run('tags contains c')).toBe('assertion:tags');
    expect(evaluateAssertions('<html>', [{ path: 'a', op: 'exists' }])).toBe('invalid_json');
  });
});

describe('request options', () => {
  it('builds method, headers, body and the Authorization header from a secret', () => {
    const site = { http_method: 'POST', request_headers: '{"X-Tenant":"acme"}', request_body: '{"a":1}', auth_secret: 'CHECK_TOKEN' };
    expect(requestOptions(site, { CHECK_TOKEN: ' Bearer t0k ' })).toEqual({
      method: 'POST',
      headers: { 'X-Tenant': 'acme', Authorization: 'Bearer t0k', 'Content-Type': 'application/json' },
      body: '{"a":1}',
      missingSecret: false,
    });
    expect(requestOptions(site, {}).missingSecret).toBe(true);
    expect(requestOptions({ http_method: 'GET', request_body: 'x' }, {})).toEqual({ method: 'GET', headers: {}, body: undefined, missingSecret: false });
    expect(requestOptions({}, {}).method).toBe('GET');
  });
});

describe('uptime with API options', () => {
  const page = (status, body) => ({ status, responseMs: 5, fetchError: null, headers: new Headers(), body });

  it('uses the expected status and the assertions', async () => {
    expect((await uptime({ url: 'https://a.example', expected_status: '404' }, {}, { page: page(404, '') })).ok).toBe(true);
    expect((await uptime({ url: 'https://a.example', expected_status: '2xx' }, {}, { page: page(301, '') })).metrics.error).toBe('http_301');
    const assertions = JSON.stringify([{ path: 'status', op: '==', value: 'ok' }]);
    expect((await uptime({ url: 'https://a.example', json_assertions: assertions }, {}, { page: page(200, '{"status":"ok"}') })).ok).toBe(true);
    expect((await uptime({ url: 'https://a.example', json_assertions: assertions }, {}, { page: page(200, '{"status":"degraded"}') })).metrics.error).toBe('assertion:status');
    // A status error wins over the assertions.
    expect((await uptime({ url: 'https://a.example', json_assertions: assertions }, {}, { page: page(503, '{"status":"ok"}') })).metrics.error).toBe('http_503');
  });

  it('sends the request options', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const { fetchPage } = await import('./page.js');
    await fetchPage('https://a.example/api', { method: 'POST', headers: { 'X-A': '1' }, body: '{}' });
    const init = fetchMock.mock.calls[0][1];
    expect(init).toMatchObject({ method: 'POST', body: '{}' });
    expect(init.headers).toMatchObject({ 'X-A': '1', 'User-Agent': expect.stringContaining('Sentinel') });
  });
});
