import { describe, expect, it, vi } from 'vitest';
import { fetchPage, MAX_BODY_BYTES, readText } from './page.js';

describe('fetchPage', () => {
  it('returns status, headers and timing, without the body by default', async () => {
    const response = new Response('hello', { status: 200, headers: { 'X-Frame-Options': 'DENY' } });
    vi.stubGlobal('fetch', vi.fn(async () => response));
    let t = 0;
    const page = await fetchPage('https://example.com', { now: () => (t += 100) });
    expect(page).toMatchObject({ status: 200, responseMs: 100, fetchError: null, body: null });
    expect(page.headers.get('x-frame-options')).toBe('DENY');
    expect(response.bodyUsed || response.body.locked).toBe(true);
  });

  it('reads the body when asked', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<p>Merhaba dünya</p>')));
    expect((await fetchPage('https://example.com', { readBody: true })).body).toBe('<p>Merhaba dünya</p>');
  });

  it('reports fetch failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    expect(await fetchPage('https://example.com', { readBody: true })).toMatchObject({
      status: null, fetchError: 'network', headers: null, body: null,
    });
  });
});

describe('readText', () => {
  it('stops after the byte limit', async () => {
    const big = 'a'.repeat(MAX_BODY_BYTES + 1000);
    expect((await readText(new Response(big), MAX_BODY_BYTES)).length).toBe(MAX_BODY_BYTES);
  });

  it('decodes multi-byte characters split across chunks', async () => {
    const bytes = new TextEncoder().encode('çğış');
    const stream = new ReadableStream({
      start(c) {
        for (const b of bytes) c.enqueue(new Uint8Array([b]));
        c.close();
      },
    });
    expect(await readText(new Response(stream), 1000)).toBe('çğış');
  });

  it('returns an empty string for an empty body', async () => {
    expect(await readText(new Response(null), 10)).toBe('');
  });
});
