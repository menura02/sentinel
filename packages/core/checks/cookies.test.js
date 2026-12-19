import { describe, expect, it } from 'vitest';
import { check, missingFlags, parseSetCookies } from './cookies.js';

const site = { url: 'https://shop.example/' };
function page(cookies, status = 200) {
  const headers = new Headers();
  for (const c of cookies) headers.append('Set-Cookie', c);
  return { status, responseMs: 1, fetchError: null, headers, body: null };
}

describe('parseSetCookies', () => {
  it('reads names and flags, never values', () => {
    const parsed = parseSetCookies([
      'session=SECRET123; Path=/; Secure; HttpOnly; SameSite=Lax',
      'theme=dark; Path=/',
      'track=1; secure; samesite=NONE; Max-Age=60',
    ]);
    expect(parsed).toEqual([
      { name: 'session', secure: true, httponly: true, samesite: 'Lax' },
      { name: 'theme', secure: false, httponly: false, samesite: null },
      { name: 'track', secure: true, httponly: false, samesite: 'None' },
    ]);
    expect(JSON.stringify(parsed)).not.toContain('SECRET123');
  });

  it('ignores unknown SameSite values and empty names', () => {
    expect(parseSetCookies(['a=1; SameSite=Bogus', '=x'])).toEqual([{ name: 'a', secure: false, httponly: false, samesite: null }]);
  });
});

describe('missingFlags', () => {
  it('lists the missing flags', () => {
    expect(missingFlags({ name: 'a', secure: true, httponly: false, samesite: null })).toEqual(['HttpOnly', 'SameSite']);
  });
});

describe('cookie check', () => {
  it('reports weak cookies', async () => {
    const result = await check(site, {}, { page: page(['session=x; Secure; HttpOnly; SameSite=Strict', 'cart=y; Path=/']) });
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([{ type: 'weak_cookie', cookie: 'cart', missing: ['Secure', 'HttpOnly', 'SameSite'] }]);
    expect(result.metrics.cookies).toHaveLength(2);
  });

  it('does not report a cookie that was already weak in the same way', async () => {
    const previous = [{ name: 'cart', secure: false, httponly: false, samesite: null }];
    expect((await check(site, {}, { page: page(['cart=y']), previous })).findings).toEqual([]);
  });

  it('reports a cookie that became weaker', async () => {
    const previous = [{ name: 'session', secure: true, httponly: true, samesite: 'Lax' }];
    expect((await check(site, {}, { page: page(['session=x; HttpOnly; SameSite=Lax']), previous })).findings).toEqual([
      { type: 'weak_cookie', cookie: 'session', missing: ['Secure'] },
    ]);
  });

  it('passes with no cookies and skips error pages', async () => {
    expect(await check(site, {}, { page: page([]) })).toEqual({ ok: true, metrics: { cookies: [] }, findings: [] });
    expect(await check(site, {}, { page: page(['a=1'], 503) })).toEqual({ ok: true, metrics: { cookies: null }, findings: [] });
  });
});
