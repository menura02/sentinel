import { describe, expect, it, vi } from 'vitest';
import { check, needsBody } from './keyword.js';

const page = (body, status = 200) => ({ status, responseMs: 10, fetchError: null, headers: new Headers(), body });
const site = (keyword, error_keyword = null) => ({ url: 'https://example.com', keyword, error_keyword });

describe('keyword check', () => {
  it('is not evaluated when no keyword is set', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await check(site(null, '  '))).toEqual({
      ok: true, metrics: { keyword_ok: null, keyword_found: null, error_keyword_found: null }, findings: [],
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('passes when the expected word is present, ignoring case', async () => {
    const result = await check(site('welcome'), {}, { page: page('<h1>WELCOME back</h1>') });
    expect(result).toEqual({
      ok: true, metrics: { keyword_ok: true, keyword_found: true, error_keyword_found: null }, findings: [],
    });
  });

  it('fails when the expected word is missing from a 200 page', async () => {
    const result = await check(site('Welcome'), {}, { page: page('<h1>Maintenance</h1>') });
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([{ type: 'keyword', reason: 'missing' }]);
  });

  it('fails when the error word appears', async () => {
    const result = await check(site(null, 'Fatal error'), {}, { page: page('PHP Fatal Error in index.php') });
    expect(result).toEqual({
      ok: false,
      metrics: { keyword_ok: false, keyword_found: null, error_keyword_found: true },
      findings: [{ type: 'keyword', reason: 'error_word' }],
    });
  });

  it('matches Turkish text', async () => {
    const result = await check(site('Hoş geldiniz', 'Veritabanı hatası'), {}, { page: page('<p>Hoş geldiniz!</p>') });
    expect(result.ok).toBe(true);
  });

  it.each([
    ['a down page', page('Welcome', 503)],
    ['a failed request', { status: null, responseMs: 10, fetchError: 'timeout', headers: null, body: null }],
    ['an unread body', page(null)],
  ])('is not evaluated on %s', async (_label, p) => {
    const result = await check(site('Missing'), {}, { page: p });
    expect(result).toMatchObject({ ok: true, metrics: { keyword_ok: null }, findings: [] });
  });

  it('fetches the page with its body when none is given', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('all good')));
    expect((await check(site('good'))).ok).toBe(true);
  });
});

describe('needsBody', () => {
  it('is true only when a keyword rule is set', () => {
    expect(needsBody(site('x'))).toBe(true);
    expect(needsBody(site(null, 'y'))).toBe(true);
    expect(needsBody(site(null, null))).toBe(false);
    expect(needsBody(site(' ', ''))).toBe(false);
  });
});
