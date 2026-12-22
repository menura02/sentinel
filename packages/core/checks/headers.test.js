import { describe, expect, it, vi } from 'vitest';
import { check, parseStoredHeaders, SECURITY_HEADERS } from './headers.js';

const site = { url: 'https://example.com' };
const page = (headers, status = 200) => ({ status, responseMs: 10, fetchError: null, headers: new Headers(headers), body: null });

const allHeaders = {
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'Content-Security-Policy': "default-src 'self'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=()',
};

describe('security header check', () => {
  it('checks six headers', () => {
    expect(SECURITY_HEADERS).toHaveLength(6);
  });

  it('lists present and missing headers', async () => {
    const result = await check(site, {}, { page: page({ 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'" }) });
    expect(result).toEqual({
      ok: true,
      metrics: {
        present: ['Content-Security-Policy', 'X-Frame-Options'],
        missing: ['Strict-Transport-Security', 'X-Content-Type-Options', 'Referrer-Policy', 'Permissions-Policy'],
        values: { 'Content-Security-Policy': "default-src 'self'", 'X-Frame-Options': 'DENY' },
      },
      findings: [],
    });
  });

  it('treats an empty header value as missing', async () => {
    const result = await check(site, {}, { page: page({ 'X-Frame-Options': ' ' }) });
    expect(result.metrics.present).toEqual([]);
  });

  it('reports headers that were present before and are missing now', async () => {
    const { 'Strict-Transport-Security': _hsts, 'Content-Security-Policy': _csp, ...rest } = allHeaders;
    const result = await check(site, {}, { page: page(rest), previous: [...SECURITY_HEADERS] });
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([
      { type: 'header_lost', header: 'Strict-Transport-Security' },
      { type: 'header_lost', header: 'Content-Security-Policy' },
    ]);
  });

  it('does not report headers that were never there', async () => {
    const result = await check(site, {}, { page: page({}), previous: ['X-Frame-Options'] });
    expect(result.findings).toEqual([{ type: 'header_lost', header: 'X-Frame-Options' }]);
    expect((await check(site, {}, { page: page({}), previous: null })).findings).toEqual([]);
  });

  it.each([
    ['an error response', page({}, 502)],
    ['a failed request', { status: null, responseMs: 10, fetchError: 'network', headers: null, body: null }],
  ])('is not evaluated on %s', async (_label, p) => {
    expect(await check(site, {}, { page: p, previous: [...SECURITY_HEADERS] })).toEqual({
      ok: true, metrics: { present: null, missing: null, values: null }, findings: [],
    });
  });

  it('fetches the page when none is given', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { headers: allHeaders })));
    expect((await check(site)).metrics.present).toEqual([...SECURITY_HEADERS]);
  });
});

describe('parseStoredHeaders', () => {
  it('parses a stored list and drops unknown names', () => {
    expect(parseStoredHeaders('["X-Frame-Options","X-Evil"]')).toEqual(['X-Frame-Options']);
    expect(parseStoredHeaders(null)).toBeNull();
    expect(parseStoredHeaders('not json')).toBeNull();
    expect(parseStoredHeaders('{"a":1}')).toBeNull();
  });
});
